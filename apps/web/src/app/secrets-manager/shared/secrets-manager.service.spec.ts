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
import { SyncService } from "@bitwarden/common/platform/sync";
import { KeyService } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports
import { EncryptService, KeyGenerationService } from "@bitwarden/legacy-crypto";

import { SmSecretListItem } from "./secrets-manager.models";
import {
  SecretsManagerService,
  SmLockedError,
  SmSwitchedOffError,
} from "./secrets-manager.service";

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

const secret = {
  id: "s1",
  organizationId: "o1",
  revisionDate: "1",
  link: null,
} as SmSecretListItem;

describe("SecretsManagerService", () => {
  let service: SecretsManagerService;
  let apiService: MockProxy<ApiService>;
  let syncService: MockProxy<SyncService>;
  let organizations: { id: string; useSecretsManager: boolean }[];
  let status: BehaviorSubject<AuthenticationStatus>;

  beforeEach(() => {
    apiService = mock<ApiService>();
    syncService = mock<SyncService>();
    status = new BehaviorSubject<AuthenticationStatus>(AuthenticationStatus.Unlocked);
    organizations = [{ id: "o1", useSecretsManager: true }];
    const keyService = mock<KeyService>();
    keyService.orgKeys$.mockReturnValue(of({ o1: {} } as any));
    // Encrypting only marks the text, so that the requests can be read
    const encryptService = mock<EncryptService>();
    encryptService.encryptString.mockImplementation(
      async (value) => ({ encryptedString: `enc:${value}` }) as any,
    );
    encryptService.decryptString.mockImplementation(async (value: any) => value.encryptedString);
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: ApiService, useValue: apiService },
        { provide: AuthService, useValue: { authStatusFor$: () => status } },
        { provide: EncryptService, useValue: encryptService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: KeyGenerationService, useValue: mock<KeyGenerationService>() },
        { provide: KeyService, useValue: keyService },
        { provide: OrganizationService, useValue: { organizations$: () => of(organizations) } },
        { provide: SyncService, useValue: syncService },
      ],
    });
    service = TestBed.inject(SecretsManagerService);
  });

  it("sends with the token of the user, but not as a request that can log the user out", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockResolvedValue({ data: [] });

    await service.getProjects("o1");

    const [method, path, , authed, , , alterHeaders] = apiService.send.mock.calls[0];
    expect([method, path]).toEqual(["GET", "/organizations/o1/projects"]);
    // The API service logs out at a 401 or 403 only when this is true or a user id
    expect(authed).toBe(false);
    const headers = new Headers();
    alterHeaders(headers);
    expect(headers.get("Authorization")).toBe("Bearer token");
    expect(apiService.getActiveBearerToken).toHaveBeenCalledWith("user");
  });

  it("switches on and syncs until the organization shows it", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockResolvedValue({ enabled: false });
    syncService.fullSync.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      organizations = [{ id: "o1", useSecretsManager: false }];
      return true;
    });

    await service.setEnabled("o1", false);

    expect(apiService.send.mock.calls[0].slice(0, 3)).toEqual([
      "PUT",
      "/organizations/o1/secrets-manager",
      { enabled: false },
    ]);
    expect(syncService.fullSync).toHaveBeenCalledTimes(2);
  });

  it("syncs after switching on, also for an organization which is off until then", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockResolvedValue({ enabled: true });
    organizations = [{ id: "o1", useSecretsManager: false }];
    syncService.fullSync.mockImplementation(async () => {
      organizations = [{ id: "o1", useSecretsManager: true }];
      return true;
    });

    await service.setEnabled("o1", true);

    expect(apiService.send).toHaveBeenCalledTimes(1);
    expect(syncService.fullSync).toHaveBeenCalledWith(true);
  });

  it("sends nothing for an organization which is off, as another one was just chosen", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    organizations = [
      { id: "o1", useSecretsManager: true },
      { id: "o2", useSecretsManager: false },
    ];

    for (const request of [
      () => service.getProjects("o2"),
      () => service.getSecrets("o2"),
      () => service.getTrash("o2"),
      () => service.getMachineAccounts("o2"),
      () => service.getEvents("o2", "a", "b", null),
    ]) {
      await expect(request()).rejects.toBeInstanceOf(SmSwitchedOffError);
    }

    expect(apiService.send).not.toHaveBeenCalled();
  });

  it("sends nothing for an organization once it is switched off here", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    let answer!: (value: unknown) => void;
    apiService.send.mockImplementation((method) =>
      method === "GET" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve({}),
    );
    const methods = () => apiService.send.mock.calls.map(([method]) => method);
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    // The state is still the old one while the switch is on its way
    let synced!: () => void;
    syncService.fullSync.mockReturnValue(
      new Promise((resolve) => {
        synced = () => {
          organizations = [{ id: "o1", useSecretsManager: false }];
          resolve(true);
        };
      }),
    );

    const before = service.getSecrets("o1");
    await settle();
    const switched = service.setEnabled("o1", false);
    await settle();
    // The switch waits for what is on its way
    expect(methods()).toEqual(["GET"]);
    await expect(service.getSecrets("o1")).rejects.toBeInstanceOf(SmSwitchedOffError);
    answer({ secrets: [] });
    await before;
    await settle();
    await expect(service.getSecrets("o1")).rejects.toBeInstanceOf(SmSwitchedOffError);
    synced();
    await switched;
    await expect(service.getSecret("o1", "s1")).rejects.toBeInstanceOf(SmSwitchedOffError);
    await expect(service.updateSecret(secret, {})).rejects.toBeInstanceOf(SmSwitchedOffError);

    expect(methods()).toEqual(["GET", "PUT"]);
  });

  it.each([
    ["syncs when the Secrets Manager was switched off meanwhile", false, 1],
    ["does not sync when only one thing is gone", true, 0],
  ])("%s", async (_, useSecretsManager, syncs) => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockImplementation(async (_, path) => {
      if (path === "/accounts/profile") {
        return { organizations: [{ id: "o1", useSecretsManager }] };
      }
      throw new ErrorResponse({}, 404);
    });

    await expect(service.getProjects("o1")).rejects.toBeInstanceOf(ErrorResponse);

    expect(syncService.fullSync).toHaveBeenCalledTimes(syncs);
  });

  it("hands on a 401 of the Secrets Manager as an error", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    const refused = new ErrorResponse(null, 401);
    apiService.send.mockRejectedValue(refused);

    await expect(service.getProjects("o1")).rejects.toBe(refused);
  });

  const sent = () => apiService.send.mock.calls[0][2] as unknown as Record<string, unknown>;
  const input = { name: "TLS", note: "", projectId: null as string | null };
  const expiryDate = "enc:2050-01-01T00:00:00Z";

  it("sends the expiry date with every value of a certificate", async () => {
    await service.createSecret("o1", { ...input, value: CERTIFICATE });
    expect(sent().expiryDate).toBe(expiryDate);

    apiService.send.mockClear();
    await service.updateSecret(secret, { value: CERTIFICATE });
    expect(sent().expiryDate).toBe(expiryDate);
  });

  it("sends no date without a certificate or without a value", async () => {
    await service.createSecret("o1", { ...input, value: "hunter2" });
    expect(sent()).not.toHaveProperty("expiryDate");

    apiService.send.mockClear();
    await service.updateSecret(secret, { value: "hunter2" });
    expect(sent()).not.toHaveProperty("expiryDate");

    apiService.send.mockClear();
    await service.updateSecret(secret, { note: CERTIFICATE });
    expect(sent()).not.toHaveProperty("expiryDate");
  });

  it.each([
    [1, "smChangedMeanwhile"],
    [2, "smNotAllDeleted"],
  ])("says what was deleted when request %i of the trash fails", async (failing, message) => {
    const secrets = Array.from({ length: 501 }, (_, index) => ({ ...secret, id: `s${index}` }));
    let requests = 0;
    apiService.send.mockImplementation(async (method) => {
      if (method === "GET") {
        return { secrets };
      }
      if (++requests === failing) {
        throw new ErrorResponse({ Message: "changed" }, 409);
      }
    });

    await expect(service.deleteSecretsPermanently("o1", secrets)).rejects.toThrow(message);
  });

  const response = (changes = {}) => ({
    id: "s1",
    organizationId: "o1",
    key: "NAME",
    revisionDate: "1",
    creationDate: "1",
    projects: [] as unknown[],
    expiryDate: null as string | null,
    link: null as unknown,
    ...changes,
  });

  it("takes write and connected only when the server says so", async () => {
    apiService.send.mockResolvedValue({
      secrets: [response(), response({ write: true, connected: true })],
    });

    const secrets = await service.getSecrets("o1");

    expect(secrets.map(({ write, connected }) => [write, connected])).toEqual([
      [false, false],
      [true, true],
    ]);
  });

  it("reads and replaces the access of members and groups without a request which can log out", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockResolvedValue({
      userGrantedPolicies: [{ organizationUserId: "u", read: true, write: false }],
      groupGrantedPolicies: [{ groupId: "g", read: true, write: true }],
      accessVersion: "1",
    });

    const { access, version } = await service.getPeopleAccess("o1", "p1");
    await service.setPeopleAccess("o1", "p1", access, version);

    expect(
      apiService.send.mock.calls.map(([method, path, , authed]) => [method, path, authed]),
    ).toEqual([
      ["GET", "/projects/p1/granted-policies", false],
      ["PUT", "/projects/p1/granted-policies", false],
    ]);
    expect(apiService.send.mock.calls[1][2]).toEqual({
      userGrantedPolicyRequests: [{ grantedId: "u", read: true, write: false }],
      groupGrantedPolicyRequests: [{ grantedId: "g", read: true, write: true }],
      lastKnownAccessVersion: "1",
    });
  });

  it("marks a member who may not use the Secrets Manager, and never sends the mark", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockResolvedValue({
      userGrantedPolicies: [
        { organizationUserId: "old", read: true, write: false },
        { organizationUserId: "yes", read: true, write: false, allowed: true },
        { organizationUserId: "no", read: true, write: true, allowed: false },
      ],
      groupGrantedPolicies: [{ groupId: "g", read: true, write: true, allowed: false }],
      accessVersion: "1",
    });

    const { access, version } = await service.getPeopleAccess("o1", "p1");
    await service.setPeopleAccess("o1", "p1", access, version);

    expect(access.map(({ id, notAllowed }) => [id, notAllowed])).toEqual([
      ["old", undefined],
      ["yes", undefined],
      ["no", true],
      ["g", undefined],
    ]);
    expect(apiService.send.mock.calls[1][2].userGrantedPolicyRequests).toEqual([
      { grantedId: "old", read: true, write: false },
      { grantedId: "yes", read: true, write: false },
      { grantedId: "no", read: true, write: true },
    ]);
  });

  it("sends the expected name only where there is one", async () => {
    apiService.send.mockResolvedValue({ accessVersion: "2" });

    await service.setPeopleAccess("o1", "p1", [
      { type: "member", id: "u", write: false, expectedName: "ann@example.com" },
      { type: "group", id: "g", write: true },
    ]);

    expect(apiService.send.mock.calls[0][2]).toEqual({
      userGrantedPolicyRequests: [
        { grantedId: "u", read: true, write: false, expectedName: "ann@example.com" },
      ],
      groupGrantedPolicyRequests: [{ grantedId: "g", read: true, write: true }],
    });
  });

  it("names those who are removed, and sends no empty arrays", async () => {
    apiService.send.mockResolvedValue({ accessVersion: "2" });

    await service.setPeopleAccess("o1", "p1", [], "1", undefined, [
      { type: "member", id: "u", expectedName: "ann@example.com" },
      { type: "group", id: "g", expectedName: "Devs" },
    ]);
    await service.setPeopleAccess("o1", "p1", [], "2", undefined, []);

    const none = {
      userGrantedPolicyRequests: [] as unknown[],
      groupGrantedPolicyRequests: [] as unknown[],
    };
    expect(apiService.send.mock.calls.map(([, , body]) => body)).toEqual([
      {
        ...none,
        userRemovedPolicyRequests: [{ grantedId: "u", expectedName: "ann@example.com" }],
        groupRemovedPolicyRequests: [{ grantedId: "g", expectedName: "Devs" }],
        lastKnownAccessVersion: "1",
      },
      { ...none, lastKnownAccessVersion: "2" },
    ]);
  });

  it.each([
    [
      "the access of members",
      (wanted: () => boolean) => service.setPeopleAccess("o1", "p1", [], "1", wanted),
    ],
    ["a new project", (wanted: () => boolean) => service.createProject("o1", "NAME", wanted)],
    [
      "a changed secret",
      (wanted: () => boolean) => service.updateSecret(secret, { name: "NEW" }, wanted),
    ],
    [
      "a new secret",
      (wanted: () => boolean) =>
        service.createSecret("o1", { name: "N", value: "v", note: "", projectId: null }, wanted),
    ],
    [
      "a restored version",
      (wanted: () => boolean) => service.restoreSecretVersion(secret, "v1", wanted),
    ],
    [
      "a new name of a machine account",
      (wanted: () => boolean) =>
        service.renameMachineAccount({ id: "m1", organizationId: "o1" } as never, "ci", wanted),
    ],
    [
      "a new machine account",
      (wanted: () => boolean) => service.createMachineAccount("o1", "ci", [], false, wanted),
    ],
    [
      "a revocation",
      (wanted: () => boolean) =>
        service.revokeAccessToken({ id: "m1", organizationId: "o1" } as never, "t1", wanted),
    ],
  ])("does not send %s which is not wanted anymore once the token is there", async (_, write) => {
    let token: (value: string) => void;
    apiService.getActiveBearerToken.mockReturnValue(new Promise((resolve) => (token = resolve)));
    let wanted = true;
    const writing = write(() => wanted);
    await new Promise((resolve) => setTimeout(resolve));

    wanted = false;
    token!("token");

    await expect(writing).rejects.toThrow();
    expect(apiService.send).not.toHaveBeenCalled();
  });

  it.each([AuthenticationStatus.Locked, AuthenticationStatus.LoggedOut])(
    "asks for nothing, not even a token, once the user is not unlocked (%s)",
    async (now) => {
      status.next(now);

      await expect(service.getSecrets("o1")).rejects.toBeInstanceOf(SmLockedError);

      expect(apiService.getActiveBearerToken).not.toHaveBeenCalled();
      expect(apiService.send).not.toHaveBeenCalled();
    },
  );

  it("sends nothing when the vault was locked while the token was refreshed", async () => {
    apiService.getActiveBearerToken.mockImplementation(async () => {
      status.next(AuthenticationStatus.Locked);
      return "token";
    });

    await expect(service.getSecrets("o1")).rejects.toBeInstanceOf(SmLockedError);

    expect(apiService.send).not.toHaveBeenCalled();
  });

  it.each([
    ["the names of the members", () => service.getMembers("o1")],
    ["the groups", () => service.getGroups("o1")],
    ["the vault entry of a secret", () => service.getCipherRevisionDate("o1", "c1")],
    ["a request for access", () => service.requestAccess({ OrganizationId: "o1" } as never)],
  ])("asks for %s without a request which can log out", async (_, ask) => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    const refused = new ErrorResponse(null, 403);
    apiService.send.mockRejectedValue(refused);

    await expect(ask()).rejects.toBe(refused);

    expect(apiService.send.mock.calls.map(([, , , authed]) => authed)).toEqual([false]);
  });

  it("looks for a switch without a request which can log out", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockRejectedValue(new ErrorResponse(null, 404));

    await expect(service.getProjects("o1")).rejects.toBeInstanceOf(ErrorResponse);

    expect(apiService.send.mock.calls.map(([, path, , authed]) => [path, authed])).toEqual([
      ["/organizations/o1/projects", false],
      ["/accounts/profile", false],
    ]);
    expect(apiService.getProfile).not.toHaveBeenCalled();
  });

  it("asks the server again after a sync when a switch off was not shown", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockResolvedValue({ secrets: [] });
    let synced = new Date(1);
    syncService.getLastSync.mockImplementation(async () => synced);
    // Somebody else switched it on again before any sync could show it as off
    syncService.fullSync.mockResolvedValue(true);

    await expect(service.setEnabled("o1", false)).rejects.toThrow("smSwitchNotShown");
    await expect(service.getSecrets("o1")).rejects.toBeInstanceOf(SmSwitchedOffError);
    synced = new Date(2);

    await expect(service.getSecrets("o1")).resolves.toEqual([]);
  });

  const account = { id: "m1", organizationId: "o1" } as never;
  const project = { id: "p1", organizationId: "o1" } as never;

  it.each([
    ["a project rename", () => service.renameProject(project, "a")],
    ["deleting projects", () => service.deleteProjects("o1", ["p1"])],
    ["the access of members", () => service.getPeopleAccess("o1", "p1")],
    ["changing the access of members", () => service.setPeopleAccess("o1", "p1", [])],
    ["deleting secrets", () => service.deleteSecrets("o1", ["s1"])],
    ["the history", () => service.getSecretVersions(secret)],
    ["restoring a version", () => service.restoreSecretVersion(secret, "v1")],
    ["a machine account rename", () => service.renameMachineAccount(account, "a")],
    ["deleting machine accounts", () => service.deleteMachineAccounts("o1", ["m1"])],
    ["the access of a machine account", () => service.getProjectAccess(account)],
    ["changing that access", () => service.setProjectAccess(account, [], false, "1")],
    ["the tokens", () => service.getAccessTokens(account)],
    ["a revocation", () => service.revokeAccessToken(account, "t1")],
    ["the names of the members", () => service.getMembers("o1")],
    ["the groups", () => service.getGroups("o1")],
    ["the vault entry", () => service.getCipherRevisionDate("o1", "c1")],
    ["a request for access", () => service.requestAccess({ OrganizationId: "o1" } as never)],
  ])("sends nothing for %s while the organization is off", async (_, ask) => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockResolvedValue({ data: [], grantedProjectPolicies: [] });
    organizations = [{ id: "o1", useSecretsManager: false }];

    await expect(ask()).rejects.toBeInstanceOf(SmSwitchedOffError);

    expect(apiService.send).not.toHaveBeenCalled();
  });

  const many = Array.from({ length: 501 }, (_, index) => `s${index}`);

  it("sends no further part once the organization is off", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockImplementation(async () => {
      organizations = [{ id: "o1", useSecretsManager: false }];
      return { data: [] };
    });

    await expect(service.deleteSecrets("o1", many)).rejects.toBeInstanceOf(SmSwitchedOffError);

    expect(apiService.send).toHaveBeenCalledTimes(1);
  });

  it("does not say nothing was restored when a part was", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new ErrorResponse(null, 404));

    await expect(service.restoreSecrets("o1", many)).rejects.toThrow("smNotAllRestored");
  });

  it("does not wait for another organization to switch off", async () => {
    apiService.getActiveBearerToken.mockResolvedValue("token");
    apiService.send.mockImplementation((method) =>
      method === "GET" ? new Promise(() => {}) : Promise.resolve({}),
    );
    syncService.fullSync.mockImplementation(async () => {
      organizations = [{ id: "o2", useSecretsManager: false }];
      return true;
    });
    organizations = [{ id: "o2", useSecretsManager: true }];
    void service.getSecrets("o1");
    await new Promise((resolve) => setTimeout(resolve));

    await service.setEnabled("o2", false);

    expect(apiService.send.mock.calls.map(([method]) => method)).toEqual(["GET", "PUT"]);
  });
});
