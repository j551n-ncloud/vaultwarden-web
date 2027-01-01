import { inject } from "@angular/core";
import { CanActivateFn, Router, Routes } from "@angular/router";
import { firstValueFrom, switchMap } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";

import { organizationPermissionsGuard } from "../admin-console/organizations/guards/org-permissions.guard";
import { RouteDataProperties } from "../core";

import { SmEventsComponent } from "./events/sm-events.component";
import { SecretsManagerLayoutComponent } from "./layout/secrets-manager-layout.component";
import { MachineAccountsComponent } from "./machine-accounts/machine-accounts.component";
import { ProjectsComponent } from "./projects/projects.component";
import { SecretsComponent } from "./secrets/secrets.component";
import { SmRightsService } from "./shared/sm-rights";
import { SmTrashComponent } from "./trash/sm-trash.component";

const openFirstOrganization: CanActivateFn = async () => {
  const router = inject(Router);
  const accountService = inject(AccountService);
  const organizationService = inject(OrganizationService);
  const organizations = await firstValueFrom(
    accountService.activeAccount$.pipe(
      getUserId,
      switchMap((userId) => organizationService.organizations$(userId)),
    ),
  );
  const [first] = organizations
    .filter(({ canAccessSecretsManager, enabled }) => canAccessSecretsManager && enabled)
    .sort((a, b) => a.name.localeCompare(b.name));
  return router.createUrlTree(first ? ["/sm", first.id] : ["/"]);
};

/** Members are sent to the secrets instead. */
export const ownersAndAdminsOnly: CanActivateFn = async (route) => {
  const router = inject(Router);
  const rightsService = inject(SmRightsService);
  const organizationId: string = route.params.organizationId ?? route.parent?.params.organizationId;
  const rights = await rightsService.rights(organizationId);
  return rights.manage || router.createUrlTree(["/sm", organizationId, "secrets"]);
};

export const secretsManagerRoutes: Routes = [
  { path: "", pathMatch: "full", canActivate: [openFirstOrganization], children: [] },
  {
    path: ":organizationId",
    component: SecretsManagerLayoutComponent,
    canActivate: [
      organizationPermissionsGuard((organization) => organization.canAccessSecretsManager),
    ],
    children: [
      { path: "", pathMatch: "full", redirectTo: "secrets" },
      {
        path: "secrets",
        component: SecretsComponent,
        data: { titleId: "secrets" } satisfies RouteDataProperties,
      },
      {
        path: "projects",
        component: ProjectsComponent,
        data: { titleId: "projects" } satisfies RouteDataProperties,
      },
      {
        path: "projects/:projectId",
        component: SecretsComponent,
        data: { titleId: "secrets" } satisfies RouteDataProperties,
      },
      {
        path: "machine-accounts",
        component: MachineAccountsComponent,
        canActivate: [ownersAndAdminsOnly],
        data: { titleId: "machineAccounts" } satisfies RouteDataProperties,
      },
      {
        path: "events",
        component: SmEventsComponent,
        canActivate: [ownersAndAdminsOnly],
        data: { titleId: "eventLogs" } satisfies RouteDataProperties,
      },
      {
        path: "trash",
        component: SmTrashComponent,
        data: { titleId: "trash" } satisfies RouteDataProperties,
      },
    ],
  },
];
