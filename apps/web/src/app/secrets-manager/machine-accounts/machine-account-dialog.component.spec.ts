import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SmMachineAccount, SmProject } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { MachineAccountDialogComponent } from "./machine-account-dialog.component";

const account = { id: "m1", organizationId: "o1", originalName: "ci" } as SmMachineAccount;

describe("machine account dialog", () => {
  const secretsManagerService = mock<SecretsManagerService>();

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
});
