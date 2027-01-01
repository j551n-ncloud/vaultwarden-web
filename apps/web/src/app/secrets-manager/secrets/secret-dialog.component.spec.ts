import { TestBed } from "@angular/core/testing";
import { Validators } from "@angular/forms";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SecretCopyService } from "../shared/secret-copy.service";
import { SmProject, SmSecret, SmSecretLink } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";

import { SecretDialogComponent } from "./secret-dialog.component";

// A throwaway certificate made for this test
const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBiDCCAS+gAwIBAgIUIqaWWnyvQaIcfMGVb3b7dR7p0UgwCgYIKoZIzj0EAwIw
GTEXMBUGA1UEAwwOZWMuZXhhbXBsZS5jb20wIBcNMjYwMTAxMDAwMDAwWhgPMjA1
MDAxMDEwMDAwMDBaMBkxFzAVBgNVBAMMDmVjLmV4YW1wbGUuY29tMFkwEwYHKoZI
zj0CAQYIKoZIzj0DAQcDQgAEm6qtG5cVTgFqiSZYgXDSaqf3CZOM3MosUeKtI2AB
8tl03qkQaMMhck883CdHUuZx8ttcBfU+7GaKQ93yLLhU/aNTMFEwHQYDVR0OBBYE
FMz1KGSoBpcLtDvkqtwNR5xoSjOfMB8GA1UdIwQYMBaAFMz1KGSoBpcLtDvkqtwN
R5xoSjOfMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgFOdZH1XH
fStgTIHDHuEJAZ7QB0ARZb1wrjJp928m138CICl/l1mycQ+3eIn3HxWEveOPXk83
rff2IeVcHT1JYOWa
-----END CERTIFICATE-----`;

const cipher = Object.assign(new CipherView(), {
  id: "c1",
  name: "Pi-hole",
  type: CipherType.Login,
  revisionDate: new Date("2026-05-01"),
  login: Object.assign(new LoginView(), { password: "from\nvault" }),
});

const link = {
  cipherId: "c1",
  field: "password",
  fieldName: null as string | null,
  state: "vaultChanged",
} as SmSecretLink;

const newLink = {
  cipherId: "c1",
  field: "password" as const,
  fieldName: null as string | null,
  cipherRevisionDate: cipher.revisionDate,
};

describe("secret dialog", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const passwordRepromptService = mock<PasswordRepromptService>();

  let admin: boolean;
  beforeEach(() => (admin = true));

  /** Without the template, only what it would call. */
  async function open(
    secret?: Partial<SmSecret>,
    projects: SmProject[] = [],
    projectId?: string,
    /** The secret never arrives. */
    stuck = false,
  ) {
    secretsManagerService.getProjects.mockResolvedValue([...projects]);
    secretsManagerService.getSecret.mockResolvedValue({
      id: "s1",
      organizationId: "o1",
      originalName: "NAME",
      value: "line\r\nline",
      note: "",
      project: null,
      link: null,
      ...secret,
    } as SmSecret);
    if (stuck) {
      secretsManagerService.getSecret.mockReturnValue(new Promise(() => {}));
    }
    TestBed.configureTestingModule({
      providers: [
        {
          provide: DIALOG_DATA,
          useValue: { organizationId: "o1", secretId: secret && "s1", projectId },
        },
        { provide: DialogRef, useValue: mock<DialogRef>() },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SmRightsService, useValue: { rights: async () => new SmRights(admin) } },
        { provide: PasswordRepromptService, useValue: passwordRepromptService },
        {
          provide: AccountService,
          useValue: { activeAccount$: new BehaviorSubject({ id: "user" }) },
        },
        { provide: CipherService, useValue: { cipherViews$: () => of([cipher]) } },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: SecretCopyService, useValue: mock<SecretCopyService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
    TestBed.overrideComponent(SecretDialogComponent, { set: { template: "", imports: [] } });
    const fixture = TestBed.createComponent(SecretDialogComponent);
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    return fixture.componentInstance as any;
  }

  const sent = () => secretsManagerService.updateSecret.mock.calls[0]?.[1];
  const pick = (dialog: any, value = "from\nvault", to: typeof newLink | null = newLink) =>
    dialog.fill({ cipher, value, link: to });
  const type = (dialog: any, value: string) => dialog.form.controls.value.setValue(value);

  beforeEach(() => {
    jest.clearAllMocks();
    passwordRepromptService.passwordRepromptCheck.mockResolvedValue(true);
  });

  it("sends nothing when nothing was changed", async () => {
    const dialog = await open({ link });
    type(dialog, "line\nline");

    await dialog.submit();

    expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
  });

  it("sends a picked value exactly, with the connection", async () => {
    const dialog = await open({});
    pick(dialog);

    await dialog.submit();

    expect(sent()).toEqual({ value: "from\nvault", link: newLink });
  });

  it("sends only the connection when the secret already has the value", async () => {
    const dialog = await open({ value: "from\nvault" });
    pick(dialog);

    await dialog.submit();

    expect(sent()).toEqual({ link: newLink });
  });

  it("drops a new connection when another value is typed afterwards", async () => {
    const dialog = await open({});
    pick(dialog);
    type(dialog, "typed");

    await dialog.submit();

    expect(sent()).toEqual({ value: "typed" });
  });

  it("doesn't send a saved connection again", async () => {
    const dialog = await open({ link });
    type(dialog, "typed");

    await dialog.submit();

    expect(sent()).toEqual({ value: "typed" });
  });

  it("disconnects when saved", async () => {
    const dialog = await open({ link });
    dialog.disconnect();

    expect(dialog.connection()).toBeNull();
    expect(dialog.form.dirty).toBe(true);
    await dialog.submit();

    expect(sent()).toEqual({ link: null });
  });

  it("has nothing to disconnect after picking and disconnecting a secret without connection", async () => {
    const dialog = await open({});
    pick(dialog);
    dialog.disconnect();

    await dialog.submit();

    expect(sent()).toEqual({ value: "from\nvault" });
  });

  it("only copies a value which can't be connected", async () => {
    const dialog = await open({ link });
    pick(dialog, "copied", null);

    await dialog.submit();

    expect(sent()).toEqual({ value: "copied" });
  });

  it("offers the newer value of the vault and takes it after the master password", async () => {
    const dialog = await open({ link });
    expect(dialog.vaultHasNewer()).toBe(true);

    passwordRepromptService.passwordRepromptCheck.mockResolvedValueOnce(false);
    await dialog.useVaultValue();
    expect(dialog.form.dirty).toBe(false);

    await dialog.useVaultValue();
    expect(dialog.vaultHasNewer()).toBe(false);
    await dialog.submit();

    expect(sent()).toEqual({ value: "from\nvault", link: newLink });
  });

  it("says when the entry can't be opened", async () => {
    const dialog = await open({ link: { ...link, cipherId: "other" } });

    expect(dialog.connection()).toBe("smEntryUnavailable");
    expect(dialog.vaultHasNewer()).toBe(false);
  });

  it("shows the expiry date of the certificate in the field", async () => {
    const dialog = await open({ value: "hunter2" });
    expect(dialog.expiry()).toBeNull();

    type(dialog, CERTIFICATE);

    expect(dialog.expiry()).toEqual({ date: new Date("2050-01-01T00:00:00Z"), state: "later" });
  });

  it("creates a secret with the connection", async () => {
    const dialog = await open();
    dialog.form.controls.name.setValue("NAME");
    pick(dialog);

    await dialog.submit();

    expect(secretsManagerService.createSecret).toHaveBeenCalledWith("o1", {
      name: "NAME",
      value: "from\nvault",
      note: "",
      projectId: null,
      link: newLink,
    });
  });

  describe("for a member", () => {
    const apps = { id: "p1", name: "Apps", originalName: "Apps", write: true } as SmProject;
    const logs = { id: "p2", name: "Logs", originalName: "Logs", write: false } as SmProject;

    async function openAsMember(
      secret?: Partial<SmSecret>,
      projects = [apps, logs],
      projectId?: string,
    ) {
      admin = false;
      jest.clearAllMocks();
      return await open(secret, projects, projectId);
    }

    it.each([{ write: false }, { write: true, connected: true }])(
      "is read only and saves nothing with %j",
      async (changes) => {
        // With a project, so that the form is valid and only being read only stops the save
        const dialog = await openAsMember({
          originalName: "NAME",
          project: { id: "p1", name: "Apps" },
          ...changes,
        });
        dialog.form.controls.value.setValue("other");

        await dialog.submit();

        expect(dialog.readOnly()).toBe(true);
        expect(dialog.form.valid).toBe(true);
        expect(dialog.form.controls.name.hasValidator(Validators.required)).toBe(false);
        expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
      },
    );

    it("is read only while the secret is loading", async () => {
      admin = false;
      const dialog = await open({}, [], undefined, true);

      expect(dialog.readOnly()).toBe(true);
    });

    it("offers only projects with write, and none of the vault", async () => {
      const dialog = await openAsMember(undefined, [apps, logs], "p2");

      expect(dialog.projects()).toEqual([apps]);
      expect(dialog.form.controls.projectId.value).toBeNull();
      await dialog.chooseFromVault();
      expect(TestBed.inject(DialogService).open).not.toHaveBeenCalled();
    });

    it("creates nothing without a project", async () => {
      const dialog = await openAsMember();
      dialog.form.controls.name.setValue("NAME");
      dialog.form.controls.value.setValue("value");

      await dialog.submit();

      expect(secretsManagerService.createSecret).not.toHaveBeenCalled();
    });

    it("creates a secret without a link", async () => {
      const dialog = await openAsMember(undefined, [apps], "p1");
      dialog.form.controls.name.setValue("NAME");
      dialog.form.controls.value.setValue("value");

      await dialog.submit();

      const [[, input]] = secretsManagerService.createSecret.mock.calls;
      expect(input).not.toHaveProperty("link");
      expect(input.projectId).toBe("p1");
    });

    it("sends only what changed, never a link, and survives a refusal", async () => {
      const dialog = await openAsMember({
        originalName: "NAME",
        write: true,
        project: { id: "p1", name: "Apps" },
      });
      const refused = new ErrorResponse(null, 404);
      secretsManagerService.updateSecret.mockRejectedValue(refused);
      dialog.disconnect();
      dialog.form.controls.value.setValue("other");

      await expect(dialog.submit()).rejects.toBe(refused);

      expect(secretsManagerService.updateSecret.mock.calls[0][1]).toEqual({ value: "other" });
      expect(TestBed.inject(DialogRef).close).not.toHaveBeenCalled();
    });
  });
});
