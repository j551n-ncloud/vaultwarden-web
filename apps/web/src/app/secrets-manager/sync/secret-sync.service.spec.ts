import { TestBed } from "@angular/core/testing";
import { mock, MockProxy } from "jest-mock-extended";
import { of } from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LogService } from "@bitwarden/logging";

import { SmSecret, SmSecretLink } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { SecretSyncService, SyncQuestion } from "./secret-sync.service";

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

const conflict = () => new ErrorResponse({ Message: "changed" }, 409);

describe("SecretSyncService", () => {
  let service: SecretSyncService;
  let apiService: MockProxy<ApiService>;
  let cipherService: MockProxy<CipherService>;
  let logService: MockProxy<LogService>;
  let secretsManagerService: MockProxy<SecretsManagerService>;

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
    organizationService.organizations$.mockReturnValue(
      of([
        { id: "member only", enabled: true, canAccessSecretsManager: false },
        { id: "disabled", enabled: false, canAccessSecretsManager: true },
        { id: organizationId, enabled: true, canAccessSecretsManager: true },
      ] as any),
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: of({ id: userId }) } },
        { provide: ApiService, useValue: apiService },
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

    expect(await service.sync()).toEqual({ updated: ["PIHOLE_PASSWORD"], questions: [] });

    expect(secretsManagerService.getSecrets.mock.calls).toEqual([[organizationId]]);
    expect(secretsManagerService.updateSecret.mock.calls).toEqual([
      [secret, { value: "new", link: linkRequest(entry) }],
    ]);
    expect(cipherService.updateWithServer).not.toHaveBeenCalled();
  });

  it("reads no value and no entry when everything is in sync", async () => {
    given([secretWith("same", { state: "synced", entryTouched: false })], [entryWith("same")]);
    expect(await service.sync()).toEqual({ updated: [], questions: [] });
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
  ])("leaves the secret alone when the entry %s", async (_, entries) => {
    given([secretWith("old")], entries);
    expect(await service.sync()).toEqual({ updated: [], questions: [] });
    expect(secretsManagerService.getSecret).not.toHaveBeenCalled();
    expect(secretsManagerService.updateSecret).not.toHaveBeenCalled();
  });

  it("remembers that values stay different on purpose", async () => {
    const secret = secretWith("mine", { state: "synced", keptDifferent: true });
    const entry = entryWith("vault");
    given([secret], [entry]);
    expect(await service.sync()).toEqual({ updated: [], questions: [] });
    expect(secretsManagerService.updateSecret.mock.calls).toEqual([
      [secret, { link: linkRequest(entry, true) }],
    ]);
  });

  it("doesn't try to save what is too long for a secret", async () => {
    given([secretWith("old")], [entryWith("x".repeat(26_192))]);
    expect(await service.sync()).toEqual({ updated: [], questions: [] });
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
});
