import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SharedModule } from "../../shared";
import { SecretCopyService } from "../shared/secret-copy.service";
import { SmSecret, SmSecretListItem } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmNamesService } from "../shared/sm-names.service";

import { SecretHistoryRow, secretHistory } from "./secret-history";
import { isTooLong, linkTo, loadCiphers, newerVaultValue } from "./vault-entry";

type HistoryRow = SecretHistoryRow & { setBy: string; shown: boolean };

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
  private readonly smNamesService = inject(SmNamesService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly rows = signal<HistoryRow[] | undefined>(undefined);
  protected readonly saving = signal(false);
  /** As it is now, the list could be older. */
  private readonly current = signal<SmSecret | undefined>(undefined);
  /** Only when it has a newer value than the secret. */
  private readonly entry = signal<CipherView | undefined>(undefined);
  private readonly passwordGiven = signal(false);

  constructor() {
    void this.load();
  }

  private async load() {
    const { organizationId, id } = this.secret;
    try {
      const [versions, secret, members, machineAccounts] = await Promise.all([
        this.secretsManagerService.getSecretVersions(this.secret),
        this.secretsManagerService.getSecret(organizationId, id),
        this.smNamesService.members(organizationId),
        this.smNamesService.machineAccounts(organizationId),
      ]);
      this.current.set(secret);
      this.rows.set(
        secretHistory(secret, versions, await this.loadVaultValue(secret)).map((row) => ({
          ...row,
          setBy: row.fromVault
            ? this.i18nService.t("smCopiedFromVault")
            : row.editor
              ? (machineAccounts.get(row.editor.editorMachineAccountId ?? "") ??
                members.byMemberId.get(row.editor.editorOrganizationUserId ?? "") ??
                this.i18nService.t("unknown"))
              : "-",
          shown: false,
        })),
      );
    } catch (error) {
      this.validationService.showError(error);
      await this.dialogRef.close();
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
    if (row.shown || (await this.mayUse(row))) {
      row.shown = !row.shown;
      // A new array, so that the table is drawn again after the question for the master password
      this.rows.update((rows) => [...rows!]);
    }
  }

  protected async copy(row: HistoryRow) {
    if (row.type !== "vault" || this.passwordGiven() || (await this.mayUse(row))) {
      await this.secretCopyService.copy(Promise.resolve(row.value));
    }
  }

  protected async useVaultValue(row: HistoryRow) {
    const value = row.value!;
    if (isTooLong(value)) {
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("smValueTooLong"),
      });
      return;
    }
    if (await this.mayUse(row)) {
      await this.save("secretEdited", () =>
        this.secretsManagerService.updateSecret(this.current()!, {
          value,
          link: linkTo(this.entry()!, this.current()!.link!),
        }),
      );
    }
  }

  protected async restore({ versionId }: HistoryRow) {
    const confirmed = await this.dialogService.openSimpleDialog({
      title: { key: "restoreVersionConfirmTitle" },
      content: { key: "restoreVersionConfirmMessage" },
      type: "warning",
      acceptButtonText: { key: "restore" },
    });
    if (confirmed) {
      await this.save("secretVersionRestored", () =>
        this.secretsManagerService.restoreSecretVersion(this.current()!, versionId!),
      );
    }
  }

  private async save(message: string, action: () => Promise<void>) {
    if (this.saving()) {
      return;
    }
    this.saving.set(true);
    this.dialogRef.disableClose = true;
    try {
      await action();
    } catch (error) {
      this.validationService.showError(error);
      return;
    } finally {
      this.dialogRef.disableClose = false;
      this.saving.set(false);
    }
    this.toastService.showToast({ variant: "success", message: this.i18nService.t(message) });
    await this.dialogRef.close(true);
  }
}

/** Closes with `true` when the value was changed. */
export const openSecretVersionsDialog = (dialogService: DialogService, data: SmSecretListItem) =>
  dialogService.open<boolean, SmSecretListItem>(SecretVersionsDialogComponent, { data });
