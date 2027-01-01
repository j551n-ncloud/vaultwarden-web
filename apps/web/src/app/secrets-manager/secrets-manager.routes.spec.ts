import { TestBed } from "@angular/core/testing";
import { CanActivateFn, Router, UrlTree } from "@angular/router";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { OrganizationUserType } from "@bitwarden/common/admin-console/enums";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SyncService } from "@bitwarden/common/vault/abstractions/sync/sync.service.abstraction";
import { ToastService } from "@bitwarden/components";

import { secretsManagerRoutes } from "./secrets-manager.routes";

const organization = (id: string, type: OrganizationUserType, on: boolean) => ({
  id,
  name: id,
  type,
  enabled: true,
  useSecretsManager: on,
  canAccessSecretsManager: on,
});

describe("secrets manager routes", () => {
  const router = mock<Router>();
  const organizations = [
    organization("a-on", OrganizationUserType.Owner, true),
    organization("b-off", OrganizationUserType.Owner, false),
    organization("c-off", OrganizationUserType.Admin, false),
    organization("d-off", OrganizationUserType.User, false),
  ];

  beforeEach(() => {
    jest.resetAllMocks();
    const syncService = mock<SyncService>();
    syncService.getLastSync.mockResolvedValue(new Date());
    router.createUrlTree.mockImplementation((commands) => commands.join(" ") as never);
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: router },
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: OrganizationService, useValue: { organizations$: () => of(organizations) } },
        { provide: SyncService, useValue: syncService },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: I18nService, useValue: mock<I18nService>() },
      ],
    });
  });

  const guard = (organizationId: string) => {
    const [canActivate] = secretsManagerRoutes[1].canActivate as CanActivateFn[];
    return TestBed.runInInjectionContext(
      () =>
        canActivate(
          { params: { organizationId } } as never,
          { root: { queryParamMap: { get: (): null => null } } } as never,
        ) as Promise<boolean | UrlTree>,
    );
  };

  it("lets an Owner into their organization which is off, also with another one on", async () => {
    await expect(guard("b-off")).resolves.toBe(true);
    await expect(guard("a-on")).resolves.toBe(true);
  });

  it.each(["c-off", "d-off"])("lets nobody else into %s which is off", async (id) => {
    await expect(guard(id)).resolves.not.toBe(true);
  });
});
