import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { filter, firstValueFrom, map, merge, take } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SharedModule } from "../../shared";
import { dialogOwner, forceClose, smDialog } from "../shared/sm-dialogs";
import { SmNamesService } from "../shared/sm-names.service";
import { SmRightsService } from "../shared/sm-rights";
import { FIELD_KEYS } from "../shared/vault-value";
import { hasControlCharacters, visibleText, visibleValue } from "../shared/visible-text";

import { SecretSyncService, SyncQuestion } from "./secret-sync.service";

/** Shows both values of a connected secret and asks which one is right. */
@Component({
  selector: "app-sm-secret-sync-dialog",
  templateUrl: "secret-sync-dialog.component.html",
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecretSyncDialogComponent {
  protected readonly question = inject<SyncQuestion>(DIALOG_DATA);
  private readonly dialogRef = inject<DialogRef<boolean>>(DialogRef);
  private readonly i18nService = inject(I18nService);
  private readonly passwordRepromptService = inject(PasswordRepromptService);
  private readonly secretSyncService = inject(SecretSyncService);
  private readonly smNamesService = inject(SmNamesService);
  private readonly validationService = inject(ValidationService);

  private readonly link = this.question.secret.link;
  /** Otherwise only the secret has a new value. */
  protected readonly bothChanged = this.link.state !== "secretChanged";
  protected readonly entryName = visibleText(this.question.entry.name);
  protected readonly fieldName =
    this.link.field === "custom"
      ? visibleText(this.link.fieldName ?? "")
      : this.i18nService.t(FIELD_KEYS[this.link.field]);
  /** The vault only keeps old passwords. */
  protected readonly keepsHistory = this.link.field === "password";

  /** A machine account may have written it. */
  protected readonly isSuspicious = hasControlCharacters(this.question.secret.value);

  protected readonly changedBy = signal("");
  protected readonly valuesShown = signal(false);
  protected readonly saving = signal(false);
  protected readonly values = computed(() =>
    [
      { labelKey: "smValueInSecret", value: this.question.secret.value },
      { labelKey: "smValueInVault", value: this.question.vaultValue ?? "" },
    ].map(({ labelKey, value }) => ({
      labelKey,
      text: value === "" ? "" : this.valuesShown() ? visibleValue(value) : "••••••••",
    })),
  );

  private readonly confirmed = signal(false);

  private readonly owner = dialogOwner();

  constructor() {
    // It can be open outside of the Secrets Manager, and it shows values
    const rightsService = inject(SmRightsService);
    const { organizationId } = this.question.secret;
    merge(
      rightsService.rights$(organizationId).pipe(map(({ connect }) => !connect)),
      // Or the organization switches the Secrets Manager off
      rightsService.off$(organizationId),
    )
      .pipe(filter(Boolean), take(1), takeUntilDestroyed())
      .subscribe(() => {
        this.owner.end();
        forceClose(this.dialogRef);
      });
    void this.loadName();
  }

  private async loadName() {
    const { organizationId } = this.question.secret;
    const { secretChangedByMachineAccountId, secretChangedByOrganizationUserId } = this.link;
    try {
      const name = secretChangedByMachineAccountId
        ? (await this.smNamesService.machineAccounts(organizationId)).get(
            secretChangedByMachineAccountId,
          )
        : (
            await this.smNamesService.members(organizationId, () => this.owner.isOpen())
          ).byMemberId.get(secretChangedByOrganizationUserId ?? "");
      this.changedBy.set(name ?? this.i18nService.t("unknown"));
    } catch {
      this.changedBy.set(this.i18nService.t("unknown"));
    }
  }

  /** Once is enough for this dialog. */
  private async confirmMasterPassword(): Promise<boolean> {
    if (!this.confirmed()) {
      this.confirmed.set(
        await this.passwordRepromptService.passwordRepromptCheck(this.question.entry),
      );
    }
    return this.confirmed() && this.owner.isOpen();
  }

  protected async toggleValues() {
    if (this.valuesShown() || (await this.confirmMasterPassword())) {
      this.valuesShown.update((shown) => !shown);
    }
  }

  protected async useSecretValue() {
    if (await this.confirmMasterPassword()) {
      await this.answer((wanted) => this.secretSyncService.useSecretValue(this.question, wanted));
    }
  }

  protected async useVaultValue() {
    if (await this.confirmMasterPassword()) {
      await this.answer((wanted) => this.secretSyncService.useVaultValue(this.question, wanted));
    }
  }

  protected async keepBoth() {
    await this.answer((wanted) => this.secretSyncService.keepBoth(this.question, wanted));
  }

  private async answer(action: (wanted: () => boolean) => Promise<void>) {
    if (!this.owner.isOpen() || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.dialogRef.disableClose = true;
    try {
      await action(() => this.owner.isOpen());
    } catch (error) {
      // Something was changed since the question was asked, so it is asked again with the new values
      if (this.owner.isOpen()) {
        this.validationService.showError(error);
      }
    } finally {
      this.dialogRef.disableClose = false;
      this.saving.set(false);
    }
    if (this.owner.isOpen()) {
      await this.dialogRef.close(true);
    }
  }
}

/** Returns `false` when the user wants to decide later. */
export async function openSecretSyncDialog(
  dialogService: DialogService,
  data: SyncQuestion,
): Promise<boolean> {
  const dialogRef = smDialog(
    data.secret.organizationId,
    dialogService.open<boolean, SyncQuestion>(SecretSyncDialogComponent, { data }),
  );
  return (await firstValueFrom(dialogRef.closed, { defaultValue: false })) === true;
}
