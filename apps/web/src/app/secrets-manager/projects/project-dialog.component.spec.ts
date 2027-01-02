import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";
import { of } from "rxjs";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SmMachineAccount, SmProject, SmProjectAccess } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmNamesService } from "../shared/sm-names.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";
import { renderTemplateOf } from "../shared/template-stubs";

import { ProjectDialogComponent, ProjectDialogData } from "./project-dialog.component";

const project = (id: string, originalName: string) =>
  ({ id, name: originalName, originalName }) as SmProject;
const account = (id: string) => ({ id, name: id, originalName: id }) as SmMachineAccount;

describe("project dialog", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const dialogService = mock<DialogService>();
  const toastService = mock<ToastService>();
  const validationService = mock<ValidationService>();
  const smNamesService = mock<SmNamesService>();
  let access: Record<string, SmProjectAccess[]>;
  let projects: SmProject[];
  let admin: boolean;
  let useGroups: boolean;
  let dialogRef: DialogRef;
  let renderReal: boolean;
  let fixtureOfDialog: any;
  /** What happens to the component when its dialog goes away. */
  let destroy: () => void;

  beforeEach(() => {
    mockReset(secretsManagerService);
    mockReset(dialogService);
    mockReset(toastService);
    mockReset(validationService);
    mockReset(smNamesService);
    smNamesService.people.mockResolvedValue({
      members: new Map(),
      groups: new Map(),
      expected: new Map(),
    });
    secretsManagerService.getPeopleAccess.mockResolvedValue({ access: [], version: "v1" });
    access = {
      reader: [{ projectId: "apps", write: false }],
      writer: [{ projectId: "apps", write: true }],
      other: [],
    };
    projects = [project("apps", "Apps"), project("p", "old")];
    admin = true;
    useGroups = true;
    renderReal = false;
    secretsManagerService.getProjects.mockImplementation(async () => [...projects]);
    dialogRef = { close: jest.fn(), disableClose: false } as unknown as DialogRef;
    secretsManagerService.getMachineAccounts.mockResolvedValue(Object.keys(access).map(account));
    secretsManagerService.getProjectAccess.mockImplementation(async ({ id }) => ({
      access: access[id],
      mayChangeVault: id === "writer",
      version: "1",
    }));
    secretsManagerService.createProject.mockImplementation(async (_, name) => created(name));
    secretsManagerService.renameProject.mockImplementation(async ({ id }, name) => {
      projects = projects.map((item) => (item.id === id ? project(id, name) : item));
    });
  });

  /** The server lists a new project from now on. */
  function created(name: string) {
    projects = [...projects, project("new", name)];
    return "new";
  }

  async function open(data: Partial<ProjectDialogData> = {}) {
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: { organizationId: "o1", ...data } },
        { provide: DialogRef, useValue: dialogRef },
        { provide: DialogService, useValue: dialogService },
        {
          provide: I18nService,
          useValue: { t: (key: string, p1?: string) => (p1 ? `${key} ${p1}` : key) },
        },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SmNamesService, useValue: smNamesService },
        {
          provide: SmRightsService,
          useValue: { rights: async () => new SmRights(admin, useGroups) },
        },
        { provide: ToastService, useValue: toastService },
        { provide: ValidationService, useValue: validationService },
      ],
    });
    if (renderReal) {
      renderTemplateOf(ProjectDialogComponent);
    } else {
      TestBed.overrideComponent(ProjectDialogComponent, { set: { template: "", imports: [] } });
    }
    const fixture = TestBed.createComponent(ProjectDialogComponent);
    fixtureOfDialog = fixture;
    await fixture.whenStable();
    destroy = () => fixture.destroy();
    return fixture.componentInstance as any;
  }

  /** Holds the project list back until it is called. */
  function slowProjects() {
    let resolve: () => void;
    const wait = new Promise<void>((done) => (resolve = done));
    secretsManagerService.getProjects.mockImplementation(async () => {
      await wait;
      return [...projects];
    });
    return () => resolve();
  }

  async function openSlowly(name: string) {
    const load = slowProjects();
    const dialog = await open();
    dialog.form.controls.name.setValue(name);
    return { dialog, load };
  }

  const written = () =>
    secretsManagerService.setProjectAccess.mock.calls.map(
      ([{ id }, access, mayChangeVault, version]) => [id, access, mayChangeVault, version],
    );
  const conflict = () => new ErrorResponse({ Message: "changed" }, 409);

  it("names the machine accounts of the parent while the name is typed", async () => {
    const dialog = await open();
    expect(dialog.inheriting()).toEqual([]);

    dialog.form.controls.name.setValue("Apps/web");
    expect(dialog.inheriting()).toEqual([
      { account: account("reader"), write: false },
      { account: account("writer"), write: true },
    ]);

    dialog.form.controls.name.setValue("Apps2");
    expect(dialog.inheriting()).toEqual([]);
  });

  it("gives a new project the same permissions as its parent has", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");

    await dialog.submit();

    expect(written()).toEqual([
      ["reader", [...access.reader, { projectId: "new", write: false }], false, "1"],
      ["writer", [...access.writer, { projectId: "new", write: true }], true, "1"],
    ]);
  });

  it("reads again after a conflict, then names the account", async () => {
    const other = { projectId: "x", write: true };
    const versions: Record<string, string> = {};
    secretsManagerService.getProjectAccess.mockImplementation(async ({ id }) => ({
      access: access[id],
      mayChangeVault: false,
      version: versions[id] ?? "1",
    }));
    secretsManagerService.setProjectAccess.mockImplementation(async ({ id }) => {
      if (secretsManagerService.setProjectAccess.mock.calls.length === 1) {
        // Somebody else changed it
        access[id] = [...access[id], other];
        versions[id] = "2";
        throw conflict();
      }
      if (id === "writer") {
        throw conflict();
      }
      return "3";
    });
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");

    await dialog.submit();

    expect(written().map(([id]) => id)).toEqual(["reader", "reader", "writer", "writer"]);
    expect(written()[1]).toEqual([
      "reader",
      [{ projectId: "apps", write: false }, other, { projectId: "new", write: false }],
      false,
      "2",
    ]);
    expect(toastService.showToast).toHaveBeenCalledWith({
      variant: "error",
      message: ["smAccessNotGiven", "writer"],
    });
  });

  it("does not try again after another error", async () => {
    secretsManagerService.setProjectAccess.mockRejectedValue(new Error("offline"));
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");

    await dialog.submit();

    expect(written().map(([id]) => id)).toEqual(["reader", "writer"]);
  });

  it.each([true, false])("asks when a rename gives another parent, answer %s", async (answer) => {
    dialogService.open.mockReturnValue({ closed: of(answer) } as any);
    access.writer.push({ projectId: "p", write: false });
    const dialog = await open({ project: project("p", "old") });
    dialog.form.controls.name.setValue("Apps/old");
    expect(dialog.inheriting()).toEqual([]);

    await dialog.submit();

    expect(secretsManagerService.renameProject).toHaveBeenCalled();
    expect(dialogService.open).toHaveBeenCalledTimes(1);
    expect((dialogService.open.mock.calls[0][1] as any).data.entries).toEqual([account("reader")]);
    expect(written().map(([id]) => id)).toEqual(answer ? ["reader"] : []);
  });

  it("does not ask when the parent stays", async () => {
    projects = [project("apps", "Apps"), project("p", "Apps/old")];
    const dialog = await open({ project: projects[1] });
    dialog.form.controls.name.setValue("renamed");

    await dialog.submit();

    expect(secretsManagerService.renameProject.mock.calls.map(([, name]) => name)).toEqual([
      "Apps/renamed",
    ]);
    expect(dialogService.open).not.toHaveBeenCalled();
    expect(written()).toEqual([]);
  });

  it("waits locked for the names and shows them before it saves", async () => {
    const { dialog, load } = await openSlowly("Apps/web");

    const saving = dialog.submit();
    expect(dialogRef.disableClose).toBe(true);
    load();
    await saving;

    expect(secretsManagerService.createProject).not.toHaveBeenCalled();
    expect(dialog.inheriting()).toHaveLength(2);
    expect(dialogRef.disableClose).toBe(false);

    await dialog.submit();

    expect(secretsManagerService.createProject).toHaveBeenCalledTimes(1);
    expect(written()).toHaveLength(2);
  });

  it("saves at once after the wait when there is nobody to name", async () => {
    const { dialog, load } = await openSlowly("elsewhere/web");

    const saving = dialog.submit();
    load();
    await saving;

    expect(secretsManagerService.createProject).toHaveBeenCalledTimes(1);
  });

  it("does nothing once it was closed during the load", async () => {
    const { dialog, load } = await openSlowly("elsewhere/web");

    const saving = dialog.submit();
    destroy();
    load();
    await saving;

    expect(secretsManagerService.createProject).not.toHaveBeenCalled();
    expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
    expect(toastService.showToast).not.toHaveBeenCalled();
  });

  it.each([undefined, project("p", "old")])(
    "still saves after a failed load, but gives no access (%#)",
    async (existing) => {
      secretsManagerService.getMachineAccounts.mockRejectedValueOnce(new Error("offline"));
      const dialog = await open({ project: existing });
      dialog.form.controls.name.setValue("Apps/web");
      expect(dialog.loadFailed()).toBe(true);

      await dialog.submit();

      const save = existing ? "renameProject" : "createProject";
      expect(secretsManagerService[save]).toHaveBeenCalled();
      expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
      expect(toastService.showToast).toHaveBeenCalledWith({
        variant: "warning",
        message: "smAccessNotLoaded",
      });
    },
  );

  it("gives nothing when the parent access is gone or the project was added meanwhile", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    secretsManagerService.createProject.mockImplementation(async (_, name) => {
      // After the lists were read, before the access is
      secretsManagerService.getProjectAccess.mockImplementation(async ({ id }) => ({
        access: id === "reader" ? [] : [...access.writer, { projectId: "new", write: false }],
        mayChangeVault: false,
        version: "2",
      }));
      return created(name);
    });

    await dialog.submit();

    expect(secretsManagerService.createProject).toHaveBeenCalled();
    expect(written()).toEqual([]);
  });

  it.each([
    ["smWhyAccountRenamed", "reader"],
    ["smWhyParentLost", "writer"],
  ])("stops, stays and names the accounts with the reason (%s)", async (reason, first) => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    secretsManagerService.createProject.mockImplementation(async (_, name) => {
      if (reason === "smWhyAccountRenamed") {
        secretsManagerService.getMachineAccounts.mockResolvedValue([
          { ...account("reader"), originalName: "other" },
          account("writer"),
        ]);
      } else {
        access.reader = [...access.reader];
        access.writer = [];
      }
      return created(name);
    });

    await dialog.submit();

    const named = dialog.notGiven().map((item: any) => [item.account.id, item.reason]);
    expect(named).toEqual(
      first === "reader"
        ? [
            ["reader", "smWhyAccountRenamed"],
            ["writer", "smWhyStopped"],
          ]
        : [["writer", "smWhyParentLost"]],
    );
    expect(dialogRef.close).not.toHaveBeenCalled();
    expect(dialog.current().originalName).toBe("Apps/web");
    expect(written().map(([id]) => id)).toEqual(first === "reader" ? [] : ["reader"]);
  });

  it("gives nothing when the project can't be created", async () => {
    secretsManagerService.createProject.mockRejectedValue(new Error("offline"));
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");

    await expect(dialog.submit()).rejects.toThrow("offline");

    expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
  });

  /** The first save shows the new list and saves nothing, the second one saves. */
  async function saveAfterChange(dialog: any) {
    await dialog.submit();

    expect(dialog.listChanged()).toBe(true);
    expect(secretsManagerService.createProject).not.toHaveBeenCalled();
    expect(written()).toEqual([]);
    const shown = dialog.inheriting().map(({ account }: any) => account.id);

    await dialog.submit();

    expect(secretsManagerService.createProject).toHaveBeenCalledTimes(1);
    return shown;
  }

  it.each([
    ["renamed", () => [project("apps", "Moved"), project("p", "old")]],
    ["doubled", () => [...projects, project("apps2", "/Apps/")]],
    ["damaged", () => [{ ...project("apps", "Apps"), originalName: null as string | null }]],
  ])("shows it first when the parent was %s after the dialog was opened", async (_, changed) => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    expect(dialog.inheriting()).toHaveLength(2);
    projects = changed();

    expect(await saveAfterChange(dialog)).toEqual([]);
    expect(written()).toEqual([]);
  });

  it("gives a parent which is new at saving only after it was shown", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/team/web");
    projects = [...projects, project("team", "Apps/team")];
    access.other = [{ projectId: "team", write: true }];

    expect(await saveAfterChange(dialog)).toEqual(["other"]);
    expect(written().map(([id]) => id)).toEqual(["other"]);
  });

  it("shows a raised permission before it gives it", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    access.reader = [{ projectId: "apps", write: true }];

    expect(await saveAfterChange(dialog)).toEqual(["reader", "writer"]);
    expect(written()[0][1]).toContainEqual({ projectId: "new", write: true });
  });

  it("never gives more than was shown, even when it is raised while saving", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    secretsManagerService.createProject.mockImplementation(async (_, name) => {
      access.reader = [{ projectId: "apps", write: true }];
      return created(name);
    });

    await dialog.submit();

    expect(written()[0][1]).toContainEqual({ projectId: "new", write: false });
  });

  it("works with the others when the access of one can't be read", async () => {
    secretsManagerService.getProjectAccess.mockImplementation(async ({ id }) => {
      if (id === "reader") {
        throw new Error("gone");
      }
      return { access: access[id], mayChangeVault: false, version: "1" };
    });
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    expect(dialog.unchecked()).toEqual([account("reader")]);
    expect(dialog.loadFailed()).toBe(false);

    await dialog.submit();

    expect(written().map(([id]) => id)).toEqual(["writer"]);
    expect(toastService.showToast).toHaveBeenCalledWith({
      variant: "warning",
      message: ["smAccessNotChecked", "reader"],
    });
  });

  it.each([
    ["another parent", "Finance/old"],
    ["another name", "Apps/other"],
  ])("gives nothing when it has %s after the yes", async (_, name) => {
    projects = [...projects, project("finance", "Finance")];
    access.reader.push({ projectId: "finance", write: true });
    dialogService.open.mockImplementation(() => {
      projects = projects.map((item) => (item.id === "p" ? project("p", name) : item));
      return { closed: of(true) } as any;
    });
    const dialog = await open({ project: project("p", "old") });
    dialog.form.controls.name.setValue("Apps/old");

    await dialog.submit();

    expect(written()).toEqual([]);
    expect(toastService.showToast).toHaveBeenCalledWith({
      variant: "warning",
      message: "smAccessParentChanged",
    });
  });

  it("stops before the next write once it was closed", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    secretsManagerService.setProjectAccess.mockImplementation(async () => {
      destroy();
      throw conflict();
    });
    secretsManagerService.getProjectAccess.mockClear();

    await dialog.submit();

    expect(written().map(([id]) => id)).toEqual(["reader"]);
    // Three for reading the lists again, one before the write
    expect(secretsManagerService.getProjectAccess).toHaveBeenCalledTimes(4);
    expect(toastService.showToast).not.toHaveBeenCalled();
  });

  it("reads no access and shows no error once it was closed during the load", async () => {
    const load = slowProjects();
    await open();

    destroy();
    load();
    await new Promise((resolve) => setTimeout(resolve));

    expect(secretsManagerService.getProjectAccess).not.toHaveBeenCalled();
    expect(validationService.showError).not.toHaveBeenCalled();
  });

  it("reads the names again after the yes", async () => {
    dialogService.open.mockImplementation(() => {
      projects = [project("apps", "Moved"), project("p", "Apps/old")];
      return { closed: of(true) } as any;
    });
    const dialog = await open({ project: project("p", "old") });
    dialog.form.controls.name.setValue("Apps/old");

    await dialog.submit();

    expect(dialogService.open).toHaveBeenCalled();
    expect(written()).toEqual([]);
  });

  it("gives nothing when the parent is renamed while the question is open", async () => {
    projects = [project("apps", "Apps/web"), project("p", "old")];
    dialogService.open.mockImplementation(() => {
      projects = [project("apps", "Apps"), project("p", "Apps/web/api")];
      return { closed: of(true) } as any;
    });
    const dialog = await open({ project: project("p", "old") });
    dialog.form.controls.name.setValue("Apps/web/api");

    await dialog.submit();

    expect(written()).toEqual([]);
    expect(toastService.showToast).toHaveBeenCalledWith({
      variant: "warning",
      message: "smAccessParentChanged",
    });
  });

  it("names a machine account which was deleted meanwhile and stops", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    secretsManagerService.createProject.mockImplementation(async (_, name) => {
      secretsManagerService.getProjectAccess.mockImplementation(async ({ id }) => {
        if (id === "reader" && projects.some((item) => item.id === "new")) {
          // Listed a moment ago, and gone by the time its access is read for the write
          if (secretsManagerService.getProjectAccess.mock.calls.length > 3) {
            throw new ErrorResponse(null, 404);
          }
        }
        return { access: access[id], mayChangeVault: false, version: "1" };
      });
      return created(name);
    });
    secretsManagerService.getProjectAccess.mockClear();

    await dialog.submit();

    expect(written()).toEqual([]);
    expect(dialog.notGiven()).toEqual([
      { account: account("reader"), reason: "smWhyAccountRenamed" },
      { account: account("writer"), reason: "smWhyStopped" },
    ]);
  });

  it("knows that the new project exists when it stays open for a machine account", async () => {
    smNamesService.people.mockResolvedValue({
      members: new Map([["u", "Ann"]]),
      groups: new Map(),
      expected: new Map([["u", "ann@example.com"]]),
    });
    secretsManagerService.setPeopleAccess.mockResolvedValue("v2");
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");
    dialog.people().add([{ id: "u" }], false);
    secretsManagerService.createProject.mockImplementation(async (_, name) => {
      secretsManagerService.getMachineAccounts.mockResolvedValue(
        Object.keys(access).map((id) => ({ ...account(id), originalName: `${id}2` })),
      );
      return created(name);
    });
    await dialog.submit();
    expect(dialogRef.close).not.toHaveBeenCalled();
    secretsManagerService.getPeopleAccess.mockResolvedValue({
      access: [{ type: "member", id: "u", write: false }],
      version: "v2",
    });

    dialog.people().setWrite("u", true);
    await dialog.submit();

    expect(validationService.showError).not.toHaveBeenCalled();
    expect(secretsManagerService.setPeopleAccess.mock.calls.at(-1)![3]).toBe("v2");
    expect(secretsManagerService.setPeopleAccess).toHaveBeenCalledTimes(2);
  });

  describe("nest project under", () => {
    const ids = (dialog: any) => dialog.parents().map(({ id }: SmProject) => id);
    const fields = (dialog: any) => dialog.form.getRawValue();
    const renamedTo = () => secretsManagerService.renameProject.mock.calls.map(([, name]) => name);
    const createdAs = () => secretsManagerService.createProject.mock.calls.map(([, name]) => name);

    it("puts the name of the picked parent in front of a new name", async () => {
      const dialog = await open();
      dialog.form.controls.name.setValue("web");
      dialog.form.controls.parent.setValue("apps");

      // Rule 2, through the select
      expect(dialog.inheriting().map(({ account }: any) => account.id)).toEqual([
        "reader",
        "writer",
      ]);
      await dialog.submit();

      expect(createdAs()).toEqual(["Apps/web"]);
      expect(written().map(([id]) => id)).toEqual(["reader", "writer"]);
    });

    it("splits the name of an existing project", async () => {
      projects = [project("apps", "Apps"), project("w", "Apps/web/shop")];

      const dialog = await open({ project: projects[1] });

      expect(fields(dialog)).toEqual({ name: "web/shop", parent: "apps" });
      expect(dialog.form.dirty).toBe(false);
    });

    it.each([
      ["no project matches", [project("apps", "Apps")], "other/web"],
      ["two have the name", [project("a", "Apps"), project("b", "/Apps/")], "Apps/web"],
    ])("shows the whole name when %s", async (_, others, name) => {
      const current = project("w", name);
      projects = [...others, current];

      const dialog = await open({ project: current });

      expect(fields(dialog)).toEqual({ name, parent: null });
    });

    it("does not rename a project which was not changed, whatever its slashes", async () => {
      const current = project("w", "Apps/web/");
      projects = [project("apps", "//Apps"), current];
      const dialog = await open({ project: current });

      await dialog.submit();

      expect(renamedTo()).toEqual([]);
      expect(dialogRef.close).toHaveBeenCalledWith(true);
    });

    it.each([
      ["apps", "shop", "Apps/shop"],
      [null, "web", "web"],
    ])("renames with the parent %s and the name %s", async (parent, name, expected) => {
      const current = project("w", "Apps/web");
      projects = [project("apps", "Apps"), current];
      const dialog = await open({ project: current });
      dialog.form.controls.name.setValue(name);
      dialog.form.controls.parent.setValue(parent);

      await dialog.submit();

      expect(renamedTo()).toEqual([expected]);
    });

    it("asks about the machine accounts when another parent is picked", async () => {
      dialogService.open.mockReturnValue({ closed: of(true) } as any);
      const dialog = await open({ project: projects[1] });
      dialog.form.controls.parent.setValue("apps");

      await dialog.submit();

      expect(renamedTo()).toEqual(["Apps/old"]);
      expect(written().map(([id]) => id)).toEqual(["reader", "writer"]);
    });

    it("offers neither itself nor a project inside it", async () => {
      projects = [
        project("apps", "Apps"),
        project("w", "Apps/web"),
        project("c", "Apps/web/shop"),
        project("s", "/Apps/web/"),
        project("x", "Apps/web2"),
        { id: "d", name: "?", originalName: null } as SmProject,
      ];

      const dialog = await open({ project: projects[1] });

      expect(ids(dialog).sort()).toEqual(["apps", "s", "x"]);
    });

    it.each(["renamed", "deleted"])(
      "saves nothing when the picked parent was %s meanwhile",
      async (what) => {
        const dialog = await open();
        dialog.form.controls.name.setValue("web");
        dialog.form.controls.parent.setValue("apps");
        projects = what === "renamed" ? [project("apps", "Other")] : [];

        await dialog.submit();

        expect(createdAs()).toEqual([]);
        expect(dialog.parentChanged()).toBe(true);
        expect(dialogRef.close).not.toHaveBeenCalled();
      },
    );
  });

  describe("access of members and groups", () => {
    const old = () => projects[1];
    const names = (member = "Ann", group = "Devs") => ({
      members: new Map([["u", `${member} (ann@example.com)`]]),
      groups: new Map([["g", group]]),
      expected: new Map([
        ["u", "ann@example.com"],
        ["g", group],
      ]),
    });
    const conflictOnce = () =>
      secretsManagerService.setPeopleAccess.mockRejectedValueOnce(conflict());
    const saved = () =>
      secretsManagerService.setPeopleAccess.mock.calls.map(([, id, access, version]) => [
        id,
        access,
        version,
      ]);

    beforeEach(() => {
      smNamesService.people.mockResolvedValue(names());
      secretsManagerService.setPeopleAccess.mockResolvedValue("v2");
    });

    async function add(data: Partial<ProjectDialogData>) {
      const dialog = await open(data);
      dialog.people().add([{ id: "g" }], true);
      dialog.people().add([{ id: "u" }], false);
      return dialog;
    }

    const both = [
      { type: "group", id: "g", write: true, expectedName: "Devs" },
      { type: "member", id: "u", write: false, expectedName: "ann@example.com" },
    ];

    it("saves the list with the version it was read with, without renaming", async () => {
      const dialog = await add({ project: old() });

      await dialog.submit();

      expect(saved()).toEqual([["p", both, "v1"]]);
      expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
      expect(dialogRef.close).toHaveBeenCalledWith(true);
    });

    it("sends the expected name only for what was added or changed here", async () => {
      secretsManagerService.getPeopleAccess.mockResolvedValue({
        access: [
          { type: "group", id: "g", write: true },
          { type: "member", id: "u", write: false },
        ],
        version: "v1",
      });
      const dialog = await open({ project: old() });
      dialog.people().setWrite("u", true);

      await dialog.submit();

      expect(saved()[0][1]).toEqual([
        { type: "group", id: "g", write: true },
        { type: "member", id: "u", write: true, expectedName: "ann@example.com" },
      ]);
    });

    it.each([
      [true, "selectGroupsAndMembers"],
      [false, "selectMembers"],
    ])("with groups %s, says %s and asks about groups only then", async (withGroups, label) => {
      renderReal = true;
      useGroups = withGroups;
      await open({ project: old() });
      fixtureOfDialog.detectChanges();

      const labels = Array.from<Element>(
        fixtureOfDialog.nativeElement.querySelectorAll("bit-label"),
      ).map((item) => item.textContent?.trim());

      expect(labels).toContain(label);
      expect(smNamesService.people.mock.calls.map(([, groups]) => groups)).toEqual([withGroups]);
    });

    /** Both have access already. */
    const withBoth = () =>
      secretsManagerService.getPeopleAccess.mockResolvedValue({
        access: [
          { type: "group", id: "g", write: true },
          { type: "member", id: "u", write: false },
        ],
        version: "v1",
      });
    const removed = (call = 0) => secretsManagerService.setPeopleAccess.mock.calls[call][5];

    it("names those who were removed here, with the names which were shown", async () => {
      withBoth();
      const dialog = await open({ project: old() });
      dialog.people().remove("g");
      dialog.people().remove("u");

      await dialog.submit();

      expect(saved()[0][1]).toEqual([]);
      expect(removed()).toEqual([
        { type: "group", id: "g", expectedName: "Devs" },
        { type: "member", id: "u", expectedName: "ann@example.com" },
      ]);
    });

    it("keeps the name of a removed one which was shown, also when it is read again", async () => {
      withBoth();
      const dialog = await open({ project: old() });
      dialog.people().remove("g");
      smNamesService.people.mockResolvedValue(names("Ann", "Everybody"));

      await dialog.submit();

      expect(removed()).toEqual([{ type: "group", id: "g", expectedName: "Devs" }]);
    });

    it.each(["nothing removed", "added and removed again", "removed and added again", "unknown"])(
      "names nobody: %s",
      async (how) => {
        withBoth();
        if (how === "unknown") {
          smNamesService.people.mockResolvedValue({ ...names(), expected: new Map() });
        }
        if (how === "added and removed again") {
          secretsManagerService.getPeopleAccess.mockResolvedValue({ access: [], version: "v1" });
        }
        const dialog = await open({ project: old() });
        if (how === "nothing removed") {
          dialog.people().setWrite("u", true);
        } else if (how === "added and removed again") {
          dialog.people().add([{ id: "g" }], true);
          dialog.people().remove("g");
        } else {
          dialog.people().remove("g");
          if (how === "removed and added again") {
            dialog.people().add([{ id: "g" }], true);
          }
        }

        await dialog.submit();

        expect(removed()).toEqual([]);
      },
    );

    it("compares with what was sent, when the dialog stayed open after a save", async () => {
      withBoth();
      const dialog = await open({ project: old() });
      secretsManagerService.renameProject.mockRejectedValue(new Error("no"));
      dialog.form.controls.name.setValue("web");
      dialog.people().setWrite("u", true);
      dialog.people().remove("g");

      await dialog.submit();

      expect(dialog.notice()).toBe("smAccessSavedNotRenamed");
      secretsManagerService.getPeopleAccess.mockResolvedValue({
        access: [{ type: "member", id: "u", write: true }],
        version: "v2",
      });
      dialog.people().setWrite("u", false);
      dialog.people().add([{ id: "g" }], true);

      await dialog.submit();

      // Changed and added compared with the first save, and nobody removed twice
      expect(saved()[1][1]).toEqual([
        { type: "member", id: "u", write: false, expectedName: "ann@example.com" },
        { type: "group", id: "g", write: true, expectedName: "Devs" },
      ]);
      expect(removed(1)).toEqual([]);
    });

    it("sends nothing when nothing was changed", async () => {
      const dialog = await open({ project: old() });

      await dialog.submit();

      expect(saved()).toEqual([]);
    });

    it("gives access to a new project with the version of its empty list", async () => {
      const dialog = await add({});
      dialog.form.controls.name.setValue("web");

      await dialog.submit();

      expect(saved()).toEqual([["new", both, "v1"]]);
    });

    it("does not overwrite access which somebody else gave to the new project", async () => {
      secretsManagerService.getPeopleAccess.mockResolvedValue({
        access: [{ type: "member", id: "bob", write: true }],
        version: "v5",
      });
      const dialog = await add({});
      dialog.form.controls.name.setValue("web");

      await dialog.submit();

      expect(saved()).toEqual([]);
      expect(toastService.showToast).toHaveBeenCalledWith({
        variant: "error",
        message: "smPeopleAccessNotGiven",
      });
    });

    it("keeps the new project and says so when the access is refused", async () => {
      secretsManagerService.setPeopleAccess.mockRejectedValue(new ErrorResponse(null, 404));
      const dialog = await add({});
      dialog.form.controls.name.setValue("web");

      await dialog.submit();

      expect(toastService.showToast).toHaveBeenCalledWith({
        variant: "error",
        message: "smPeopleAccessNotGiven",
      });
      // Stays, and says what is missing
      expect(dialogRef.close).not.toHaveBeenCalled();
      expect(dialog.notice()).toBe("smPeopleNotSaved");
      expect(dialog.current().id).toBe("new");
      expect(dialog.tab()).toBe(1);
      expect(dialog.people().rows()).toHaveLength(2);

      secretsManagerService.setPeopleAccess.mockResolvedValue("v2");
      await dialog.submit();

      expect(secretsManagerService.createProject).toHaveBeenCalledTimes(1);
      expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
      expect(saved().at(-1)).toEqual(["new", both, "v1"]);
      expect(dialogRef.close).toHaveBeenCalledWith(true);
    });

    it.each([undefined, "existing"])(
      "reads the names again at the save, and saves nothing when one changed (%s)",
      async (existing) => {
        const dialog = await add(existing ? { project: old() } : {});
        dialog.form.controls.name.setValue("web");
        smNamesService.people.mockResolvedValue(names("Ann", "Everybody"));

        await dialog.submit();

        expect(saved()).toEqual([]);
        expect(secretsManagerService.createProject).not.toHaveBeenCalled();
        expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
        expect(dialog.people().notice()).toBe("smPeopleNamesChanged");
        expect(dialog.people().rows()[0].name).toBe("Everybody");
        expect(dialog.tab()).toBe(1);
        expect(dialogRef.close).not.toHaveBeenCalled();
      },
    );

    it("shows the list of the server after a 409 and saves nothing, not even the name", async () => {
      const dialog = await add({ project: old() });
      dialog.form.controls.name.setValue("web");
      conflictOnce();
      secretsManagerService.getPeopleAccess
        .mockResolvedValueOnce({ access: [], version: "v1" })
        .mockResolvedValue({
          access: [{ type: "member", id: "u", write: true }],
          version: "v9",
        });

      await dialog.submit();

      expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
      expect(dialog.people().notice()).toBe("smPeopleAccessChanged");
      expect(dialog.people().access()).toEqual([{ type: "member", id: "u", write: true }]);
      expect(dialogRef.close).not.toHaveBeenCalled();
    });

    it("saves nothing after the dialog was closed while the names were read", async () => {
      const dialog = await add({ project: old() });
      smNamesService.people.mockImplementation(async () => {
        destroy();
        return names();
      });

      await dialog.submit();

      expect(saved()).toEqual([]);
    });

    it("never asks the official paths when the Secrets Manager refuses", async () => {
      secretsManagerService.getPeopleAccess.mockRejectedValue(new ErrorResponse(null, 404));

      const dialog = await open({ project: old() });
      dialog.form.controls.name.setValue("web");
      await dialog.submit();

      expect(smNamesService.people).not.toHaveBeenCalled();
      expect(dialog.people().failed()).toBe(true);
      expect(saved()).toEqual([]);
      expect(secretsManagerService.renameProject).toHaveBeenCalled();
    });

    it("saves nothing when the project was renamed meanwhile, and shows the new name", async () => {
      const dialog = await add({ project: old() });
      projects = [projects[0], project("p", "Production")];

      await dialog.submit();

      expect(saved()).toEqual([]);
      expect(dialog.current().name).toBe("Production");
      expect(dialog.form.controls.name.value).toBe("Production");
      expect(dialog.notice()).toBe("smProjectRenamed");

      await dialog.submit();

      expect(saved()).toHaveLength(1);
    });

    it("shows the new name when it was renamed before the dialog was loaded", async () => {
      const shown = old();
      projects = [projects[0], project("p", "Production")];

      const dialog = await open({ project: shown });

      expect(dialog.current().name).toBe("Production");
      expect(dialog.form.controls.name.value).toBe("Production");
    });

    it("says what was saved when only the rename fails", async () => {
      secretsManagerService.renameProject.mockRejectedValue(new Error("offline"));
      const dialog = await add({ project: old() });
      dialog.form.controls.name.setValue("web");

      await dialog.submit();

      expect(saved()).toHaveLength(1);
      expect(dialog.notice()).toBe("smAccessSavedNotRenamed");
      expect(validationService.showError).toHaveBeenCalled();
      expect(dialogRef.close).not.toHaveBeenCalled();
    });

    it("takes out who is gone, saves nothing, and then saves without them", async () => {
      const dialog = await add({ project: old() });
      smNamesService.people.mockResolvedValue({ ...names(), members: new Map() });

      await dialog.submit();

      expect(saved()).toEqual([]);
      expect(dialog.people().notice()).toBe("smPeopleRemoved");

      await dialog.submit();

      expect(saved()).toEqual([["p", [both[0]], "v1"]]);
    });

    it("does not look current when it can't be loaded again after a 409", async () => {
      const dialog = await add({ project: old() });
      dialog.form.controls.name.setValue("web");
      conflictOnce();
      secretsManagerService.getPeopleAccess
        .mockResolvedValueOnce({ access: [], version: "v1" })
        .mockRejectedValue(new Error("offline"));

      await dialog.submit();

      expect(dialog.people().failed()).toBe(true);
      expect(dialog.people().access()).toEqual([]);
      expect(dialog.people().notice()).toBe("smPeopleConflictNotLoaded");
      expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
    });

    it("asks for nothing after a 409 when the dialog is gone", async () => {
      const dialog = await add({ project: old() });
      secretsManagerService.setPeopleAccess.mockImplementation(async () => {
        destroy();
        secretsManagerService.getPeopleAccess.mockClear();
        smNamesService.people.mockClear();
        throw conflict();
      });

      await dialog.submit();

      expect(secretsManagerService.getPeopleAccess).not.toHaveBeenCalled();
      expect(smNamesService.people).not.toHaveBeenCalled();
    });

    it("tells the service not to send once the dialog is gone", async () => {
      const dialog = await add({ project: old() });
      await dialog.submit();
      const stillWanted = secretsManagerService.setPeopleAccess.mock.calls[0][4]!;
      expect(stillWanted()).toBe(true);

      destroy();

      expect(stillWanted()).toBe(false);
    });

    it("is not there for a member, and asks for nothing of it", async () => {
      admin = false;

      const dialog = await open({ project: old() });

      expect(dialog.people()).toBeNull();
      expect(secretsManagerService.getPeopleAccess).not.toHaveBeenCalled();
      expect(smNamesService.people).not.toHaveBeenCalled();
      expect(secretsManagerService.getMachineAccounts).not.toHaveBeenCalled();
      expect(secretsManagerService.getProjectAccess).not.toHaveBeenCalled();
      expect(dialogRef.close).toHaveBeenCalled();

      dialog.form.controls.name.setValue("web");
      await dialog.submit();

      expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
    });
  });

  describe("only what was shown", () => {
    it("gives nothing when saved from the other tab before the names were ever visible", async () => {
      const { dialog, load } = await openSlowly("Apps/web");
      dialog.selectTab(1);
      load();
      await new Promise((resolve) => setTimeout(resolve));

      await dialog.submit();

      expect(secretsManagerService.createProject).not.toHaveBeenCalled();
      expect(dialog.tab()).toBe(0);

      dialog.selectTab(1);
      await dialog.submit();

      expect(written()).toHaveLength(2);
    });

    it("gives nothing to a machine account which was renamed", async () => {
      const dialog = await open();
      dialog.form.controls.name.setValue("Apps/web");
      secretsManagerService.getMachineAccounts.mockResolvedValue(
        Object.keys(access).map((id) => ({ ...account(id), originalName: `new ${id}` })),
      );

      await dialog.submit();

      expect(secretsManagerService.createProject).not.toHaveBeenCalled();
      expect(dialog.listChanged()).toBe(true);
    });

    it("gives nothing when the parent is renamed while it saves", async () => {
      const dialog = await open();
      dialog.form.controls.name.setValue("Apps/web");
      secretsManagerService.createProject.mockImplementation(async (_, name) => {
        projects = [project("apps", "Other"), project("p", "old")];
        return created(name);
      });

      await dialog.submit();

      expect(written()).toEqual([]);
      expect(toastService.showToast).toHaveBeenCalledWith({
        variant: "error",
        message: ["smAccessNotGiven", "reader", "writer"],
      });
    });

    it("checks the parent also when only the name field changed", async () => {
      // The question about the machine accounts of the renamed parent
      dialogService.open.mockReturnValue({ closed: of(false) } as any);
      projects = [project("apps", "Apps"), project("w", "Apps/web")];
      const dialog = await open({ project: projects[1] });
      dialog.form.controls.name.setValue("shop");
      projects = [project("apps", "Moved"), projects[1]];

      await dialog.submit();

      expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
      expect(dialog.parentChanged()).toBe(true);

      await dialog.submit();

      expect(secretsManagerService.renameProject.mock.calls.map(([, name]) => name)).toEqual([
        "Moved/shop",
      ]);
    });

    it("drops a picked parent which is inside the project by now", async () => {
      projects = [project("apps", "Apps"), project("o", "Other")];
      const dialog = await open({ project: projects[0] });
      dialog.form.controls.parent.setValue("o");
      projects = [projects[0], project("o", "Apps/child")];

      await dialog.submit();

      expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
      expect(dialog.form.controls.parent.value).toBeNull();
    });

    it.each(["Apps/new", "Apps/web/new"])(
      "never puts a project inside itself: %s",
      async (name) => {
        projects = [project("apps", "Apps"), project("w", "Apps/web")];
        const dialog = await open({ project: projects[0] });
        dialog.form.controls.name.setValue(name);

        await dialog.submit();

        expect(secretsManagerService.renameProject).not.toHaveBeenCalled();
        expect(dialog.notice()).toBe("smNestedInItself");
      },
    );

    it("saves no name of only slashes below a parent", async () => {
      const dialog = await open();
      dialog.form.controls.name.setValue("/");
      dialog.form.controls.parent.setValue("apps");

      await dialog.submit();

      expect(secretsManagerService.createProject).not.toHaveBeenCalled();
      expect(dialog.notice()).toBe("smNameOnlySlashes");
    });

    it("names the machine accounts on the first tab of the real template", async () => {
      renderReal = true;
      const dialog = await open();
      dialog.form.controls.name.setValue("Apps/web");
      fixtureOfDialog.detectChanges();

      const [info] = fixtureOfDialog.nativeElement.querySelectorAll("bit-tab");

      expect(info.textContent).toContain("reader");
      expect(info.textContent).toContain("writer");
    });
  });
});
