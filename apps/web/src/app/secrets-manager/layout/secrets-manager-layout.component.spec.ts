import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, Router } from "@angular/router";
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, EMPTY, of } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { OrganizationUserType } from "@bitwarden/common/admin-console/enums";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, ToastService } from "@bitwarden/components";

import * as messages from "../../../locales/en/messages.json";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { closeSmDialogs, smDialog } from "../shared/sm-dialogs";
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
  const dialogService = mock<DialogService>();
  const toastService = mock<ToastService>();
  let secretsManagerService: MockProxy<SecretsManagerService>;
  let organizations: BehaviorSubject<unknown[]>;
  let status: BehaviorSubject<AuthenticationStatus>;
  let params: BehaviorSubject<{ organizationId: string }>;
  let component: SecretsManagerLayoutComponent;
  let page: HTMLElement;

  /** One dialog of the Secrets Manager, one of another organization there, and one of another page. */
  let ours: { close: jest.Mock };
  let elsewhere: { close: jest.Mock };
  let theirs: { close: jest.Mock };

  beforeEach(() => {
    closeSmDialogs();
    jest.resetAllMocks();
    ours = { close: jest.fn() };
    elsewhere = { close: jest.fn() };
    smDialog("o1", ours as never);
    smDialog("o2", elsewhere as never);
    theirs = { close: jest.fn() };
    organizations = new BehaviorSubject<unknown[]>([organization()]);
    status = new BehaviorSubject<AuthenticationStatus>(AuthenticationStatus.Unlocked);
    params = new BehaviorSubject({ organizationId: "o1" });
  });

  async function open(admin: boolean, writable?: boolean) {
    secretsManagerService = mock<SecretsManagerService>();
    secretsManagerService.projects$.mockReturnValue(
      of(writable === undefined ? [] : [{ id: "p1", name: "a", write: writable } as never]),
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: AuthService, useValue: { authStatusFor$: () => status } },
        { provide: DialogService, useValue: dialogService },
        { provide: ToastService, useValue: toastService },
        { provide: ValidationService, useValue: mock<ValidationService>() },
        { provide: ActivatedRoute, useValue: { params } },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: OrganizationService, useValue: { organizations$: () => organizations } },
        { provide: Router, useValue: router },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SecretSyncPromptService, useValue: mock<SecretSyncPromptService>() },
        {
          provide: SmRightsService,
          useValue: { rights$: () => of(new SmRights(admin)), changes$: () => EMPTY },
        },
      ],
    });
    renderTemplateOf(SecretsManagerLayoutComponent);
    const fixture = TestBed.createComponent(SecretsManagerLayoutComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    component = fixture.componentInstance;
    page = element;
    // What is shown by now, after what changed since it was opened
    return () => {
      fixture.detectChanges();
      return Array.from(element.querySelectorAll("bit-nav-item, bit-nav-group")).map((item) =>
        item.getAttribute("route"),
      );
    };
  }

  it("has no machine accounts and no event log for a member", async () => {
    const routes = await open(false, true);

    expect(routes()).toEqual(["secrets", "projects", "trash"]);
  });

  it("has everything for an Owner or Admin", async () => {
    const routes = await open(true);

    expect(routes()).toEqual(["secrets", "projects", "machine-accounts", "events", "trash"]);
  });

  it("leaves and closes dialogs when the last access is taken away", async () => {
    await open(false);

    organizations.next([organization({ canAccessSecretsManager: false })]);

    expect(ours.close).toHaveBeenCalled();
    expect(theirs.close).not.toHaveBeenCalled();
    expect(elsewhere.close).not.toHaveBeenCalled();
    expect(dialogService.closeAll).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(["/vault"]);
  });

  it("leaves when the membership is removed, but not while locked", async () => {
    await open(false);
    status.next(AuthenticationStatus.Locked);
    organizations.next([]);
    expect(router.navigate).not.toHaveBeenCalled();

    status.next(AuthenticationStatus.Unlocked);

    expect(router.navigate).toHaveBeenCalledWith(["/vault"]);
  });

  it.each(["machine-accounts", "events"])("leaves %s after a demotion", async (page) => {
    Object.defineProperty(router, "url", { value: `/sm/o1/${page}`, configurable: true });
    organizations.next([organization({ isAdmin: true })]);
    await open(true);
    expect(router.navigate).not.toHaveBeenCalled();

    organizations.next([organization({ isAdmin: false })]);

    expect(ours.close).toHaveBeenCalled();
    expect(elsewhere.close).not.toHaveBeenCalled();
    expect(dialogService.closeAll).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(["/sm", "o1", "secrets"]);
    Object.defineProperty(router, "url", { value: "", configurable: true });
  });

  it("has no trash for a member who can write no project", async () => {
    const routes = await open(false, false);

    expect(routes()).toEqual(["secrets", "projects"]);
  });

  it("says why when the last project was the open one", async () => {
    Object.defineProperty(router, "url", { value: "/sm/o1/projects/p1", configurable: true });
    await open(false);

    organizations.next([organization({ canAccessSecretsManager: false })]);

    expect(toastService.showToast.mock.calls).toEqual([
      [{ variant: "warning", message: "smProjectPageLeft" }],
    ]);
    Object.defineProperty(router, "url", { value: "", configurable: true });
  });

  const off = {
    type: OrganizationUserType.Owner,
    enabled: true,
    useSecretsManager: false,
    canAccessSecretsManager: false,
  };

  it("asks nothing and shows no pages to an Owner while it is off", async () => {
    organizations.next([organization({ ...off, isAdmin: true })]);

    const routes = await open(true);

    expect(routes()).toEqual([]);
    expect(secretsManagerService.projects$).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("stays and closes dialogs when an Owner's organization is switched off", async () => {
    const routes = await open(true);

    organizations.next([organization(off)]);

    expect(ours.close).toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(routes()).toEqual([]);
  });

  const owner = {
    type: OrganizationUserType.Owner,
    enabled: true,
    useSecretsManager: true,
  };

  it("offers an Owner their own organizations which are off, marked, and asks nothing of them", async () => {
    const dark = organization({ ...off, id: "o2" });
    const darker = organization({ ...off, id: "o3" });
    const foreign = organization({ ...off, id: "o4", type: OrganizationUserType.Admin });
    organizations.next([organization(owner), dark, darker, foreign]);
    await open(true);
    const layout = component as any;

    expect([dark, darker, foreign].map(layout.hasSmPage)).toEqual([true, true, false]);
    expect([organization(owner), dark, darker].map(layout.offMark)).toEqual([
      undefined,
      "smOffMark",
      "smOffMark",
    ]);
    for (const organizationId of ["o2", "o3"]) {
      params.next({ organizationId });
      TestBed.tick();
      expect(page.querySelector("app-sm-off")).not.toBeNull();
      expect(page.querySelector("router-outlet")).toBeNull();
    }
    expect(secretsManagerService.projects$.mock.calls).toEqual([["o1"]]);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("asks before switching off, and the Owner lands on the off page", async () => {
    organizations.next([organization(owner)]);
    dialogService.openSimpleDialogRef.mockReturnValue({ closed: of(true) } as never);
    await open(true);
    secretsManagerService.setEnabled.mockImplementation(async () =>
      organizations.next([organization(off)]),
    );

    await (component as any).switchOff("o1");
    TestBed.tick();

    expect(dialogService.openSimpleDialogRef.mock.calls[0][0]).toMatchObject({
      content: { key: "smSwitchOffText" },
    });
    expect(secretsManagerService.setEnabled).toHaveBeenCalledWith("o1", false);
    expect(router.navigate.mock.calls).toEqual([[["/sm", "o1"]]]);
    expect(page.querySelector("app-sm-off")).not.toBeNull();
    expect(messages.smSwitchOffText.message).toContain(
      "When you switch it on again, the same access tokens work again.",
    );
  });
});
