import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, convertToParamMap, Router, UrlTree } from "@angular/router";
import { mock, mockReset } from "jest-mock-extended";
import { EMPTY, of, Subject } from "rxjs";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, ToastService } from "@bitwarden/components";

import { ProjectsComponent } from "../projects/projects.component";
import { SecretsComponent } from "../secrets/secrets.component";
import { ownersAndAdminsOnly, secretsManagerRoutes } from "../secrets-manager.routes";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";
import { SecretSyncService } from "../sync/secret-sync.service";
import { SmTrashComponent } from "../trash/sm-trash.component";

import { SecretCopyService } from "./secret-copy.service";
import { SmProject, SmSecretListItem } from "./secrets-manager.models";
import { SecretsManagerService } from "./secrets-manager.service";
import { SmRights, SmRightsService } from "./sm-rights";
import { controlsOf, renderTemplateOf } from "./template-stubs";

const CHANGING = [
  "newSecret",
  "newProject",
  "editSecret",
  "editProject",
  "deleteSecret",
  "deleteProject",
  "delete",
  "restore",
  "restoreSecret",
  "permanentlyDelete",
  "hardDeleteSecret",
  "smSyncWithVault",
];

const secret = (id: string, changes: Partial<SmSecretListItem> = {}) =>
  ({
    id,
    organizationId: "o1",
    name: id,
    originalName: id,
    revisionDate: "2027-01-01",
    creationDate: "2027-01-01",
    project: { id: "p1", name: "Apps" },
    link: null,
    connected: false,
    write: false,
    expiryDate: null,
    ...changes,
  }) as SmSecretListItem;

const project = (id: string, write: boolean) =>
  ({ id, name: id, originalName: id, revisionDate: "2027-01-01", write }) as SmProject;

describe("what a member sees", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const validationService = mock<ValidationService>();
  let changes: Subject<void>;

  beforeEach(() => {
    changes = new Subject();
    mockReset(secretsManagerService);
    mockReset(validationService);
    secretsManagerService.getProjects.mockResolvedValue([project("p1", false)]);
  });

  async function render<T>(
    component: new () => T,
    { admin = false, params = {} as Record<string, string> } = {},
  ) {
    const allParams = { organizationId: "o1", ...params };
    const rights = new SmRights(admin);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            params: of(allParams),
            queryParamMap: of(convertToParamMap({})),
            snapshot: { params: allParams },
          },
        },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: SecretCopyService, useValue: mock<SecretCopyService>() },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SecretSyncPromptService, useValue: mock<SecretSyncPromptService>() },
        { provide: SecretSyncService, useValue: { changed$: EMPTY } },
        {
          provide: SmRightsService,
          useValue: {
            rights: async () => rights,
            rights$: () => of(rights),
            changes$: () => changes,
          },
        },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: validationService },
      ],
    });
    renderTemplateOf(component as any);
    const fixture = TestBed.createComponent(component);
    const settle = async () => {
      for (let round = 0; round < 3; round++) {
        fixture.detectChanges();
        await fixture.whenStable();
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
    await settle();
    const element: HTMLElement = fixture.nativeElement;
    return {
      element,
      settle,
      component: fixture.componentInstance as any,
      changing: () => controlsOf(element).filter((text) => CHANGING.includes(text)),
      checkboxes: () => element.querySelectorAll("input[type=checkbox]").length,
    };
  }

  it("has no control which changes a secret with read only", async () => {
    secretsManagerService.getSecrets.mockResolvedValue([secret("s1")]);

    const page = await render(SecretsComponent);

    expect(page.element.textContent).toContain("s1");
    expect(page.changing()).toEqual([]);
    expect(page.checkboxes()).toBe(0);
    expect(controlsOf(page.element)).toContain("viewSecret");
    expect(controlsOf(page.element)).toContain("versionHistory");
  });

  it("has no control for an empty list without a writable project", async () => {
    secretsManagerService.getSecrets.mockResolvedValue([]);

    const page = await render(SecretsComponent);

    expect(page.changing()).toEqual([]);
  });

  it("changes nothing when a method is called anyway", async () => {
    secretsManagerService.getSecrets.mockResolvedValue([secret("s1")]);
    const page = await render(SecretsComponent);

    await page.component.delete([secret("s1")]);
    await page.component.add();

    expect(secretsManagerService.deleteSecrets).not.toHaveBeenCalled();
    expect(TestBed.inject(DialogService).open).not.toHaveBeenCalled();
  });

  it("can add and change secrets with write, but not connected ones", async () => {
    secretsManagerService.getProjects.mockResolvedValue([project("p1", true)]);
    secretsManagerService.getSecrets.mockResolvedValue([
      secret("s1", { write: true }),
      secret("s2", { write: true, connected: true }),
    ]);

    const page = await render(SecretsComponent);

    expect(page.changing()).toContain("newSecret");
    expect(page.changing().filter((text) => text === "editSecret")).toHaveLength(1);
    expect(page.changing().filter((text) => text === "deleteSecret")).toHaveLength(1);
    expect(page.changing()).not.toContain("smSyncWithVault");
    // The header's and the one of the secret which can be changed
    expect(page.checkboxes()).toBe(2);
    expect(page.element.querySelector("[name=bwi-refresh]")).not.toBeNull();
    expect(page.element.querySelector("a[href*=vault]")).toBeNull();
  });

  it("offers no new secret in a project with read only, even with write elsewhere", async () => {
    secretsManagerService.getProjects.mockResolvedValue([
      project("p1", false),
      project("p2", true),
    ]);
    secretsManagerService.getSecrets.mockResolvedValue([]);

    const page = await render(SecretsComponent, { params: { projectId: "p1" } });

    expect(page.changing()).toEqual([]);
  });

  it("keeps the list when the projects are refused", async () => {
    secretsManagerService.getProjects.mockRejectedValue(new ErrorResponse(null, 403));
    secretsManagerService.getSecrets.mockResolvedValue([secret("s1")]);

    const page = await render(SecretsComponent);

    expect(page.element.textContent).toContain("s1");
    expect(page.changing()).toEqual([]);
  });

  it.each([401, 403, 404])("offers to try again after a %i", async (status) => {
    secretsManagerService.getSecrets.mockRejectedValue(new ErrorResponse(null, status));

    const page = await render(SecretsComponent);

    expect(controlsOf(page.element)).toEqual(["tryAgain"]);
    expect(validationService.showError).toHaveBeenCalled();
  });

  it("can't create, edit or delete projects", async () => {
    secretsManagerService.getSecrets.mockResolvedValue([]);
    secretsManagerService.getProjects.mockResolvedValue([project("p1", true)]);

    const page = await render(ProjectsComponent);
    await page.component.add();
    await page.component.edit(project("p1", true));
    await page.component.delete([project("p1", true)]);

    expect(page.element.textContent).toContain("p1");
    expect(page.changing()).toEqual([]);
    expect(page.checkboxes()).toBe(0);
    expect(TestBed.inject(DialogService).open).not.toHaveBeenCalled();
    expect(secretsManagerService.deleteProjects).not.toHaveBeenCalled();
  });

  it("can restore from the trash, but never delete for good", async () => {
    secretsManagerService.getTrash.mockResolvedValue([secret("s1", { write: true })]);

    const page = await render(SmTrashComponent);
    await page.component.deletePermanently([secret("s1", { write: true })]);

    expect(page.changing()).toEqual(["restore", "restoreSecret"]);
    expect(secretsManagerService.deleteSecretsPermanently).not.toHaveBeenCalled();
  });

  it("can't restore what it can't write", async () => {
    secretsManagerService.getTrash.mockResolvedValue([secret("s1")]);

    const page = await render(SmTrashComponent);
    await page.component.restore([secret("s1")]);

    expect(page.changing()).toEqual([]);
    expect(page.checkboxes()).toBe(0);
    expect(secretsManagerService.restoreSecrets).not.toHaveBeenCalled();
  });

  it("leaves the page of a project which was taken away, once", async () => {
    secretsManagerService.getProjects.mockResolvedValue([project("p1", true)]);
    secretsManagerService.getSecrets.mockResolvedValue([]);
    const page = await render(SecretsComponent, { params: { projectId: "p1" } });
    const navigate = jest.spyOn(TestBed.inject(Router), "navigate").mockResolvedValue(true);

    secretsManagerService.getSecrets.mockRejectedValue(new ErrorResponse(null, 404));
    changes.next();
    await page.settle();
    changes.next();
    await page.settle();

    expect(navigate.mock.calls).toEqual([[["/sm", "o1", "secrets"], { replaceUrl: true }]]);
    expect(TestBed.inject(ToastService).showToast).toHaveBeenCalledTimes(1);
    expect(validationService.showError).not.toHaveBeenCalled();
    expect(controlsOf(page.element)).not.toContain("tryAgain");
  });

  it("says when the server refuses a restore from the trash", async () => {
    secretsManagerService.getTrash.mockResolvedValue([secret("s1", { write: true })]);
    secretsManagerService.restoreSecrets.mockRejectedValue(new ErrorResponse(null, 404));
    const page = await render(SmTrashComponent);

    await page.component.restore([secret("s1", { write: true })]);

    expect(validationService.showError).toHaveBeenCalledWith(new Error("smRestoreRefused"));
    expect(TestBed.inject(ToastService).showToast).not.toHaveBeenCalled();
  });

  it.each([SecretsComponent, SmTrashComponent])(
    "ticks only rows with a checkbox with select all (%#)",
    async (component: new () => unknown) => {
      const rows = [secret("s1", { write: true }), secret("s2")];
      secretsManagerService.getSecrets.mockResolvedValue(rows);
      secretsManagerService.getTrash.mockResolvedValue(rows);
      const page = await render(component);

      page.component.toggleAll({ target: { checked: true } });

      expect(page.component.rows().map(({ checked }: any) => checked)).toEqual([true, false]);
    },
  );

  it("shows the new rows and controls after a sync changed the access", async () => {
    secretsManagerService.getProjects.mockResolvedValue([project("p1", true)]);
    secretsManagerService.getSecrets.mockResolvedValue([secret("s1", { write: true })]);
    const page = await render(SecretsComponent);
    expect(page.changing()).toContain("newSecret");

    secretsManagerService.getProjects.mockResolvedValue([project("p1", false)]);
    secretsManagerService.getSecrets.mockResolvedValue([secret("s1")]);
    changes.next();
    await page.settle();

    expect(page.changing()).toEqual([]);
  });

  it("offers no new secret after a load which failed", async () => {
    secretsManagerService.getProjects.mockResolvedValue([project("p1", true)]);
    secretsManagerService.getSecrets.mockResolvedValue([]);
    const page = await render(SecretsComponent);

    secretsManagerService.getSecrets.mockRejectedValue(new ErrorResponse(null, 404));
    changes.next();
    await page.settle();

    expect(controlsOf(page.element)).toEqual(["tryAgain"]);
  });

  it("ignores the projects of an older load", async () => {
    let release: (projects: SmProject[]) => void;
    secretsManagerService.getProjects.mockReturnValueOnce(
      new Promise((resolve) => (release = resolve)),
    );
    secretsManagerService.getSecrets.mockResolvedValue([]);
    const page = await render(SecretsComponent);
    changes.next();
    await page.settle();

    release!([project("p1", true)]);
    await page.settle();

    expect(page.changing()).toEqual([]);
  });

  it.each(["machine-accounts", "events"])("guards the page %s", (path) => {
    const route = secretsManagerRoutes[1].children!.find((child) => child.path === path);

    expect(route!.canActivate).toContain(ownersAndAdminsOnly);
  });

  it("is all there for an Owner or Admin", async () => {
    secretsManagerService.getSecrets.mockResolvedValue([secret("s1")]);

    const page = await render(SecretsComponent, { admin: true });

    expect(page.changing()).toEqual(
      expect.arrayContaining(["newSecret", "editSecret", "deleteSecret"]),
    );
    // Without asking for anything a member needs
    expect(secretsManagerService.getProjects).not.toHaveBeenCalled();
  });

  it.each([
    [false, false],
    [true, true],
  ])("opens the pages for Owners and Admins only for them (admin: %s)", async (admin, allowed) => {
    const router = mock<Router>();
    const elsewhere = {} as UrlTree;
    router.createUrlTree.mockReturnValue(elsewhere);
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: router },
        { provide: SmRightsService, useValue: { rights: async () => new SmRights(admin) } },
      ],
    });

    const result = await TestBed.runInInjectionContext(() =>
      ownersAndAdminsOnly({ params: { organizationId: "o1" } } as any, {} as any),
    );

    expect(result).toBe(allowed ? true : elsewhere);
    if (!allowed) {
      expect(router.createUrlTree).toHaveBeenCalledWith(["/sm", "o1", "secrets"]);
    }
  });

  it.each([
    ["write is taken away", [secret("s1"), secret("s2", { write: true })], [["s2"]]],
    ["all write is taken away", [secret("s1"), secret("s2")], []],
  ])("deletes only what still can be after the yes, when %s", async (_, later, sent) => {
    const before = [secret("s1", { write: true }), secret("s2", { write: true })];
    secretsManagerService.getSecrets.mockResolvedValue(before);
    secretsManagerService.getProjects.mockResolvedValue([project("p1", true)]);
    const page = await render(SecretsComponent);
    const answer = new Subject<boolean>();
    (TestBed.inject(DialogService).open as jest.Mock).mockReturnValue({ closed: answer });
    const deleting = page.component.delete(before);

    secretsManagerService.getSecrets.mockResolvedValue(later);
    changes.next();
    await page.settle();
    answer.next(true);
    answer.complete();
    await deleting;

    expect(secretsManagerService.deleteSecrets.mock.calls.map(([, ids]) => ids)).toEqual(sent);
  });
});
