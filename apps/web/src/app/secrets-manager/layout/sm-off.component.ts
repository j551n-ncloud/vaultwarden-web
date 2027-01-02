import { ChangeDetectionStrategy, Component, inject, input } from "@angular/core";

import { HeaderModule } from "../../layouts/header/header.module";
import { SharedModule } from "../../shared";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";

/** What an Owner sees while the Secrets Manager is off for the organization. It asks nothing of the Secrets Manager. */
@Component({
  selector: "app-sm-off",
  template: `
    <app-header [title]="'smOffTitle' | i18n"></app-header>
    <p bitTypography="body1">{{ "smOffText" | i18n }}</p>
    <button type="button" bitButton buttonType="primary" [bitAction]="switchOn">
      {{ "smSwitchOn" | i18n }}
    </button>
  `,
  imports: [SharedModule, HeaderModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SmOffComponent {
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly secretSyncPromptService = inject(SecretSyncPromptService);

  readonly organizationId = input.required<string>();

  protected readonly switchOn = async () => {
    await this.secretsManagerService.setEnabled(this.organizationId(), true);
    // Secrets which are connected to vault entries could have missed changes
    this.secretSyncPromptService.start();
  };
}
