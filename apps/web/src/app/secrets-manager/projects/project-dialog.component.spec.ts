import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";
import { of } from "rxjs";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SmMachineAccount, SmProject, SmProjectAccess } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { ProjectDialogComponent, ProjectDialogData } from "./project-dialog.component";

const project = (id: string, originalName: string) =>
  ({ id, name: originalName, originalName }) as SmProject;
const account = (id: string) => ({ id, name: id, originalName: id }) as SmMachineAccount;

describe("project dialog", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const dialogService = mock<DialogService>();
  const toastService = mock<ToastService>();
  let access: Record<string, SmProjectAccess[]>;

  beforeEach(() => {
    mockReset(secretsManagerService);
    mockReset(dialogService);
    mockReset(toastService);
    access = {
      reader: [{ projectId: "apps", write: false }],
      writer: [{ projectId: "apps", write: true }],
      other: [],
    };
    secretsManagerService.getProjects.mockResolvedValue([
      project("apps", "Apps"),
      project("p", "old"),
    ]);
    secretsManagerService.getMachineAccounts.mockResolvedValue(Object.keys(access).map(account));
    secretsManagerService.getProjectAccess.mockImplementation(async ({ id }) => ({
      access: access[id],
      mayChangeVault: id === "writer",
      version: "1",
    }));
    secretsManagerService.createProject.mockResolvedValue("new");
  });

  async function open(data: Partial<ProjectDialogData> = {}) {
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: { organizationId: "o1", ...data } },
        { provide: DialogRef, useValue: mock<DialogRef>() },
        { provide: DialogService, useValue: dialogService },
        {
          provide: I18nService,
          useValue: { t: (key: string, p1?: string) => (p1 ? `${key} ${p1}` : key) },
        },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: ToastService, useValue: toastService },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
    TestBed.overrideComponent(ProjectDialogComponent, { set: { template: "", imports: [] } });
    const fixture = TestBed.createComponent(ProjectDialogComponent);
    await fixture.whenStable();
    return fixture.componentInstance as any;
  }

  const written = () =>
    secretsManagerService.setProjectAccess.mock.calls.map(([{ id }, ...rest]) => [id, ...rest]);
  const conflict = () => new ErrorResponse({ Message: "changed" }, 409);

  it("names the machine accounts of the parent while the name is typed", async () => {
    const dialog = await open();
    expect(dialog.inheritingNames()).toBe("");

    dialog.form.controls.name.setValue("Apps/web");
    expect(dialog.inheritingNames()).toBe("reader, writer");

    dialog.form.controls.name.setValue("Apps2");
    expect(dialog.inheritingNames()).toBe("");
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

  it("tries once more after a conflict, then names the account", async () => {
    secretsManagerService.setProjectAccess.mockImplementation(async ({ id }) => {
      const first = secretsManagerService.setProjectAccess.mock.calls.length === 1;
      if (first || id === "writer") {
        throw conflict();
      }
      return "2";
    });
    const dialog = await open();
    dialog.form.controls.name.setValue("Apps/web");

    await dialog.submit();

    expect(written().map(([id]) => id)).toEqual(["reader", "reader", "writer", "writer"]);
    expect(toastService.showToast).toHaveBeenCalledWith({
      variant: "error",
      message: "smAccessNotGiven writer",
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
    expect(dialog.inheritingNames()).toBe("");

    await dialog.submit();

    expect(secretsManagerService.renameProject).toHaveBeenCalled();
    expect(dialogService.open).toHaveBeenCalledTimes(1);
    expect((dialogService.open.mock.calls[0][1] as any).data.entries).toEqual([account("reader")]);
    expect(written().map(([id]) => id)).toEqual(answer ? ["reader"] : []);
  });

  it("does not ask when the parent stays", async () => {
    const dialog = await open({ project: project("p", "Apps/old") });
    dialog.form.controls.name.setValue("Apps/renamed");

    await dialog.submit();

    expect(dialogService.open).not.toHaveBeenCalled();
    expect(written()).toEqual([]);
  });
});
