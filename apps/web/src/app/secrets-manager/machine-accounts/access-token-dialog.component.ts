import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { FormBuilder, Validators } from "@angular/forms";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { DIALOG_DATA, DialogRef, DialogService } from "@bitwarden/components";

import { SharedModule } from "../../shared";
import { notBlank } from "../shared/not-blank";
import { SecretCopyService } from "../shared/secret-copy.service";
import { SmMachineAccount } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { dialogOwner, smDialog } from "../shared/sm-dialogs";

@Component({
  selector: "app-sm-access-token-dialog",
  templateUrl: "access-token-dialog.component.html",
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccessTokenDialogComponent {
  protected readonly account = inject<SmMachineAccount>(DIALOG_DATA);
  private readonly dialogRef = inject(DialogRef);
  private readonly i18nService = inject(I18nService);
  private readonly secretCopyService = inject(SecretCopyService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly owner = dialogOwner();

  /** Instead of a number of days: the date of the other field. */
  protected readonly CUSTOM = 0;

  protected readonly token = signal<string | undefined>(undefined);
  protected readonly saving = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: ["", [Validators.required, notBlank]],
    days: 90 as number | null,
    date: "",
  });

  protected readonly submit = async () => {
    this.form.markAllAsTouched();
    if (!this.owner.isOpen() || this.form.invalid || this.saving() || this.token() != null) {
      return;
    }
    const expireAt = this.expireAt();
    // Neither a click next to it nor Escape may lose the token, or leave one behind which nobody has seen
    this.dialogRef.disableClose = true;
    this.saving.set(true);
    try {
      const { name } = this.form.getRawValue();
      this.token.set(
        await this.secretsManagerService.createAccessToken(this.account, name, expireAt, () =>
          this.owner.isOpen(),
        ),
      );
    } catch (error) {
      if (!this.owner.isOpen()) {
        return;
      }
      this.dialogRef.disableClose = false;
      throw error;
    } finally {
      this.saving.set(false);
    }
  };

  protected async copy(token: string) {
    await this.secretCopyService.copy(
      this.account.organizationId,
      Promise.resolve(token),
      "accessToken",
      this.owner,
    );
  }

  /** `bitDialogClose` does nothing while `disableClose` is set. */
  protected async close() {
    await this.dialogRef.close();
  }

  private expireAt(): Date | null {
    const { days, date } = this.form.getRawValue();
    if (days == null) {
      return null;
    }
    if (days !== this.CUSTOM) {
      return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    }
    const chosen = new Date(date);
    if (!(chosen > new Date())) {
      throw new Error(this.i18nService.t("smExpirationInPast"));
    }
    return chosen;
  }
}

export const openAccessTokenDialog = (dialogService: DialogService, data: SmMachineAccount) =>
  smDialog(
    data.organizationId,
    dialogService.open<void, SmMachineAccount>(AccessTokenDialogComponent, { data }),
  );
