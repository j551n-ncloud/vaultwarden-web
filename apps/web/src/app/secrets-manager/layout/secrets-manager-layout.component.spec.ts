import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, Router } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";

import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";
import { renderTemplateOf } from "../shared/template-stubs";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";

import { SecretsManagerLayoutComponent } from "./secrets-manager-layout.component";

const organization = (changes = {}) => ({
  id: "o1",
  canAccessSecretsManager: true,
  useEvents: true,
  ...changes,
});

describe("secrets manager layout", () => {
  const router = mock<Router>();
  let organizations: BehaviorSubject<unknown[]>;

  beforeEach(() => {
    jest.resetAllMocks();
    organizations = new BehaviorSubject<unknown[]>([organization()]);
  });

  async function open(admin: boolean) {
    const secretsManagerService = mock<SecretsManagerService>();
    secretsManagerService.projects$.mockReturnValue(of([]));
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: ActivatedRoute, useValue: { params: of({ organizationId: "o1" }) } },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: OrganizationService, useValue: { organizations$: () => organizations } },
        { provide: Router, useValue: router },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SecretSyncPromptService, useValue: mock<SecretSyncPromptService>() },
        { provide: SmRightsService, useValue: { rights$: () => of(new SmRights(admin)) } },
      ],
    });
    renderTemplateOf(SecretsManagerLayoutComponent);
    const fixture = TestBed.createComponent(SecretsManagerLayoutComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    return () =>
      Array.from(element.querySelectorAll("bit-nav-item, bit-nav-group")).map((item) =>
        item.getAttribute("route"),
      );
  }

  it("has no machine accounts and no event log for a member", async () => {
    const routes = await open(false);

    expect(routes()).toEqual(["secrets", "projects", "trash"]);
  });

  it("has everything for an Owner or Admin", async () => {
    const routes = await open(true);

    expect(routes()).toEqual(["secrets", "projects", "machine-accounts", "events", "trash"]);
  });

  it("leaves when the last access is taken away, but not while the organizations are gone", async () => {
    await open(false);
    organizations.next([]);
    expect(router.navigate).not.toHaveBeenCalled();

    organizations.next([organization({ canAccessSecretsManager: false })]);

    expect(router.navigate).toHaveBeenCalledWith(["/vault"]);
  });
});
