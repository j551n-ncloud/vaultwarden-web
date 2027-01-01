import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SecretCopyService } from "../shared/secret-copy.service";
import { SmSecret } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmNamesService } from "../shared/sm-names.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";
import { controlsOf, renderTemplateOf } from "../shared/template-stubs";

import { SecretVersionsDialogComponent } from "./secret-versions-dialog.component";

describe("earlier values of a secret, for a member", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const smNamesService = mock<SmNamesService>();
  const validationService = mock<ValidationService>();

  beforeEach(() => {
    mockReset(secretsManagerService);
    mockReset(smNamesService);
    mockReset(validationService);
    secretsManagerService.getSecretVersions.mockResolvedValue([
      {
        id: "v1",
        value: "old",
        date: "2027-01-01",
        editorMachineAccountId: null,
        editorOrganizationUserId: "member",
        fromVault: false,
      },
    ]);
  });

  async function open(changes: Partial<SmSecret>) {
    secretsManagerService.getSecret.mockResolvedValue({
      id: "s1",
      value: "new",
      creationDate: "2027-01-01",
      link: null,
      ...changes,
    } as SmSecret);
    const dialogRef = mock<DialogRef>();
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: { id: "s1", organizationId: "o1", name: "NAME" } },
        { provide: DialogRef, useValue: dialogRef },
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: CipherService, useValue: mock<CipherService>() },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: PasswordRepromptService, useValue: mock<PasswordRepromptService>() },
        { provide: SecretCopyService, useValue: mock<SecretCopyService>() },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SmNamesService, useValue: smNamesService },
        { provide: SmRightsService, useValue: { rights: async () => new SmRights(false) } },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: validationService },
      ],
    });
    renderTemplateOf(SecretVersionsDialogComponent);
    const fixture = TestBed.createComponent(SecretVersionsDialogComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return {
      element: fixture.nativeElement as HTMLElement,
      component: fixture.componentInstance as any,
      dialogRef,
    };
  }

  it("asks for no names and shows no editors", async () => {
    const { element } = await open({ write: true });

    expect(smNamesService.members).not.toHaveBeenCalled();
    expect(smNamesService.machineAccounts).not.toHaveBeenCalled();
    expect(element.textContent).not.toContain("smSetBy");
    expect(controlsOf(element)).toContain("restoreThisVersion");
  });

  it.each([{ write: false }, { write: true, connected: true }])(
    "offers no restore for %j",
    async (changes) => {
      const { element, component } = await open(changes);

      expect(controlsOf(element)).toContain("copySecretValue");
      expect(controlsOf(element)).not.toContain("restoreThisVersion");

      await component.restore({ versionId: "v1" });
      expect(TestBed.inject(DialogService).openSimpleDialog).not.toHaveBeenCalled();
      expect(secretsManagerService.restoreSecretVersion).not.toHaveBeenCalled();
    },
  );

  it("closes with the error when it is refused", async () => {
    const refused = new ErrorResponse(null, 404);
    secretsManagerService.getSecretVersions.mockRejectedValue(refused);

    const { dialogRef } = await open({ write: true });

    expect(validationService.showError).toHaveBeenCalledWith(refused);
    expect(dialogRef.close).toHaveBeenCalled();
  });
});
