import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core";
import { lastValueFrom } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, ToastService } from "@bitwarden/components";

import { SharedModule } from "../../shared";
import { SmAccessToken, SmMachineAccount } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { openAccessTokenDialog } from "./access-token-dialog.component";

/** Creating and revoking happens at once, not with the "Save" of the dialog around it. */
@Component({
  selector: "app-sm-access-tokens",
  templateUrl: "access-tokens.component.html",
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccessTokensComponent {
  private readonly dialogService = inject(DialogService);
  private readonly i18nService = inject(I18nService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  readonly account = input.required<SmMachineAccount>();

  protected readonly tokens = signal<SmAccessToken[] | undefined>(undefined);
  protected readonly failed = signal(false);

  private readonly newestRequest = signal<symbol | undefined>(undefined);

  constructor() {
    effect(() => {
      this.account();
      untracked(() => {
        void this.load();
      });
    });
  }

  protected async load() {
    const request = Symbol();
    this.newestRequest.set(request);
    this.failed.set(false);
    try {
      const tokens = await this.secretsManagerService.getAccessTokens(this.account());
      // An older answer could show a token again which is revoked by now
      if (request === this.newestRequest()) {
        this.tokens.set(tokens);
      }
    } catch (error) {
      this.validationService.showError(error);
      if (request === this.newestRequest()) {
        this.tokens.set(undefined);
        this.failed.set(true);
      }
    }
  }

  protected isExpired({ expireAt }: SmAccessToken): boolean {
    return expireAt != null && new Date(expireAt) <= new Date();
  }

  protected async create() {
    await lastValueFrom(openAccessTokenDialog(this.dialogService, this.account()).closed, {
      defaultValue: undefined,
    });
    await this.load();
  }

  protected async revoke({ id, name }: SmAccessToken) {
    const confirmed = await this.dialogService.openSimpleDialog({
      title: { key: "revokeAccessToken" },
      content: [name, this.i18nService.t("revokeAccessTokenDesc")].join("\n\n"),
      type: "warning",
      acceptButtonText: { key: "revokeAccessToken" },
    });
    if (!confirmed) {
      return;
    }
    try {
      await this.secretsManagerService.revokeAccessToken(this.account(), id);
      this.toastService.showToast({
        variant: "success",
        message: this.i18nService.t("accessTokenRevoked"),
      });
    } catch (error) {
      this.validationService.showError(error);
    }
    await this.load();
  }
}
