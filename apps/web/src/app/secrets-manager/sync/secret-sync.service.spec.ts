import { TestBed } from "@angular/core/testing";
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { SshKeyView } from "@bitwarden/common/vault/models/view/ssh-key.view";
import { LogService } from "@bitwarden/logging";
import { import_ssh_key } from "@bitwarden/sdk-internal";

import { SmSecret, SmSecretLink } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { SecretSyncService, SyncQuestion } from "./secret-sync.service";

jest.mock("@bitwarden/common/platform/abstractions/sdk/sdk-load.service", () => ({
  SdkLoadService: { Ready: Promise.resolve() },
}));
jest.mock("@bitwarden/sdk-internal", () => ({
  ...jest.requireActual("@bitwarden/sdk-internal"),
  import_ssh_key: jest.fn(),
}));

const userId = "user" as UserId;
const organizationId = "organization";

function entryWith(password: string, changes: Partial<CipherView> = {}): CipherView {
  const entry = new CipherView();
  entry.id = "entry";
  entry.name = "Pi-hole";
  entry.edit = true;
  entry.revisionDate = new Date("2026-12-31T02:00:00.123Z");
  entry.login.password = password;
  return Object.assign(entry, changes);
}

function secretWith(value: string, link: Partial<SmSecretLink> = {}): SmSecret {
  return {
    id: "secret",
    organizationId,
    name: "PIHOLE_PASSWORD",
    originalName: "PIHOLE_PASSWORD",
    creationDate: "2026-12-31T00:00:00.000000Z",
    revisionDate: "2026-12-31T01:00:00.123456Z",
    project: null,
    expiryDate: null,
    value,
    note: "",
    valueFromVault: true,
    link: {
      cipherId: "entry",
      field: "password",
      fieldName: null,
      state: "vaultChanged",
      encryptedFieldName: null,
      entryTouched: true,
      passwordDateKnown: true,
      entryInTrash: false,
      keptDifferent: false,
      secretChangedDate: null,
      secretChangedByMachineAccountId: null,
      secretChangedByOrganizationUserId: null,
      ...link,
    },
  };
}

const nothing = {
  userId,
  updated: [] as string[],
  questions: [] as SyncQuestion[],
  expiring: [] as unknown[],
  complete: true,
};

const conflict = () => new ErrorResponse({ Message: "changed" }, 409);

describe("SecretSyncService", () => {
  let service: SecretSyncService;
  let apiService: MockProxy<ApiService>;
  let cipherService: MockProxy<CipherService>;
  let logService: MockProxy<LogService>;
  let secretsManagerService: MockProxy<SecretsManagerService>;
  let member: boolean;
  let status: BehaviorSubject<AuthenticationStatus>;

  const lock = () => status.next(AuthenticationStatus.Locked);

  const given = (secrets: SmSecret[], entries: CipherView[]) => {
    secretsManagerService.getSecrets.mockResolvedValue(secrets);
    secretsManagerService.getSecret.mockImplementation(async (_, id) =>
      secrets.find((secret) => secret.id === id)!,
    );
    cipherService.cipherViews$.mockReturnValue(of(entries));
  };

  const linkRequest = (entry: CipherView, keptDifferent = false) => ({
    cipherId: "entry",
    field: "password",
    fieldName: null as string | null,
    cipherRevisionDate: entry.revisionDate,
    keptDifferent,
  });

  beforeEach(() => {
    apiService = mock<ApiService>();
    cipherService = mock<CipherService>();
    logService = mock<LogService>();
    secretsManagerService = mock<SecretsManagerService>();
    const organizationService = mock<OrganizationService>();
    member = false;
    status = new BehaviorSubject<AuthenticationStatus>(AuthenticationStatus.Unlocked);
    organizationService.organizations$.mockImplementation(() =>
      of([
        { id: "member only", enabled: true, canAccessSecretsManager: false },
        { id: "disabled", enabled: false, canAccessSecretsManager: true },
        { id: organizationId, enabled: true, canAccessSecretsManager: true, isAdmin: !member },
      ] as any),
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: of({ id: userId }) } },
        { provide: ApiService, useValue: apiService },
        { provide: AuthService, useValue: { authStatusFor$: () => status } },
        { provide: CipherService, useValue: cipherService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: LogService, useValue: logService },
        { provide: OrganizationService, useValue: organizationService },
        { provide: SecretsManagerService, useValue: secretsManagerService },
      ],
    });
    service = TestBed.inject(SecretSyncService);
  });

  it("copies a new password of the vault into the secret, and never the other way", async () => {
    const [secret, entry] = [secretWith("old"), entryWith("new")];
    given([secret], [entry]);

    expect(await service.sync()).toEqual({ ...nothing, updated: ["PIHOLE_PASSWORD"] });

    expect(secretsManagerService.getSecrets.mock.calls).toEqual([[organizationId]]);
    expect(secretsManagerService.updateSecret.mock.calls).toEqual([
      [secret, { value: "new", link: linkRequest(entry) }],
    ]);
    expect(cipherService.updateWithServer).not.toHaveBeenCalled();
  });

  it("reads no value and no entry when everything is in sync", async () => {
    given([secretWith("same", { state: "synced", entryTouched: false })], [entryWith("same")]);
    expect(await service.sync()).toEqual(nothing);
    expect(secretsManagerService.getSecret).not.toHaveBeenCalled();
    expect(cipherService.cipherViews$).not.toHaveBeenCalled();
  });

  it("asks when a machine changed the secret, without changing anything", async () => {
    const [secret, entry] = [secretWith("rotated", { state: "secretChanged" }), entryWith("old")];
    given([secret], [entry]);
    const { questions, updated } = await service.sync();
    expect(updated).toEqual([]);
    expect(questions).toEqual([{ userId, secret, entry, vaultValue: "old" }]);
    expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
  });

  it("does not ask somebody who can't edit the entry", async () => {
    given([secretWith("rotated", { state: "secretChanged" })], [entryWith("old", { edit: false })]);
    expect((await service.sync()).questions).toEqual([]);
  });

  it.each([
    ["isn't there", []],
    ["is in the trash", [entryWith("new", { deletedDate: new Date() })]],
    ["hides its password", [entryWith("new", { viewPassword: false })]],
    ["can't be decrypted", [entryWith("new", { decryptionFailure: true })]],
    ["is of another organization", [entryWith("new", { organizationId: "other" })]],
  ])("leaves the secret alone when the entry %s", async (_, entries) => {
    given([secretWith("old")], entries);
    expect(await service.sync()).toEqual(nothing);
    expect(secretsManagerService.getSecret).not.toHaveBeenCalled();
    expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
  });

  it("remembers that values stay different on purpose", async () => {
    const secret = secretWith("mine", { state: "synced", keptDifferent: true });
    const entry = entryWith("vault");
    given([secret], [entry]);
    expect(await service.sync()).toEqual(nothing);
    expect(secretsManagerService.updateSecret.mock.calls).toEqual([
      [secret, { link: linkRequest(entry, true) }],
    ]);
  });

  it("doesn't try to save what is too long for a secret", async () => {
    given([secretWith("old")], [entryWith("x".repeat(26_192))]);
    expect(await service.sync()).toEqual(nothing);
    expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
    expect(logService.error).not.toHaveBeenCalled();
  });

  it("goes on with the next secret after a conflict or an error, and logs no value", async () => {
    const secrets = ["a", "b", "c"].map((id) => ({ ...secretWith("old"), id, name: id }));
    given(secrets, [entryWith("new value")]);
    secretsManagerService.updateSecret
      .mockRejectedValueOnce(conflict())
      .mockRejectedValueOnce(new Error("offline"));
    expect((await service.sync()).updated).toEqual(["c"]);
    expect(logService.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logService.error.mock.calls)).not.toContain("new value");
  });

  describe("a request which fails", () => {
    const cutOff = [
      "Failed to fetch",
      "NetworkError when attempting to fetch resource.",
      "Load failed",
    ];
    const others = [new TypeError("x is undefined"), new Error("Failed to fetch")];
    const places = {
      secret: (error: Error) => {
        given([secretWith("old")], [entryWith("new")]);
        secretsManagerService.getSecret.mockRejectedValue(error);
      },
      organization: (error: Error) => secretsManagerService.getSecrets.mockRejectedValue(error),
    };

    it.each(cutOff)("is not an error when it was cut off: %s", async (message) => {
      for (const fail of Object.values(places)) {
        fail(new TypeError(message));
        await service.sync();
      }

      expect(logService.info).toHaveBeenCalledTimes(2);
      expect(logService.error).not.toHaveBeenCalled();
    });

    it.each(others)("stays an error otherwise: %s", async (error) => {
      for (const fail of Object.values(places)) {
        fail(error);
        await service.sync();
      }

      expect(logService.error).toHaveBeenCalledTimes(2);
      expect(logService.info).not.toHaveBeenCalled();
    });
  });

  it("finds a custom field by its name", async () => {
    const link = { field: "custom" as const, fieldName: "token" };
    const secret = secretWith("same", link);
    const fields = [{ name: "new one" }, { name: "token", value: "same", type: FieldType.Hidden }];
    const entry = entryWith("x", {
      fields: fields.map((field) => Object.assign(new FieldView(), field)),
    });
    given([secret], [entry]);

    await service.sync();

    expect(secretsManagerService.updateSecret.mock.calls).toEqual([
      [secret, { link: { ...linkRequest(entry), ...link } }],
    ]);
  });

  it("names the certificates which run out soon, also of secrets without a connection", async () => {
    jest.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z"), doNotFake: ["nextTick"] });
    const withDate = (name: string, date: string | null) => ({
      ...secretWith("value"),
      name,
      link: null as SmSecretLink | null,
      expiryDate: date == null ? null : new Date(date),
    });
    given(
      [
        withDate("SECOND", "2027-01-10T00:00:00Z"),
        withDate("GONE", "2026-12-01T00:00:00Z"),
        withDate("LATER", "2027-03-01T00:00:00Z"),
        withDate("NONE", null),
        withDate("FIRST", "2027-01-02T00:00:00Z"),
      ],
      [],
    );

    const { expiring } = await service.sync();

    expect(expiring.map(({ name }) => name)).toEqual(["FIRST", "SECOND"]);
    expect(secretsManagerService.getSecret).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it("doesn't name the date of a value which it has just replaced", async () => {
    const secret = { ...secretWith("old"), expiryDate: new Date(Date.now() + 1000) };
    given([secret], [entryWith("renewed")]);
    expect((await service.sync()).expiring).toEqual([]);
  });

  it("says when not everything could be looked at", async () => {
    secretsManagerService.getSecrets.mockRejectedValue(new Error("offline"));
    expect(await service.sync()).toEqual({ ...nothing, complete: false });
  });

  it("says which formats of a private key work", () => {
    const { smNotAPrivateKey } = jest.requireActual("../../../locales/en/messages.json");
    expect(smNotAPrivateKey.message).toContain("OpenSSH or PKCS#8 format without a passphrase");
  });

  describe("an SSH key", () => {
    const secret = secretWith("key", { field: "privateKey", state: "secretChanged" });
    const sshEntry = () =>
      entryWith("", {
        type: CipherType.SshKey,
        sshKey: Object.assign(new SshKeyView(), { privateKey: "old key" }),
      });
    let question: SyncQuestion;

    beforeEach(() => {
      question = { userId, secret, entry: sshEntry(), vaultValue: "old key" } as SyncQuestion;
      secretsManagerService.getSecret.mockResolvedValue(secret);
      apiService.getCipher.mockResolvedValue({
        revisionDate: question.entry.revisionDate.toISOString(),
      } as any);
      cipherService.get.mockResolvedValue({} as any);
      cipherService.decrypt.mockImplementation(async () => sshEntry());
      cipherService.updateWithServer.mockImplementation(async (view) => view);
    });

    it("gives the secret the text which the entry has afterwards", async () => {
      jest.mocked(import_ssh_key).mockReturnValue({
        privateKey: "key\n",
        publicKey: "public",
        fingerprint: "print",
      });

      await service.useSecretValue(question);

      const [saved] = cipherService.updateWithServer.mock.calls[0];
      expect(saved.sshKey).toMatchObject({ privateKey: "key\n", publicKey: "public" });
      expect(secretsManagerService.updateSecret.mock.calls[0][1]).toMatchObject({
        value: "key\n",
        link: { field: "privateKey" },
      });
    });

    it("changes nothing for a value which is no key, and doesn't repeat it", async () => {
      jest.mocked(import_ssh_key).mockImplementation((value) => {
        throw new Error(`Can't parse ${value}`);
      });

      await expect(service.useSecretValue(question)).rejects.toThrow(/^smNotAPrivateKey$/);

      expect(cipherService.updateWithServer).not.toHaveBeenCalled();
      expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
    });
  });

  describe("an answer", () => {
    let question: SyncQuestion;
    let stored: CipherView;

    beforeEach(() => {
      const secret = secretWith("rotated", { state: "secretChanged" });
      question = { userId, secret, entry: entryWith("old"), vaultValue: "old" } as SyncQuestion;
      stored = entryWith("old");
      secretsManagerService.getSecret.mockResolvedValue(secret);
      apiService.getCipher.mockResolvedValue({
        revisionDate: question.entry.revisionDate.toISOString(),
      } as any);
      cipherService.get.mockResolvedValue({} as any);
      cipherService.decrypt.mockImplementation(async () => stored);
      cipherService.updateWithServer.mockImplementation(async (view) =>
        Object.assign(new CipherView(), view, { revisionDate: new Date("2026-12-31T03:00:00Z") }),
      );
    });

    it("can put the value of the secret into the entry", async () => {
      await service.useSecretValue(question);
      const [saved] = cipherService.updateWithServer.mock.calls[0];
      expect(saved.login.password).toBe("rotated");
      // The shared view of the other pages stays as it is
      expect(question.entry.login.password).toBe("old");
      expect(secretsManagerService.updateSecret.mock.calls).toEqual([
        [
          question.secret,
          { link: linkRequest(entryWith("", { revisionDate: new Date("2026-12-31T03:00:00Z") })) },
        ],
      ]);
    });

    it("overwrites nothing when the entry was changed since it was asked", async () => {
      stored = entryWith("newer", { revisionDate: new Date("2026-12-31T02:30:00Z") });
      await expect(service.useSecretValue(question)).rejects.toThrow("smEntryChangedMeanwhile");
      cipherService.get.mockResolvedValue(null as any);
      await expect(service.useSecretValue(question)).rejects.toThrow("smEntryChangedMeanwhile");
      expect(cipherService.updateWithServer).not.toHaveBeenCalled();
      expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
    });

    it("overwrites nothing when the server has something newer than this browser", async () => {
      apiService.getCipher.mockResolvedValueOnce({ revisionDate: "2026-12-31T02:30:00.5Z" } as any);
      await expect(service.useSecretValue(question)).rejects.toThrow("smEntryChangedMeanwhile");
      secretsManagerService.getSecret.mockResolvedValue({
        ...question.secret,
        revisionDate: "2026-12-31T02:30:00.5Z",
      });
      await expect(service.useSecretValue(question)).rejects.toThrow("smEntryChangedMeanwhile");
      expect(cipherService.updateWithServer).not.toHaveBeenCalled();
      expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
    });

    it("can put the value of the entry into the secret, or keep both", async () => {
      await service.useVaultValue(question);
      await service.keepBoth(question);
      expect(secretsManagerService.updateSecret.mock.calls).toEqual([
        [question.secret, { value: "old", link: linkRequest(question.entry) }],
        [question.secret, { link: linkRequest(question.entry, true) }],
      ]);
      expect(cipherService.updateWithServer).not.toHaveBeenCalled();
    });
  });

  it("loads no value, writes nothing and asks nothing for a member, whatever the list says", async () => {
    member = true;
    const entry = Object.assign(new CipherView(), { id: "entry" });
    // The server sends members no link, this one would be against the contract
    given(
      [
        {
          id: "secret",
          name: "NAME",
          expiryDate: null,
          link: { state: "vaultChanged" },
        } as SmSecret,
      ],
      [entry],
    );

    expect(await service.sync()).toEqual(nothing);

    expect(secretsManagerService.getSecret).not.toHaveBeenCalled();
    expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
    expect(apiService.send).not.toHaveBeenCalled();
    expect(cipherService.cipherViews$).not.toHaveBeenCalled();
  });

  describe("locking while it runs", () => {
    const lockedError = new Error("The key of this organization is missing");

    it("reports nothing when the list fails because of it", async () => {
      given([secretWith("old")], [entryWith("new")]);
      secretsManagerService.getSecrets.mockImplementation(async () => {
        lock();
        throw lockedError;
      });

      await service.sync();

      expect(logService.error).not.toHaveBeenCalled();
    });

    it("still reports an error while unlocked", async () => {
      given([secretWith("old")], [entryWith("new")]);
      secretsManagerService.getSecrets.mockRejectedValue(lockedError);

      await service.sync();

      expect(logService.error).toHaveBeenCalled();
    });

    it("asks for no value when it happens after the list", async () => {
      given([secretWith("old")], [entryWith("new")]);
      secretsManagerService.getSecrets.mockImplementation(async () => {
        lock();
        return [secretWith("old")];
      });

      await service.sync();

      expect(secretsManagerService.getSecret).not.toHaveBeenCalled();
      expect(logService.error).not.toHaveBeenCalled();
    });

    it("does not wait for entries which locking took away", async () => {
      given([secretWith("old")], []);
      cipherService.cipherViews$.mockImplementation(() => {
        queueMicrotask(lock);
        return new BehaviorSubject<any>(null);
      });

      await service.sync();

      expect(secretsManagerService.getSecret).not.toHaveBeenCalled();
      expect(logService.error).not.toHaveBeenCalled();
    });

    it("reports nothing when reading or saving a secret fails because of it", async () => {
      given([secretWith("old")], [entryWith("new")]);
      secretsManagerService.updateSecret.mockImplementation(async () => {
        lock();
        throw lockedError;
      });

      await service.sync();

      expect(logService.error).not.toHaveBeenCalled();
    });

    it("does not save the entry of a question", async () => {
      const [secret, entry] = [secretWith("rotated", { state: "secretChanged" }), entryWith("old")];
      given([secret], [entry]);
      const [question] = (await service.sync()).questions;
      cipherService.get.mockResolvedValue({} as any);
      cipherService.decrypt.mockResolvedValue(entryWith("old"));
      apiService.getCipher.mockImplementation(async () => {
        lock();
        return { revisionDate: entry.revisionDate.toISOString() } as any;
      });

      await service.useSecretValue(question);

      expect(cipherService.updateWithServer).not.toHaveBeenCalled();
    });
  });
});
