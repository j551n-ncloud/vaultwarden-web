import { ChangeDetectionStrategy, Component, computed, inject } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterModule } from "@angular/router";
import { combineLatest, distinctUntilChanged, map, of, switchMap } from "rxjs";

import { SecretsManagerLogo } from "@bitwarden/assets/svg";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { OrganizationUserType } from "@bitwarden/common/admin-console/enums";
import { Organization } from "@bitwarden/common/admin-console/models/domain/organization";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { getById } from "@bitwarden/common/platform/misc";
import { DialogService, NavigationModule, ToastService } from "@bitwarden/components";
import { I18nPipe } from "@bitwarden/ui-common";

import { OrgSwitcherComponent } from "../../layouts/org-switcher/org-switcher.component";
import { WebLayoutModule } from "../../layouts/web-layout.module";
import { SmProject } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { askSm, closeSmDialogs } from "../shared/sm-dialogs";
import { NO_RIGHTS, SmRightsService } from "../shared/sm-rights";
import { hasSmPage, isSmOffForOwner } from "../shared/sm-switch";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";

import { SmOffComponent } from "./sm-off.component";
import { SmProjectNavComponent } from "./sm-project-nav.component";
import { toProjectTree } from "./sm-project-tree";

const PROJECT_PAGE = /^\/sm\/[^/]+\/projects\//;

/** The pages only for Owners and Admins, see `secrets-manager.routes.ts`. */
const ADMIN_PAGES = /^\/sm\/[^/]+\/(machine-accounts|events)($|[/?#])/;

@Component({
  selector: "app-secrets-manager-layout",
  templateUrl: "secrets-manager-layout.component.html",
  imports: [
    I18nPipe,
    NavigationModule,
    OrgSwitcherComponent,
    RouterModule,
    SmOffComponent,
    SmProjectNavComponent,
    WebLayoutModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecretsManagerLayoutComponent {
  private readonly accountService = inject(AccountService);
  private readonly authService = inject(AuthService);
  private readonly i18nService = inject(I18nService);
  private readonly organizationService = inject(OrganizationService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly rightsService = inject(SmRightsService);
  private readonly router = inject(Router);

  private readonly dialogService = inject(DialogService);
  private readonly validationService = inject(ValidationService);
  private readonly toastService = inject(ToastService);

  protected readonly logo = SecretsManagerLogo;
  protected readonly hasSmPage = hasSmPage;
  protected readonly isSmOffForOwner = isSmOffForOwner;
  /** Tells an Owner in the switcher which organizations have it off. */
  protected readonly offMark = (organization: Organization) =>
    isSmOffForOwner(organization) ? this.i18nService.t("smOffMark") : undefined;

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

  /** Not for an Admin: only an Owner switches the Secrets Manager. */
  protected readonly maySwitchOff = computed(
    () => this.organization()?.type === OrganizationUserType.Owner,
  );

  private readonly projectList = toSignal(
    this.organizationId$.pipe(
      switchMap((organizationId) =>
        this.accountService.activeAccount$.pipe(
          getUserId,
          switchMap((userId) => this.organizationService.organizations$(userId)),
          getById(organizationId),
          map((organization) => organization?.canAccessSecretsManager === true),
          distinctUntilChanged(),
          // Nothing is asked while it is off
          switchMap((on) => (on ? this.secretsManagerService.projects$(organizationId) : of([]))),
        ),
      ),
    ),
    { initialValue: [] as SmProject[] },
  );

  protected readonly projects = computed(() =>
    toProjectTree(this.projectList(), (a, b) => this.i18nService.collator?.compare(a, b) ?? 0),
  );

  /** A member who can write no project never finds anything in the trash. */
  protected readonly hasTrash = computed(
    () => this.rights().manage || this.projectList().some(({ write }) => write === true),
  );

  constructor() {
    inject(SecretSyncPromptService).start();
    this.followAccess();
    this.organizationId$
      .pipe(
        switchMap((organizationId) => this.rightsService.changes$(organizationId)),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.secretsManagerService.reloadProjects());
  }

  protected async switchOff(organizationId: string) {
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
      // Whichever page was open, the one after switching it on again is the secrets
      await this.router.navigate(["/sm", organizationId]);
    } catch (error) {
      this.validationService.showError(error);
    }
  }

  /**
   * The guards only look when a page is opened, and access can be taken away meanwhile. Open dialogs of the Secrets
   * Manager are closed too, they can show values.
   */
  private followAccess() {
    let before: { id: string; admin: boolean } | undefined;
    this.organizationId$
      .pipe(
        switchMap((organizationId) =>
          this.accountService.activeAccount$.pipe(
            getUserId,
            switchMap((userId) =>
              combineLatest([
                this.organizationService.organizations$(userId).pipe(getById(organizationId)),
                this.authService.authStatusFor$(userId),
              ]),
            ),
            map(([organization, status]) => ({ organizationId, organization, status })),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe(({ organizationId, organization, status }) => {
        // Locking and logging out have their own way out
        if (status !== AuthenticationStatus.Unlocked) {
          return;
        }
        const was = before?.id === organizationId ? before : undefined;
        // Switched off: an Owner stays, and gets the page which says so
        if (isSmOffForOwner(organization)) {
          closeSmDialogs(organizationId);
          before = { id: organizationId, admin: true };
          return;
        }
        // Gone from the list after it was there: removed or revoked
        if (organization == null ? was != null : !organization.canAccessSecretsManager) {
          // The last project was the open one: say why the page is gone
          if (was && PROJECT_PAGE.test(this.router.url ?? "")) {
            this.toastService.showToast({
              variant: "warning",
              message: this.i18nService.t("smProjectPageLeft"),
            });
          }
          before = undefined;
          closeSmDialogs(organizationId);
          void this.router.navigate(["/vault"]);
          return;
        }
        if (organization == null) {
          return;
        }
        before = { id: organizationId, admin: organization.isAdmin };
        if (!organization.isAdmin) {
          if (was?.admin) {
            closeSmDialogs(organizationId);
          }
          if (ADMIN_PAGES.test(this.router.url ?? "")) {
            void this.router.navigate(["/sm", organizationId, "secrets"]);
          }
        }
      });
  }
}
