import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterModule } from "@angular/router";
import { distinctUntilChanged, filter, map, switchMap } from "rxjs";

import { SecretsManagerLogo } from "@bitwarden/assets/svg";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { Organization } from "@bitwarden/common/admin-console/models/domain/organization";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { getById } from "@bitwarden/common/platform/misc";
import { NavigationModule } from "@bitwarden/components";
import { I18nPipe } from "@bitwarden/ui-common";

import { OrgSwitcherComponent } from "../../layouts/org-switcher/org-switcher.component";
import { WebLayoutModule } from "../../layouts/web-layout.module";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { NO_RIGHTS, SmRightsService } from "../shared/sm-rights";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";

import { SmProjectNavComponent } from "./sm-project-nav.component";
import { toProjectTree } from "./sm-project-tree";

@Component({
  selector: "app-secrets-manager-layout",
  templateUrl: "secrets-manager-layout.component.html",
  imports: [
    I18nPipe,
    NavigationModule,
    OrgSwitcherComponent,
    RouterModule,
    SmProjectNavComponent,
    WebLayoutModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecretsManagerLayoutComponent {
  private readonly accountService = inject(AccountService);
  private readonly i18nService = inject(I18nService);
  private readonly organizationService = inject(OrganizationService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly rightsService = inject(SmRightsService);
  private readonly router = inject(Router);

  protected readonly logo = SecretsManagerLogo;
  protected readonly canUseSecretsManager = (organization: Organization) =>
    organization.canAccessSecretsManager;

  private readonly organizationId$ = inject(ActivatedRoute).params.pipe(
    map(({ organizationId }) => organizationId as string),
    distinctUntilChanged(),
  );

  protected readonly organization = toSignal(
    this.organizationId$.pipe(
      switchMap((organizationId) =>
        this.accountService.activeAccount$.pipe(
          getUserId,
          switchMap((userId) => this.organizationService.organizations$(userId)),
          getById(organizationId),
        ),
      ),
    ),
  );

  protected readonly rights = toSignal(
    this.organizationId$.pipe(
      switchMap((organizationId) => this.rightsService.rights$(organizationId)),
    ),
    { initialValue: NO_RIGHTS },
  );

  protected readonly projects = toSignal(
    this.organizationId$.pipe(
      switchMap((organizationId) => this.secretsManagerService.projects$(organizationId)),
      map((projects) =>
        toProjectTree(projects, (a, b) => this.i18nService.collator?.compare(a, b) ?? 0),
      ),
    ),
    { initialValue: [] },
  );

  constructor() {
    inject(SecretSyncPromptService).start();
    this.leaveWithoutAccess();
  }

  /** The guard only looks when a page is opened, and the last access can be taken away meanwhile. */
  private leaveWithoutAccess() {
    this.organizationId$
      .pipe(
        switchMap((organizationId) =>
          this.accountService.activeAccount$.pipe(
            getUserId,
            switchMap((userId) => this.organizationService.organizations$(userId)),
            getById(organizationId),
          ),
        ),
        // Nothing while locking or logging out, that has its own way out
        filter((organization) => organization != null && !organization.canAccessSecretsManager),
        takeUntilDestroyed(),
      )
      .subscribe(() => void this.router.navigate(["/vault"]));
  }
}
