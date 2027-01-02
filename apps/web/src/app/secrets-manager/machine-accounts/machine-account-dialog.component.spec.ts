import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SmMachineAccount, SmProject } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { MachineAccountDialogComponent } from "./machine-account-dialog.component";

const account = { id: "m1", organizationId: "o1", originalName: "ci" } as SmMachineAccount;

describe("machine account dialog", () => {
  const secretsManagerService = mock<SecretsManagerService>();

  beforeEach(() => mockReset(secretsManagerService));
  let destroy: () => void;

  const project = (id: string, originalName = id) =>
    ({ id, name: originalName, originalName }) as SmProject;

  /** Picks "Apps" in a dialog which knows it and "Apps/a", with "other" there already. */
  async function pickApps() {
    secretsManagerService.getProjects.mockResolvedValue([
      project("Apps"),
      project("Apps/a"),
      project("other"),
    ]);
    secretsManagerService.getProjectAccess.mockResolvedValue({
      access: [{ projectId: "other", write: false }],
      mayChangeVault: false,
      version: "1",
    });
    secretsManagerService.setProjectAccess.mockResolvedValue("2");
    const dialog = await open();
    dialog.addProjects([{ id: "Apps" }]);
    return dialog;
  }

  async function open() {
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: { organizationId: "o1", account } },
        { provide: DialogRef, useValue: mock<DialogRef>() },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
    TestBed.overrideComponent(MachineAccountDialogComponent, {
      set: { template: "", imports: [] },
    });
    const fixture = TestBed.createComponent(MachineAccountDialogComponent);
    await fixture.whenStable();
    destroy = () => fixture.destroy();
    return fixture.componentInstance as any;
  }

  it("changes no access when the name can't be changed", async () => {
    secretsManagerService.getProjects.mockResolvedValue([]);
    secretsManagerService.getProjectAccess.mockResolvedValue({
      access: [],
      mayChangeVault: false,
      version: "1",
    });
    secretsManagerService.renameMachineAccount.mockRejectedValue(new Error("offline"));
    const dialog = await open();
    dialog.form.setValue({ name: "deploy", newWrite: false, mayChangeVault: true });

    await expect(dialog.submit()).rejects.toThrow("offline");

    expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
  });

  it("adds the projects inside with the same permission, but changes no existing one", async () => {
    secretsManagerService.getProjects.mockResolvedValue(
      ["Apps", "Apps/a", "Apps/a/b", "Apps2", "other"].map(
        (name) => ({ id: name, name, originalName: name }) as SmProject,
      ),
    );
    secretsManagerService.getProjectAccess.mockResolvedValue({
      access: [{ projectId: "Apps/a", write: false }],
      mayChangeVault: false,
      version: "1",
    });
    const dialog = await open();
    dialog.form.controls.newWrite.setValue(true);

    dialog.addProjects([{ id: "Apps" }]);

    expect(dialog.access()).toEqual([
      { projectId: "Apps/a", write: false },
      { projectId: "Apps", write: true },
      { projectId: "Apps/a/b", write: true },
    ]);
  });

  const row = (projectId: string) => ({ projectId, write: false });

  it("saves the rows when the names are still the same", async () => {
    const dialog = await pickApps();

    await dialog.submit();

    expect(secretsManagerService.setProjectAccess).toHaveBeenCalledWith(
      account,
      [row("other"), row("Apps"), row("Apps/a")],
      false,
      "1",
      expect.any(Function),
    );
  });

  it.each([
    ["the project inside", project("Apps"), project("Apps/a", "Finance/a")],
    ["the picked project", project("Apps", "Old"), project("Apps/a")],
  ])("saves nothing at first when %s was renamed", async (_, picked, inside) => {
    const dialog = await pickApps();
    secretsManagerService.getProjects.mockResolvedValue([picked, inside, project("other")]);

    await dialog.submit();

    expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
    expect(dialog.changedProjects()).toEqual(["Apps/a"]);
    expect(dialog.access()).toEqual([row("other"), row("Apps")]);

    await dialog.submit();

    expect(secretsManagerService.setProjectAccess).toHaveBeenCalledWith(
      account,
      [row("other"), row("Apps")],
      false,
      "1",
      expect.any(Function),
    );
  });

  it("does not check a row which was picked by hand", async () => {
    const dialog = await pickApps();
    dialog.removeProject("Apps/a");
    dialog.addProjects([{ id: "Apps/a" }]);
    secretsManagerService.getProjects.mockResolvedValue([project("Apps/a", "Finance/a")]);

    await dialog.submit();

    expect(secretsManagerService.setProjectAccess).toHaveBeenCalled();
  });

  it("saves nothing when it was closed while the names were read", async () => {
    const dialog = await pickApps();
    let answer: (projects: SmProject[]) => void;
    secretsManagerService.getProjects.mockReturnValue(new Promise((done) => (answer = done)));
    const saving = dialog.submit();

    destroy();
    answer!([project("Apps"), project("Apps/a")]);
    await saving;

    expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
  });

  it("tells a write which waits not to send once it was closed, and shows nothing", async () => {
    const dialog = await pickApps();
    let wanted: () => boolean;
    let refuse: () => void;
    secretsManagerService.setProjectAccess.mockImplementation(
      (_, __, ___, ____, stillWanted) =>
        new Promise((_, reject) => {
          wanted = stillWanted!;
          refuse = () => reject(new Error("not wanted"));
        }),
    );
    const saving = dialog.submit();
    await new Promise((resolve) => setTimeout(resolve));
    expect(wanted!()).toBe(true);

    destroy();
    expect(wanted!()).toBe(false);
    refuse!();

    await expect(saving).resolves.toBeUndefined();
  });

  it("does not set the access after it was closed during the rename", async () => {
    const dialog = await pickApps();
    secretsManagerService.renameMachineAccount.mockImplementation(async () => destroy());
    dialog.form.controls.name.setValue("deploy");

    await dialog.submit();

    expect(secretsManagerService.renameMachineAccount).toHaveBeenCalled();
    expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
  });

  it("says that only the name was saved when the access fails", async () => {
    const dialog = await pickApps();
    secretsManagerService.setProjectAccess.mockRejectedValue(new Error("offline"));
    dialog.form.controls.name.setValue("deploy");

    await dialog.submit();

    expect(dialog.notice()).toBe("smNameSavedAccessNot");
    expect(TestBed.inject(DialogRef).close).not.toHaveBeenCalled();
    expect(TestBed.inject(ValidationService).showError).toHaveBeenCalled();
  });

  it.each([
    ["ci", "smMachineAccessChanged"],
    ["deploy", "smNameSavedAccessChanged"],
  ])("shows the access of now after a conflict, and saves nothing (%s)", async (name, notice) => {
    const dialog = await pickApps();
    secretsManagerService.setProjectAccess.mockRejectedValue(new ErrorResponse(null, 409));
    secretsManagerService.getProjectAccess.mockResolvedValue({
      access: [{ projectId: "Apps/a", write: true }],
      mayChangeVault: true,
      version: "7",
    });
    dialog.form.controls.name.setValue(name);

    await dialog.submit();

    expect(secretsManagerService.setProjectAccess).toHaveBeenCalledTimes(1);
    expect(dialog.access()).toEqual([{ projectId: "Apps/a", write: true }]);
    expect(dialog.form.getRawValue().mayChangeVault).toBe(true);
    expect(dialog.notice()).toBe(notice);
    expect(TestBed.inject(DialogRef).close).not.toHaveBeenCalled();

    // Nothing is sent again by itself, and nothing of before
    await dialog.submit();
    expect(secretsManagerService.setProjectAccess).toHaveBeenCalledTimes(1);
  });
});
