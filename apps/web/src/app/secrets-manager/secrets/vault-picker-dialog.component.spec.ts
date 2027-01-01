import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { DIALOG_DATA, DialogRef, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { VaultPickerDialogComponent } from "./vault-picker-dialog.component";

const entry = (organizationId?: string) =>
  Object.assign(new CipherView(), {
    id: "c1",
    name: "Shop",
    organizationId,
    type: CipherType.Login,
    revisionDate: new Date("2026-05-01"),
    login: Object.assign(new LoginView(), { password: "secret" }),
  });

describe("vault picker", () => {
  const dialogRef = mock<DialogRef>();

  /** Without the template, only what it would call. */
  async function choose(cipher: CipherView) {
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: { organizationId: "o1", multiple: false } },
        { provide: DialogRef, useValue: dialogRef },
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: CipherService, useValue: { cipherViews$: () => of([cipher]) } },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: OrganizationService, useValue: { organizations$: () => of([]) } },
        { provide: PasswordRepromptService, useValue: mock<PasswordRepromptService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
    TestBed.overrideComponent(VaultPickerDialogComponent, { set: { template: "", imports: [] } });
    const dialog = TestBed.createComponent(VaultPickerDialogComponent).componentInstance as any;
    await new Promise((resolve) => setTimeout(resolve));
    dialog.chosen.set(cipher);
    await dialog.pick(dialog.fields()[0]);
    return dialog;
  }

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ["o1", "smPickerSharedHint", true],
    [undefined, "smPickerLaterHint", true],
    ["other", "smPickerCopyHint", false],
  ])("connects a value only within one organization: %s", async (organizationId, hint, linked) => {
    const dialog = await choose(entry(organizationId));

    expect(dialog.hint()).toBe(hint);
    const [[[picked]]] = dialogRef.close.mock.calls as any;
    expect(picked.value).toBe("secret");
    expect(picked.link != null).toBe(linked);
  });

  it("writes out what can't be seen in the names of entries and fields", async () => {
    const cipher = entry("o1");
    cipher.name = "Deploy\u200b key";
    cipher.login.username = "ann\u200f";
    cipher.login.password = undefined;
    cipher.fields = [
      Object.assign(new FieldView(), { name: "to\u2800ken", value: "v", type: FieldType.Text }),
    ];

    const dialog = await choose(cipher);

    expect(dialog.chosenName()).toBe("Deploy⟨U+200B⟩ key");
    expect(dialog.shown()[0].name).toBe("Deploy⟨U+200B⟩ key");
    expect(dialog.shown()[0].shownDetail).toBe("ann⟨U+200F⟩");
    const picked = dialog.fields()[1];
    expect(picked.label).toBe("to⟨U+2800⟩ken");
    // What is saved stays as it is
    expect(picked.fieldName).toBe("to\u2800ken");
  });
});
