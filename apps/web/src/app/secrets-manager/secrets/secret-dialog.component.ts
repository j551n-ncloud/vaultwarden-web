import { CdkTextareaAutosize, TextFieldModule } from "@angular/cdk/text-field";
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { FormBuilder, Validators } from "@angular/forms";
import { firstValueFrom, switchMap } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SharedModule } from "../../shared";
import {
  WebVaultGeneratorDialogAction,
  WebVaultGeneratorDialogComponent,
} from "../../vault/components/web-generator-dialog/web-generator-dialog.component";
import { certificateExpiry, expiryState } from "../shared/certificate-expiry";
import { guardDialog } from "../shared/dialog-guard";
import { notBlank } from "../shared/not-blank";
import { rereadWithPauses } from "../shared/reread";
import { SecretCopyService } from "../shared/secret-copy.service";
import {
  SmLinkInput,
  SmProject,
  SmSecret,
  SmSecretInput,
  SmSecretLink,
  SmSecretListItem,
} from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { dialogOwner, forceClose, smDialog } from "../shared/sm-dialogs";
import { NO_RIGHTS, SmRights, SmRightsService } from "../shared/sm-rights";
import { FIELD_KEYS, getVaultValue, isReadable } from "../shared/vault-value";
import { hasControlCharacters, visibleText } from "../shared/visible-text";

import { createSecretsFromVault } from "./secrets-from-vault-dialog.component";
import { isTooLong, linkTo, loadCiphers, newerVaultValue } from "./vault-entry";
import { openVaultPickerDialog, VaultPick } from "./vault-picker-dialog.component";

export interface SecretDialogData {
  organizationId: string;
  /** Without it, the dialog creates a secret. */
  secretId?: string;
  /** Chosen at first for a new secret. */
  projectId?: string;
}

/** What a text field makes of a text. */
const inTextField = (text: string) => text.replace(/\r\n?/g, "\n");

/** Whether somebody changed the text, not only the field its line breaks. */
const differs = (text: string, original: string) => inTextField(text) !== inTextField(original);

/** Certificates and keys can depend on their line breaks, so an edited text keeps the kind it had. */
function withLineBreaksOf(original: string, text: string): string {
  const onlyWindows = original.includes("\r\n") && !/(^|[^\r])\n/.test(original);
  return onlyWindows ? inTextField(text).replace(/\n/g, "\r\n") : text;
}

@Component({
  selector: "app-sm-secret-dialog",
  templateUrl: "secret-dialog.component.html",
  imports: [SharedModule, TextFieldModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecretDialogComponent {
  protected readonly data = inject<SecretDialogData>(DIALOG_DATA);
  private readonly dialogRef = inject<DialogRef<boolean>>(DialogRef);
  private readonly accountService = inject(AccountService);
  private readonly cipherService = inject(CipherService);
  private readonly dialogService = inject(DialogService);
  private readonly i18nService = inject(I18nService);
  private readonly passwordRepromptService = inject(PasswordRepromptService);
  private readonly secretCopyService = inject(SecretCopyService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly smRightsService = inject(SmRightsService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly loading = signal(true);
  protected readonly projects = signal<SmProject[]>([]);
  protected readonly secret = signal<SmSecret | undefined>(undefined);
  protected readonly valueShown = signal(false);
  protected readonly rights = signal(NO_RIGHTS);
  /** Write was taken away while the dialog was open. */
  protected readonly lowered = signal(false);
  /** Says that the chosen project can't be written anymore, and another one is selected now. */
  protected readonly projectNotice = signal<string | null>(null);
  /** The last try to read the rights failed, then no value is revealed or copied. */
  protected readonly rightsUnknown = signal(false);
  /** A chosen project was set back, and nothing else was chosen since. */
  private readonly moveDropped = signal(false);
  private readonly owner = dialogOwner();
  private readonly loaded: Promise<void>;
  /**
   * A member with read only, or with a connected secret, and every existing secret until it is known what may be done
   * with it. Never a new secret.
   */
  protected readonly readOnly = computed(() => {
    const secret = this.secret();
    return this.data.secretId != null && (secret == null || !this.rights().mayWrite(secret));
  });
  protected readonly damaged = computed(() => {
    const secret = this.secret();
    return secret != null && [secret.originalName, secret.value, secret.note].includes(null);
  });

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: ["", [Validators.required, notBlank]],
    value: ["", Validators.required],
    projectId: this.data.projectId ?? (null as string | null),
    note: "",
  });

  protected readonly guard = guardDialog(this.data.organizationId, () => this.form.dirty);

  private readonly value = toSignal(this.form.controls.value.valueChanges, { initialValue: "" });
  /** The field shows the value as it is, so a hint below it has to say this. */
  protected readonly hasHiddenInValue = computed(() => hasControlCharacters(this.value()));
  /** Of the value as it is in the field, also before it is saved. */
  protected readonly expiry = computed(() => {
    const date = certificateExpiry(this.value());
    return date && { date, state: expiryState(date) };
  });
  private readonly valueField = viewChild(CdkTextareaAutosize);
  /** It can't measure before the form field has put the text field into the page. */
  protected readonly autosize = signal(false);

  /** What was taken from the vault. It is sent exactly as it is there, not as the field shows it. */
  private readonly picked = signal<VaultPick | undefined>(undefined);
  private readonly disconnected = signal(false);
  /** The entry the secret was connected with when it was loaded. `null` when the user doesn't have it. */
  private readonly savedEntry = signal<CipherView | null | undefined>(undefined);

  /** A connection which isn't saved yet. It is dropped when the value is changed afterwards. */
  private readonly newPick = computed(() => {
    const picked = this.picked();
    return picked?.link && !differs(this.value(), picked.value) ? picked : undefined;
  });

  /** What the line below the value says, `null` without one. */
  protected readonly connection = computed(() => {
    if (!this.rights().connect) {
      return null;
    }
    const newPick = this.newPick();
    if (newPick) {
      return this.connectedWith(newPick.cipher, newPick.link!);
    }
    const link = this.disconnected() ? null : this.secret()?.link;
    const cipher = this.savedEntry();
    if (!link) {
      return null;
    }
    if (link.entryInTrash || cipher?.isDeleted) {
      return this.i18nService.t("smEntryInTrash");
    }
    if (cipher === undefined) {
      return null;
    }
    return cipher && isReadable(cipher)
      ? this.connectedWith(cipher, link)
      : this.i18nService.t("smEntryUnavailable");
  });

  protected readonly vaultHasNewer = computed(() => {
    const secret = this.secret();
    const cipher = this.savedEntry();
    return (
      !this.newPick() &&
      !this.disconnected() &&
      secret != null &&
      cipher != null &&
      newerVaultValue(secret, cipher) != null
    );
  });

  constructor() {
    afterNextRender(() => this.autosize.set(true));
    // The notice is about the last choice, not about the next one
    this.form.controls.projectId.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.projectNotice.set(null);
      this.moveDropped.set(false);
    });
    // The field only sees what is typed into it, and its height depends on whether the text is masked
    afterRenderEffect(() => {
      this.loading();
      this.value();
      this.valueShown();
      this.autosize();
      this.valueField()?.resizeToFitContent(true);
    });
    this.loaded = this.load();
    this.smRightsService
      .changes$(this.data.organizationId)
      .pipe(
        switchMap(() =>
          rereadWithPauses(
            () => this.readAccess(),
            () => this.hideValue(),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((follow) => {
        this.rightsUnknown.set(false);
        follow();
      });
  }

  private async load() {
    const { organizationId, secretId } = this.data;
    try {
      const [rights, projects, secret] = await Promise.all([
        this.smRightsService.rights(organizationId),
        this.secretsManagerService.getProjects(organizationId),
        secretId ? this.secretsManagerService.getSecret(organizationId, secretId) : undefined,
      ]);
      this.rights.set(rights);
      const offered = this.offer(rights, projects);
      if (!rights.manage) {
        this.form.controls.projectId.addValidators(Validators.required);
      }
      if (secret) {
        this.secret.set(secret);
        if (secret.link && rights.connect) {
          void this.loadEntry(secret.link.cipherId);
        }
        this.form.setValue({
          name: secret.originalName ?? "",
          value: secret.value ?? "",
          projectId: secret.project?.id ?? null,
          note: secret.note ?? "",
        });
        // A damaged part stays as it is unless it is filled in
        const { name, value } = this.form.controls;
        if (secret.originalName == null) {
          name.clearValidators();
          name.updateValueAndValidity();
        }
        if (secret.value == null) {
          value.clearValidators();
          value.updateValueAndValidity();
        }
        if (this.readOnly()) {
          this.requireNothing();
        }
      } else if (offered.every(({ id }) => id !== this.form.value.projectId)) {
        this.form.controls.projectId.setValue(null);
      }
      this.loading.set(false);
    } catch (error) {
      if (this.owner.isOpen()) {
        this.validationService.showError(error);
        await this.dialogRef.close();
      }
    }
  }

  /** Members can only put a secret into a project they can write to, and not into none. */
  private offer(rights: SmRights, projects: SmProject[]): SmProject[] {
    const compare = this.i18nService.collator?.compare;
    const offered = projects
      .filter((project) => rights.mayWrite(project))
      .sort((a, b) => compare?.(a.name, b.name) ?? 0);
    this.projects.set(offered);
    return offered;
  }

  /** Nothing to fill in, so no field is marked as required. */
  private requireNothing() {
    const { name, value, projectId } = this.form.controls;
    for (const control of [name, value, projectId]) {
      control.clearValidators();
      control.updateValueAndValidity();
    }
  }

  /**
   * Asks what a member may do by now, and returns what follows from it. Only the lists are read, a value is not asked
   * for again.
   */
  private async readAccess(): Promise<() => void> {
    try {
      await this.loaded;
      const { organizationId, secretId } = this.data;
      const rights = await this.smRightsService.rights(organizationId);
      // Owners and Admins don't lose access to single projects
      if (rights.manage) {
        return () => {};
      }
      // Not a member when it was opened: nothing here was made for one
      if (this.rights().manage) {
        return () => this.leave();
      }
      const [projects, secrets] = await Promise.all([
        this.secretsManagerService.getProjects(organizationId),
        secretId ? this.secretsManagerService.getSecrets(organizationId) : [],
      ]);
      return () =>
        this.follow(
          rights,
          projects,
          secrets.find(({ id }) => id === secretId),
        );
    } catch (error) {
      // Only "not found" says that something is gone. Otherwise it is asked again, and the server checks every write
      // anyway
      if (error instanceof ErrorResponse && error.statusCode === 404) {
        return () => this.leave();
      }
      throw error;
    }
  }

  /** What was typed stays. A new secret has only that. */
  private hideValue() {
    if (this.data.secretId) {
      this.rightsUnknown.set(true);
      this.valueShown.set(false);
    }
  }

  private follow(rights: SmRights, projects: SmProject[], item: SmSecretListItem | undefined) {
    if (this.data.secretId && !item) {
      this.leave();
      return;
    }
    const before = this.projects();
    const offered = this.offer(rights, projects);
    const { projectId } = this.form.controls;
    const chosen = projectId.value;
    const isOffered = offered.some(({ id }) => id === chosen);
    const dropped = before.find(({ id }) => id === chosen)?.name ?? "";
    const secret = this.secret();
    if (!this.data.secretId) {
      if (offered.length === 0) {
        this.leave();
      } else if (chosen != null && !isOffered) {
        projectId.setValue(offered.length === 1 ? offered[0].id : null);
        this.projectNotice.set(this.i18nService.t("smNewSecretProjectDropped", dropped));
      }
    } else if (secret && item && !this.readOnly()) {
      const own = secret.project?.id ?? null;
      if (!rights.mayWrite(item)) {
        this.turnReadOnly(secret, item);
      } else if (!isOffered && chosen !== own) {
        projectId.setValue(own);
        this.moveDropped.set(true);
        this.projectNotice.set(this.i18nService.t("smProjectChoiceDropped", dropped));
      }
    }
  }

  /** The view without anything to change, with what is saved. */
  private turnReadOnly(secret: SmSecret, { write, connected }: SmSecretListItem) {
    this.owner.closeOwn();
    this.secret.set({ ...secret, write, connected });
    this.picked.set(undefined);
    this.disconnected.set(false);
    this.requireNothing();
    this.projectNotice.set(null);
    this.form.reset({
      name: secret.originalName ?? "",
      value: secret.value ?? "",
      projectId: secret.project?.id ?? null,
      note: secret.note ?? "",
    });
    this.lowered.set(true);
  }

  private leave() {
    this.owner.end();
    this.toastService.showToast({
      variant: "warning",
      message: this.i18nService.t("smDialogAccessLost"),
    });
    forceClose(this.dialogRef);
  }

  private async loadEntry(cipherId: string) {
    const ciphers = await loadCiphers(this.accountService, this.cipherService);
    this.savedEntry.set(ciphers.find(({ id }) => id === cipherId) ?? null);
  }

  private connectedWith(cipher: CipherView, { field, fieldName }: SmLinkInput | SmSecretLink) {
    const label = field === "custom" ? (fieldName ?? "") : this.i18nService.t(FIELD_KEYS[field]);
    return this.i18nService.t("smConnectedWith", visibleText(cipher.name), visibleText(label));
  }

  protected async chooseFromVault() {
    if (this.loading() || !this.rights().connect) {
      return;
    }
    const { organizationId, secretId } = this.data;
    const dialog = this.owner.own(
      openVaultPickerDialog(this.dialogService, { organizationId, multiple: secretId == null }),
    );
    const picked = await firstValueFrom(dialog.closed);
    if (!this.owner.isOpen() || !picked?.length) {
      return;
    }
    if (picked.length === 1) {
      this.fill(picked[0]);
      return;
    }
    const { name, projectId, note } = this.form.getRawValue();
    const created = await createSecretsFromVault(
      this.dialogService,
      { organizationId, projects: this.projects(), picked, name, projectId, note },
      (ref) => this.owner.own(ref),
    );
    // Otherwise the user is back here, with everything typed before
    if (created && this.owner.isOpen()) {
      await this.dialogRef.close(true);
    }
  }

  protected async useVaultValue() {
    const link = this.secret()?.link;
    const cipher = this.savedEntry();
    if (
      !this.rights().connect ||
      !link ||
      !cipher ||
      !(await this.passwordRepromptService.passwordRepromptCheck(cipher))
    ) {
      return;
    }
    const value = getVaultValue(cipher, link);
    if (!this.owner.isOpen() || value == null) {
      return;
    }
    if (isTooLong(value)) {
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("smValueTooLong"),
      });
      return;
    }
    this.fill({ cipher, value, link: linkTo(cipher, link) });
  }

  private fill(picked: VaultPick) {
    this.picked.set(picked);
    this.form.controls.value.setValue(picked.value);
    this.form.controls.value.markAsDirty();
  }

  protected disconnect() {
    if (!this.rights().connect) {
      return;
    }
    this.picked.update((picked) => picked && { ...picked, link: null });
    this.disconnected.set(true);
    this.form.controls.value.markAsDirty();
  }

  protected async generate() {
    const dialog = smDialog(
      this.data.organizationId,
      WebVaultGeneratorDialogComponent.open(this.dialogService, { data: { type: "password" } }),
    );
    this.owner.own(dialog);
    const result = await firstValueFrom(dialog.closed);
    if (!this.owner.isOpen() || this.readOnly()) {
      return;
    }
    if (result?.action === WebVaultGeneratorDialogAction.Selected && result.generatedValue) {
      this.form.controls.value.setValue(result.generatedValue);
      this.form.controls.value.markAsDirty();
    }
  }

  protected async copyValue() {
    if (this.rightsUnknown()) {
      return;
    }
    const { value } = this.form.getRawValue();
    const secret = this.secret();
    const isDamaged = value === "" && secret != null && secret.value == null;
    await this.secretCopyService.copy(
      this.data.organizationId,
      Promise.resolve(isDamaged ? null : value),
      "value",
      this.owner,
    );
  }

  protected readonly submit = async () => {
    this.form.markAllAsTouched();
    if (
      !this.owner.isOpen() ||
      this.loading() ||
      this.readOnly() ||
      this.guard.saving() ||
      this.form.invalid
    ) {
      return;
    }
    const secret = this.secret();
    // Also not into a project which was taken away after the button was pressed
    let target: string | null | undefined;
    const wanted = () =>
      this.owner.isOpen() &&
      !this.readOnly() &&
      (target == null || this.projects().some(({ id }) => id === target));
    let saved = false;
    // Only the move which was set back, so "edited" would be wrong
    let nothing = false;
    await this.guard.save(async () => {
      try {
        if (secret) {
          const changes = this.changes(secret);
          target = changes.projectId;
          if (Object.keys(changes).length > 0) {
            await this.secretsManagerService.updateSecret(secret, changes, wanted);
          } else {
            nothing = this.moveDropped();
          }
        } else {
          const input = this.form.getRawValue();
          const link = this.newPick()?.link;
          target = input.projectId;
          await this.secretsManagerService.createSecret(
            this.data.organizationId,
            {
              ...input,
              value: this.pickedValue(input.value) ?? input.value,
              ...(link && { link }),
            },
            wanted,
          );
        }
        saved = true;
      } catch (error) {
        // Nothing to tell anybody about a dialog or a right which is gone
        if (wanted()) {
          throw error;
        }
      }
    });
    if (!saved || !this.owner.isOpen()) {
      return;
    }
    if (nothing) {
      // The fields show what is saved, so there is nothing to ask about
      this.form.markAsPristine();
      this.toastService.showToast({
        variant: "info",
        message: this.i18nService.t("smNothingChanged"),
      });
      await this.dialogRef.close(false);
      return;
    }
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(secret ? "secretEdited" : "secretCreated"),
    });
    await this.dialogRef.close(true);
  };

  /** The value from the vault, as long as the field still shows it. */
  private pickedValue(value: string): string | undefined {
    const picked = this.picked();
    return picked && !differs(value, picked.value) ? picked.value : undefined;
  }

  /**
   * `undefined` leaves the connection as it is. A value without it then counts as changed here, and the user is asked
   * about that later.
   */
  private linkChange(secret: SmSecret): SmLinkInput | null | undefined {
    return this.newPick()?.link ?? (this.disconnected() && secret.link ? null : undefined);
  }

  private changes(secret: SmSecret): Partial<SmSecretInput> {
    const { name, value, projectId, note } = this.form.getRawValue();
    const picked = this.pickedValue(value);
    const newValue =
      picked ??
      (differs(value, secret.value ?? "")
        ? withLineBreaksOf(secret.value ?? "", value)
        : undefined);
    const link = this.linkChange(secret);
    return {
      ...(name !== (secret.originalName ?? "") && { name }),
      ...(newValue !== undefined && newValue !== secret.value && { value: newValue }),
      ...(projectId !== (secret.project?.id ?? null) && { projectId }),
      ...(differs(note, secret.note ?? "") && { note: withLineBreaksOf(secret.note ?? "", note) }),
      ...(link !== undefined && { link }),
    };
  }
}

/** Closes with `true` when something was saved. */
export const openSecretDialog = (dialogService: DialogService, data: SecretDialogData) =>
  smDialog(
    data.organizationId,
    dialogService.open<boolean, SecretDialogData>(SecretDialogComponent, { data }),
  );
