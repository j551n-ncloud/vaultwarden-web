import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SmMachineAccount } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { MachineAccountDialogComponent } from "./machine-account-dialog.component";

const account = { id: "m1", organizationId: "o1", originalName: "ci" } as SmMachineAccount;

describe("machine account dialog", () => {
  const secretsManagerService = mock<SecretsManagerService>();

  it("changes no access when the name can't be changed", async () => {
    secretsManagerService.getProjects.mockResolvedValue([]);
    secretsManagerService.getProjectAccess.mockResolvedValue({
      access: [],
      mayChangeVault: false,
      version: "1",
    });
    secretsManagerService.renameMachineAccount.mockRejectedValue(new Error("offline"));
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
    const dialog = fixture.componentInstance as any;
    dialog.form.setValue({ name: "deploy", newWrite: false, mayChangeVault: true });

    await expect(dialog.submit()).rejects.toThrow("offline");

    expect(secretsManagerService.setProjectAccess).not.toHaveBeenCalled();
  });
});
