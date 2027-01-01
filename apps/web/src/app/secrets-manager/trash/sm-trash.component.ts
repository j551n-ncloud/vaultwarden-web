import { ScrollingModule } from "@angular/cdk/scrolling";
import { ChangeDetectionStrategy, Component, computed, inject } from "@angular/core";
import { Params } from "@angular/router";

import { EmptyTrash } from "@bitwarden/assets/svg";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { ScrollLayoutDirective, SearchModule } from "@bitwarden/components";

import { HeaderModule } from "../../layouts/header/header.module";
import { SharedModule } from "../../shared";
import { confirmFor } from "../shared/confirm-dialog.component";
import { SmSecretListItem } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmListComponent } from "../shared/sm-list.component";

type TrashRow = SmSecretListItem & { checked?: boolean };

@Component({
  selector: "app-sm-trash",
  templateUrl: "sm-trash.component.html",
  imports: [HeaderModule, ScrollingModule, ScrollLayoutDirective, SearchModule, SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SmTrashComponent extends SmListComponent<TrashRow> {
  private readonly secretsManagerService = inject(SecretsManagerService);

  protected readonly emptyIcon = EmptyTrash;
  protected readonly anyWritable = computed(() =>
    this.rows().some((secret) => this.rights().mayWrite(secret)),
  );

  protected override selectable(secret: SmSecretListItem): boolean {
    return this.rights().mayWrite(secret);
  }

  protected async load({ organizationId }: Params): Promise<TrashRow[]> {
    return await this.secretsManagerService.getTrash(organizationId);
  }

  protected async restore(chosen: TrashRow[]) {
    const secrets = chosen.filter((secret) => this.rights().mayWrite(secret));
    if (secrets.length === 0) {
      // Write was taken away after the menu was opened
      if (chosen.length > 0) {
        this.toastService.showToast({
          variant: "error",
          message: this.i18nService.t("smRestoreRefused"),
        });
      }
      return;
    }
    const one = secrets.length === 1;
    await this.change(async () => {
      try {
        await this.secretsManagerService.restoreSecrets(
          secrets[0].organizationId,
          secrets.map(({ id }) => id),
        );
      } catch (error) {
        // The server's text for this says nothing about a restore
        if (error instanceof ErrorResponse && error.statusCode === 404) {
          throw new Error(this.i18nService.t("smRestoreRefused"));
        }
        throw error;
      }
      this.showSuccess(one ? "secretRestoredSuccessToast" : "secretsRestoredSuccessToast");
    });
  }

  protected async deletePermanently(secrets: TrashRow[]) {
    if (secrets.length === 0 || !this.rights().manage) {
      return;
    }
    const one = secrets.length === 1;
    const confirmed = await confirmFor(this.dialogService, {
      titleKey: one ? "hardDeleteSecret" : "hardDeleteSecrets",
      textKey: one ? "hardDeleteSecretConfirmation" : "hardDeleteSecretsConfirmation",
      acceptKey: "permanentlyDelete",
      entries: secrets,
    });
    if (!confirmed || !this.owner.isOpen() || !this.rights().manage) {
      return;
    }
    await this.change(async () => {
      await this.secretsManagerService.deleteSecretsPermanently(secrets[0].organizationId, secrets);
      this.showSuccess(one ? "hardDeleteSuccessToast" : "hardDeletesSuccessToast");
    });
  }
}
