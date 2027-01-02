import { ChangeDetectionStrategy, Component, computed, inject, input } from "@angular/core";
import { toObservable, toSignal } from "@angular/core/rxjs-interop";
import { switchMap } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { OrganizationUserType } from "@bitwarden/common/admin-console/enums";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { getById } from "@bitwarden/common/platform/misc";
import { DialogService } from "@bitwarden/components";

import { SharedModule } from "../../shared";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";

import { SecretsManagerService } from "./secrets-manager.service";
import { askSm } from "./sm-dialogs";

/** The switch of the Secrets Manager, in the settings of the organization. Only an Owner sees it. */
@Component({
  selector: "app-sm-switch-setting",
  template: `
    @if (isOwner()) {
      <h1 bitTypography="h1" class="tw-mt-16 tw-pb-2.5">{{ "secretsManager" | i18n }}</h1>
      @if (on()) {
        <p bitTypography="body1">{{ "smOnText" | i18n }}</p>
        <button type="button" bitButton buttonType="secondary" [bitAction]="switchOff">
          {{ "smSwitchOff" | i18n }}
        </button>
      } @else {
        <p bitTypography="body1">{{ "smOffText" | i18n }}</p>
        <button type="button" bitButton buttonType="secondary" [bitAction]="switchOn">
          {{ "smSwitchOn" | i18n }}
        </button>
      }
    }
  `,
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SmSwitchSettingComponent {
  private readonly accountService = inject(AccountService);
  private readonly organizationService = inject(OrganizationService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly secretSyncPromptService = inject(SecretSyncPromptService);
  private readonly dialogService = inject(DialogService);
  private readonly validationService = inject(ValidationService);

  readonly organizationId = input.required<string>();

  private readonly organization = toSignal(
    toObservable(this.organizationId).pipe(
      switchMap((organizationId) =>
        this.accountService.activeAccount$.pipe(
          getUserId,
          switchMap((userId) => this.organizationService.organizations$(userId)),
          getById(organizationId),
        ),
      ),
    ),
  );
  /** Not for an Admin: only an Owner switches the Secrets Manager. */
  protected readonly isOwner = computed(() => {
    const organization = this.organization();
    return organization?.type === OrganizationUserType.Owner && organization.enabled;
  });
  protected readonly on = computed(() => this.organization()?.useSecretsManager === true);

  protected readonly switchOff = async () => {
    const organizationId = this.organizationId();
    const confirmed = await askSm(organizationId, this.dialogService, {
      title: { key: "smSwitchOffTitle" },
      content: { key: "smSwitchOffText" },
      acceptButtonText: { key: "smSwitchOffAccept" },
      cancelButtonText: { key: "cancel" },
      type: "warning",
    });
    if (!confirmed) {
      return;
    }
    try {
      await this.secretsManagerService.setEnabled(organizationId, false);
    } catch (error) {
      this.validationService.showError(error);
    }
  };

  protected readonly switchOn = async () => {
    try {
      await this.secretsManagerService.setEnabled(this.organizationId(), true);
      // Secrets which are connected to vault entries could have missed changes
      this.secretSyncPromptService.start();
    } catch (error) {
      this.validationService.showError(error);
    }
  };
}
