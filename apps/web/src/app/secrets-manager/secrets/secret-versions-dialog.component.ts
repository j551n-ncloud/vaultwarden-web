import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { switchMap } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SharedModule } from "../../shared";
import { rereadWithPauses } from "../shared/reread";
import { SecretCopyService } from "../shared/secret-copy.service";
import { SmSecret, SmSecretListItem } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { askSm, dialogOwner, forceClose, smDialog } from "../shared/sm-dialogs";
import { SmNamesService } from "../shared/sm-names.service";
import { NO_RIGHTS, SmRightsService } from "../shared/sm-rights";
import { visibleValue } from "../shared/visible-text";

import { SecretHistoryRow, secretHistory } from "./secret-history";
import { isTooLong, linkTo, loadCiphers, newerVaultValue } from "./vault-entry";

type HistoryRow = SecretHistoryRow & {
  setBy: string;
  shown: boolean;
  /** With what can't be seen written out. Copying and using take the value itself. */
  shownValue: string;
};

@Component({
  selector: "app-sm-secret-versions-dialog",
  templateUrl: "secret-versions-dialog.component.html",
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecretVersionsDialogComponent {
  protected readonly secret = inject<SmSecretListItem>(DIALOG_DATA);
  private readonly dialogRef = inject<DialogRef<boolean>>(DialogRef);
  private readonly accountService = inject(AccountService);
  private readonly cipherService = inject(CipherService);
  private readonly dialogService = inject(DialogService);
  private readonly i18nService = inject(I18nService);
  private readonly passwordRepromptService = inject(PasswordRepromptService);
  private readonly secretCopyService = inject(SecretCopyService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly smRightsService = inject(SmRightsService);
  private readonly smNamesService = inject(SmNamesService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly rows = signal<HistoryRow[] | undefined>(undefined);
  protected readonly saving = signal(false);
  /** As it is now, the list could be older. */
  private readonly current = signal<SmSecret | undefined>(undefined);
  protected readonly rights = signal(NO_RIGHTS);
  /** Whether a value can be restored or taken from the vault. */
  protected readonly mayWrite = computed(() => {
    const secret = this.current();
    return secret != null && this.rights().mayWrite(secret);
  });
  /** Only when it has a newer value than the secret. */
  private readonly entry = signal<CipherView | undefined>(undefined);
  private readonly passwordGiven = signal(false);

  /** The last try to read the rights failed, then no value is revealed or copied. */
  protected readonly rightsUnknown = signal(false);
  private readonly owner = dialogOwner();
  /** The questions about a change. Those which only read stay when write is taken away. */
  private readonly writing = dialogOwner();
  private readonly loaded: Promise<void>;

  constructor() {
    this.loaded = this.load();
    this.smRightsService
      .changes$(this.secret.organizationId)
      .pipe(
        switchMap(() =>
          rereadWithPauses(
            () => this.readAccess(),
            () => this.hideValues(),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((follow) => {
        this.rightsUnknown.set(false);
        follow();
      });
  }

  /** Asks what a member may do by now, and returns what follows from it. No value is asked for again. */
  private async readAccess(): Promise<() => void> {
    try {
      await this.loaded;
      const { organizationId, id } = this.secret;
      const rights = await this.smRightsService.rights(organizationId);
      // Owners and Admins don't lose access to single projects
      if (rights.manage) {
        return () => {};
      }
      // Not a member when it was opened: names are shown which a member must not see
      if (this.rights().manage) {
        return () => this.leave();
      }
      const secrets = await this.secretsManagerService.getSecrets(organizationId);
      const item = secrets.find((secret) => secret.id === id);
      if (!item) {
        return () => this.leave();
      }
      return () => {
        const current = this.current();
        if (current && this.mayWrite() && !rights.mayWrite(item)) {
          this.writing.closeOwn();
          this.current.set({ ...current, write: item.write, connected: item.connected });
        }
      };
    } catch (error) {
      // Only "not found" says that something is gone. Otherwise it is asked again, and the server checks every write
      // anyway
      if (error instanceof ErrorResponse && error.statusCode === 404) {
        return () => this.leave();
      }
      throw error;
    }
  }

  private hideValues() {
    this.rightsUnknown.set(true);
    this.rows.update((rows) => rows?.map((row) => ({ ...row, shown: false })));
  }

  private leave() {
    this.owner.end();
    this.writing.end();
    this.toastService.showToast({
      variant: "warning",
      message: this.i18nService.t("smDialogAccessLost"),
    });
    forceClose(this.dialogRef);
  }

  private async load() {
    const { organizationId, id } = this.secret;
    try {
      const rights = await this.smRightsService.rights(organizationId);
      if (!this.owner.isOpen()) {
        return;
      }
      // Members get no names: the server refuses these lists to them, and at an official path that logs them out
      const names = rights.manage
        ? Promise.all([
            this.smNamesService.members(organizationId, () => this.owner.isOpen()),
            this.smNamesService.machineAccounts(organizationId),
            // No names for somebody who isn't an Owner or Admin anymore, the values are still theirs to see
          ]).catch((): null => null)
        : null;
      const [versions, secret, editors] = await Promise.all([
        this.secretsManagerService.getSecretVersions(this.secret),
        this.secretsManagerService.getSecret(organizationId, id),
        names,
      ]);
      if (!this.owner.isOpen()) {
        return;
      }
      this.rights.set(rights);
      this.current.set(secret);
      const setBy = ({ fromVault, editor }: SecretHistoryRow) => {
        if (editors == null) {
          return "";
        }
        if (fromVault) {
          return this.i18nService.t("smCopiedFromVault");
        }
        if (!editor) {
          return "-";
        }
        const [members, machineAccounts] = editors;
        return (
          machineAccounts.get(editor.editorMachineAccountId ?? "") ??
          members.byMemberId.get(editor.editorOrganizationUserId ?? "") ??
          this.i18nService.t("unknown")
        );
      };
      const vault = rights.connect ? await this.loadVaultValue(secret) : undefined;
      this.rows.set(
        secretHistory(secret, versions, vault).map((row) => ({
          ...row,
          setBy: setBy(row),
          shown: false,
          shownValue: visibleValue(row.value ?? ""),
        })),
      );
    } catch (error) {
      if (this.owner.isOpen()) {
        this.validationService.showError(error);
        await this.dialogRef.close();
      }
    }
  }

  private async loadVaultValue(secret: SmSecret) {
    const link = secret.link;
    if (!link) {
      return undefined;
    }
    const ciphers = await loadCiphers(this.accountService, this.cipherService);
    const cipher = ciphers.find(({ id }) => id === link.cipherId);
    const value = cipher ? newerVaultValue(secret, cipher) : null;
    if (!cipher || value == null) {
      return undefined;
    }
    this.entry.set(cipher);
    const changed = link.field === "password" ? cipher.login.passwordRevisionDate : undefined;
    return { value, since: changed ?? cipher.revisionDate };
  }

  /** An entry can ask for the master password before its value is shown or used, once is enough here. */
  private async mayUse({ type }: HistoryRow): Promise<boolean> {
    if (type === "vault" && !this.passwordGiven()) {
      const given = await this.passwordRepromptService.passwordRepromptCheck(this.entry()!);
      this.passwordGiven.set(given);
      return given;
    }
    return true;
  }

  protected async toggle(row: HistoryRow) {
    if (this.rightsUnknown()) {
      return;
    }
    if (row.shown || ((await this.mayUse(row)) && this.owner.isOpen() && !this.rightsUnknown())) {
      row.shown = !row.shown;
      // A new array, so that the table is drawn again after the question for the master password
      this.rows.update((rows) => [...rows!]);
    }
  }

  protected async copy(row: HistoryRow) {
    if (this.rightsUnknown()) {
      return;
    }
    if (row.type !== "vault" || this.passwordGiven() || (await this.mayUse(row))) {
      await this.secretCopyService.copy(
        this.secret.organizationId,
        Promise.resolve(row.value),
        "value",
        this.owner,
      );
    }
  }

  protected async useVaultValue(row: HistoryRow) {
    const value = row.value!;
    if (!this.mayWrite()) {
      return;
    }
    if (isTooLong(value)) {
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("smValueTooLong"),
      });
      return;
    }
    if (await this.mayUse(row)) {
      await this.save("secretEdited", (wanted) =>
        this.secretsManagerService.updateSecret(
          this.current()!,
          { value, link: linkTo(this.entry()!, this.current()!.link!) },
          wanted,
        ),
      );
    }
  }

  protected async restore({ versionId }: HistoryRow) {
    if (!this.mayWrite()) {
      return;
    }
    const confirmed = await askSm(
      this.secret.organizationId,
      this.dialogService,
      {
        title: { key: "restoreVersionConfirmTitle" },
        content: { key: "restoreVersionConfirmMessage" },
        type: "warning",
        acceptButtonText: { key: "restore" },
      },
      this.writing,
    );
    if (confirmed) {
      await this.save("secretVersionRestored", (wanted) =>
        this.secretsManagerService.restoreSecretVersion(this.current()!, versionId!, wanted),
      );
    }
  }

  private refused() {
    this.toastService.showToast({
      variant: "error",
      message: this.i18nService.t("smRestoreRefused"),
    });
  }

  private async save(message: string, action: (wanted: () => boolean) => Promise<void>) {
    const wanted = () => this.owner.isOpen() && this.mayWrite();
    if (this.saving() || !this.owner.isOpen()) {
      return;
    }
    // Also when write was taken away while the question was open
    if (!wanted()) {
      this.refused();
      return;
    }
    this.saving.set(true);
    this.dialogRef.disableClose = true;
    try {
      await action(wanted);
    } catch (error) {
      if (this.owner.isOpen()) {
        if (!wanted() || (error instanceof ErrorResponse && error.statusCode === 404)) {
          this.refused();
        } else {
          this.validationService.showError(error);
        }
      }
      return;
    } finally {
      this.dialogRef.disableClose = false;
      this.saving.set(false);
    }
    if (!this.owner.isOpen()) {
      return;
    }
    this.toastService.showToast({ variant: "success", message: this.i18nService.t(message) });
    await this.dialogRef.close(true);
  }
}

/** Closes with `true` when the value was changed. */
export const openSecretVersionsDialog = (dialogService: DialogService, data: SmSecretListItem) =>
  smDialog(
    data.organizationId,
    dialogService.open<boolean, SmSecretListItem>(SecretVersionsDialogComponent, { data }),
  );
