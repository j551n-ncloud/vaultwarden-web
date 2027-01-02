import { TestBed } from "@angular/core/testing";
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { OrganizationUserType } from "@bitwarden/common/admin-console/enums";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService } from "@bitwarden/components";

import * as messages from "../../../locales/en/messages.json";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";

import { SecretsManagerService } from "./secrets-manager.service";
import { closeSmDialogs } from "./sm-dialogs";
import { SmSwitchSettingComponent } from "./sm-switch-setting.component";
import { renderTemplateOf } from "./template-stubs";

const organization = (changes = {}) => ({
  id: "o1",
  type: OrganizationUserType.Owner,
  enabled: true,
  useSecretsManager: true,
  ...changes,
});

describe("the switch of the Secrets Manager in the settings of the organization", () => {
  const dialogService = mock<DialogService>();
  const validationService = mock<ValidationService>();
  let secretsManagerService: MockProxy<SecretsManagerService>;
  let prompt: MockProxy<SecretSyncPromptService>;
  let organizations: BehaviorSubject<unknown[]>;
  let component: SmSwitchSettingComponent;

  beforeEach(() => {
    closeSmDialogs();
    jest.resetAllMocks();
    organizations = new BehaviorSubject<unknown[]>([organization()]);
  });

  async function open() {
    secretsManagerService = mock<SecretsManagerService>();
    prompt = mock<SecretSyncPromptService>();
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: DialogService, useValue: dialogService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: ValidationService, useValue: validationService },
        { provide: OrganizationService, useValue: { organizations$: () => organizations } },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SecretSyncPromptService, useValue: prompt },
      ],
    });
    renderTemplateOf(SmSwitchSettingComponent);
    const fixture = TestBed.createComponent(SmSwitchSettingComponent);
    fixture.componentRef.setInput("organizationId", "o1");
    fixture.detectChanges();
    await fixture.whenStable();
    component = fixture.componentInstance;
    const element: HTMLElement = fixture.nativeElement;
    return () => {
      fixture.detectChanges();
      return Array.from(element.querySelectorAll("button")).map((button) =>
        button.textContent?.trim(),
      );
    };
  }

  it("offers an Owner to switch off while it is on, and to switch on while it is off", async () => {
    const buttons = await open();
    expect(buttons()).toEqual(["smSwitchOff"]);

    organizations.next([organization({ useSecretsManager: false })]);

    expect(buttons()).toEqual(["smSwitchOn"]);
  });

  it.each([
    ["an Admin", { type: OrganizationUserType.Admin }],
    ["a disabled organization", { enabled: false }],
  ])("shows nothing for %s", async (_name, changes) => {
    organizations.next([organization(changes)]);

    const buttons = await open();

    expect(buttons()).toEqual([]);
  });

  it("asks before switching off, and does nothing without a yes", async () => {
    dialogService.openSimpleDialogRef.mockReturnValue({ closed: of(false) } as never);
    await open();

    await (component as any).switchOff();

    expect(dialogService.openSimpleDialogRef.mock.calls[0][0]).toMatchObject({
      content: { key: "smSwitchOffText" },
    });
    expect(secretsManagerService.setEnabled).not.toHaveBeenCalled();
    expect(messages.smSwitchOffText.message).toContain(
      "When you switch it on again, the same access tokens work again.",
    );
  });

  it("switches off after a yes", async () => {
    dialogService.openSimpleDialogRef.mockReturnValue({ closed: of(true) } as never);
    await open();

    await (component as any).switchOff();

    expect(secretsManagerService.setEnabled).toHaveBeenCalledWith("o1", false);
    expect(prompt.start).not.toHaveBeenCalled();
  });

  it("switches on, and looks for missed changes of connected secrets", async () => {
    organizations.next([organization({ useSecretsManager: false })]);
    await open();

    await (component as any).switchOn();

    expect(secretsManagerService.setEnabled).toHaveBeenCalledWith("o1", true);
    expect(prompt.start).toHaveBeenCalled();
  });

  it("shows the error when the switch fails", async () => {
    dialogService.openSimpleDialogRef.mockReturnValue({ closed: of(true) } as never);
    await open();
    secretsManagerService.setEnabled.mockRejectedValue(new Error("no"));

    await (component as any).switchOff();
    await (component as any).switchOn();

    expect(validationService.showError).toHaveBeenCalledTimes(2);
    expect(prompt.start).not.toHaveBeenCalled();
  });
});
