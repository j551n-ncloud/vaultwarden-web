import { inject, Injectable } from "@angular/core";
import {
  catchError,
  firstValueFrom,
  from,
  Observable,
  of,
  startWith,
  Subject,
  switchMap,
} from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { EventResponse } from "@bitwarden/common/dirt/event-logs";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { ListResponse } from "@bitwarden/common/models/response/list.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { SyncService } from "@bitwarden/common/platform/sync";
import { OrganizationId, UserId } from "@bitwarden/common/types/guid";
import { OrgKey } from "@bitwarden/common/types/key";
import { KeyService } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports
import {
  EncryptionType,
  EncryptService,
  EncString,
  KeyGenerationService,
} from "@bitwarden/legacy-crypto";

import { RequestSMAccessRequest } from "../models/requests/request-sm-access.request";

import { certificateExpiry, parseExpiryDate } from "./certificate-expiry";
import {
  SmAccessToken,
  SmEntry,
  SmLinkInput,
  SmMachineAccount,
  SmMember,
  SmPeopleAccessList,
  SmPersonAccess,
  SmPersonRemoval,
  SmProject,
  SmProjectAccess,
  SmProjectAccessList,
  SmSecret,
  SmSecretInput,
  SmSecretLink,
  SmSecretListItem,
  SmSecretVersion,
} from "./secrets-manager.models";
import { isUnlocked } from "./unlocked";
import { visibleText } from "./visible-text";

/** Asked right before a write is sent, which can be long after it was started. */
type StillWanted = () => boolean;

/** The vault was locked or the user logged out, so nothing more is asked. Nobody has to be told. */
export class SmLockedError extends Error {}

/** A request which was not sent, since the Secrets Manager of its organization is off or being switched off. */
export class SmSwitchedOffError extends Error {}

/** The server refuses more at once. */
const MAX_IDS = 500;

interface EntryResponse {
  id: string;
  organizationId: string;
  name: string;
  revisionDate: string;
}

interface LinkResponse {
  cipherId: string;
  field: SmSecretLink["field"];
  fieldName: string | null;
  state: SmSecretLink["state"];
  entryTouched: boolean;
  passwordDateKnown: boolean;
  entryInTrash: boolean;
  keptDifferent: boolean;
  secretChangedDate: string | null;
  secretChangedByServiceAccountId: string | null;
  secretChangedByOrganizationUserId: string | null;
}

interface SecretResponse extends Omit<EntryResponse, "name"> {
  key: string;
  value: string;
  note: string;
  creationDate: string;
  valueFromVault: boolean;
  projects: { id: string; name: string }[];
  link: LinkResponse | null;
  /** Only for members, Owners and Admins see it from the link. */
  connected?: boolean;
  write?: boolean;
  expiryDate: string | null;
}

/**
 * Names, values and notes are encrypted here with the key of the organization. The server only gets and stores the
 * encrypted text.
 */
@Injectable({ providedIn: "root" })
export class SecretsManagerService {
  private readonly accountService = inject(AccountService);
  private readonly apiService = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly encryptService = inject(EncryptService);
  private readonly i18nService = inject(I18nService);
  private readonly keyGenerationService = inject(KeyGenerationService);
  private readonly keyService = inject(KeyService);
  private readonly organizationService = inject(OrganizationService);
  private readonly syncService = inject(SyncService);

  private readonly projectsChanged$ = new Subject<void>();
  private lookingForSwitch: Promise<void> | null = null;
  /**
   * Switched off here, before the organization shows it. With the time of the last sync when the switch gave up waiting
   * for that: a later one says what the server has by then. `Infinity` while the switch is on its way.
   */
  private readonly switchingOff = new Map<string, number>();
  /** The requests which are on their way, with their organization. */
  private readonly pending = new Map<Promise<unknown>, string>();

  /** The projects in the navigation, when somebody else changed the access to them. */
  reloadProjects() {
    this.projectsChanged$.next();
  }

  // The switch of the organization. Only for Owners

  /**
   * Switches the Secrets Manager of the organization on or off, and syncs until the organization shows it. Nothing else
   * of the Secrets Manager is asked of an organization which is off.
   */
  async setEnabled(organizationId: string, enabled: boolean): Promise<void> {
    const path = `/organizations/${organizationId}/secrets-manager`;
    // The switch itself is sent also while the organization is off, so it names none
    if (enabled) {
      this.switchingOff.delete(organizationId);
      await this.send(undefined, "PUT", path, { enabled });
    } else {
      // Nothing new is sent from here on, and what is on its way is answered before the switch
      this.switchingOff.set(organizationId, Infinity);
      try {
        const own = [...this.pending].filter(([, other]) => other === organizationId);
        await Promise.allSettled(own.map(([request]) => request));
        await this.send(undefined, "PUT", path, { enabled });
      } catch (error) {
        this.switchingOff.delete(organizationId);
        throw error;
      }
    }
    try {
      // A sync which was already on its way brings the old state
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.syncService.fullSync(true);
        const organization = (await this.organizations()).find(({ id }) => id === organizationId);
        if (organization?.useSecretsManager === enabled) {
          // From here on the organization itself says so
          this.switchingOff.delete(organizationId);
          return;
        }
      }
      throw new Error(this.i18nService.t("smSwitchNotShown"));
    } finally {
      // Somebody else can switch it on again, so the next sync decides
      if (this.switchingOff.has(organizationId)) {
        this.switchingOff.set(organizationId, await this.lastSync());
      }
    }
  }

  // Projects

  /** Again after each change made here. Nothing while they can't be loaded, the page with the projects shows why. */
  projects$(organizationId: string): Observable<SmProject[]> {
    return this.projectsChanged$.pipe(
      startWith(undefined),
      switchMap(() => from(this.getProjects(organizationId)).pipe(catchError(() => of([])))),
      startWith([]),
    );
  }

  async getProjects(organizationId: string): Promise<SmProject[]> {
    const { data } = await this.send(
      organizationId,
      "GET",
      `/organizations/${organizationId}/projects`,
    );
    const entries = await this.toEntries(organizationId, data);
    return entries.map((entry, index) => ({ ...entry, write: data[index].write === true }));
  }

  /** Returns the id of the new project. */
  async createProject(
    organizationId: string,
    name: string,
    stillWanted?: StillWanted,
  ): Promise<string> {
    const key = await this.organizationKey(organizationId);
    const { id } = await this.send(
      organizationId,
      "POST",
      `/organizations/${organizationId}/projects`,
      { name: await this.encrypt(name, key) },
      true,
      stillWanted,
    );
    this.projectsChanged$.next();
    return id;
  }

  async renameProject(project: SmProject, name: string, stillWanted?: StillWanted): Promise<void> {
    const key = await this.organizationKey(project.organizationId);
    const body = { name: await this.encrypt(name, key) };
    const path = `/projects/${project.id}`;
    await this.send(project.organizationId, "PUT", path, body, true, stillWanted);
    this.projectsChanged$.next();
  }

  async deleteProjects(organizationId: string, ids: string[]): Promise<void> {
    try {
      await this.deleteMany(organizationId, "/projects/delete", ids);
    } finally {
      this.projectsChanged$.next();
    }
  }

  // Access of members and groups. Only for Owners and Admins

  async getPeopleAccess(organizationId: string, projectId: string): Promise<SmPeopleAccessList> {
    const path = `/projects/${projectId}/granted-policies`;
    const response = await this.send(organizationId, "GET", path);
    return {
      version: response.accessVersion,
      access: [
        ...response.userGrantedPolicies.map(
          ({ organizationUserId, write, allowed }: any): SmPersonAccess => ({
            type: "member",
            id: organizationUserId,
            write,
            // An older server does not say it
            ...(allowed === false ? { notAllowed: true as const } : {}),
          }),
        ),
        ...response.groupGrantedPolicies.map(({ groupId, write }: any): SmPersonAccess => ({
          type: "group",
          id: groupId,
          write,
        })),
      ],
    };
  }

  /**
   * Replaces all access of members and groups to the project. The server refuses it when somebody else changed it since
   * it was loaded. Returns the new version.
   */
  async setPeopleAccess(
    organizationId: string,
    projectId: string,
    access: SmPersonAccess[],
    lastKnownAccessVersion?: string,
    stillWanted?: StillWanted,
    removed: SmPersonRemoval[] = [],
  ): Promise<string> {
    const removals = (type: SmPersonAccess["type"]) =>
      removed
        .filter((item) => item.type === type)
        .map(({ id, expectedName }) => ({ grantedId: id, expectedName }));
    const [users, groups] = [removals("member"), removals("group")];
    const requests = (type: SmPersonAccess["type"]) =>
      access
        .filter((item) => item.type === type)
        .map(({ id, write, expectedName }) => ({
          grantedId: id,
          read: true,
          write,
          ...(expectedName !== undefined && { expectedName }),
        }));
    const { accessVersion } = await this.send(
      organizationId,
      "PUT",
      `/projects/${projectId}/granted-policies`,
      {
        userGrantedPolicyRequests: requests("member"),
        groupGrantedPolicyRequests: requests("group"),
        ...(users.length > 0 && { userRemovedPolicyRequests: users }),
        ...(groups.length > 0 && { groupRemovedPolicyRequests: groups }),
        ...(lastKnownAccessVersion !== undefined && { lastKnownAccessVersion }),
      },
      true,
      stillWanted,
    );
    return accessVersion;
  }

  // Secrets

  async getSecrets(organizationId: string, projectId?: string): Promise<SmSecretListItem[]> {
    const { secrets } = await this.send(
      organizationId,
      "GET",
      projectId ? `/projects/${projectId}/secrets` : `/organizations/${organizationId}/secrets`,
    );
    return await this.toSecrets(organizationId, secrets);
  }

  /** This is logged as access to the secret. */
  async getSecret(organizationId: string, id: string): Promise<SmSecret> {
    const response: SecretResponse = await this.send(organizationId, "GET", `/secrets/${id}`);
    if (response.id !== id) {
      throw new Error(this.i18nService.t("unexpectedError"));
    }
    const key = await this.organizationKey(organizationId);
    const [[item], value, note] = await Promise.all([
      this.toSecrets(organizationId, [response]),
      this.decrypt(response.value, key),
      this.decrypt(response.note, key),
    ]);
    return { ...item, value, note, valueFromVault: response.valueFromVault === true };
  }

  async createSecret(
    organizationId: string,
    input: SmSecretInput,
    stillWanted?: StillWanted,
  ): Promise<void> {
    const key = await this.organizationKey(organizationId);
    const body = {
      key: await this.encrypt(input.name, key),
      value: await this.encrypt(input.value, key),
      ...(await this.toExpiryRequest(input.value, key)),
      note: await this.encrypt(input.note, key),
      projectIds: input.projectId ? [input.projectId] : [],
      ...(input.link && { link: await this.toLinkRequest(input.link, key) }),
    };
    const path = `/organizations/${organizationId}/secrets`;
    await this.send(organizationId, "POST", path, body, true, stillWanted);
  }

  /**
   * Only sends what changed. The server refuses it when somebody else changed the secret since it was loaded, instead
   * of overwriting that, and also when the entry it gets connected to was changed.
   */
  async updateSecret(
    secret: SmSecretListItem,
    changes: Partial<SmSecretInput>,
    stillWanted?: StillWanted,
  ): Promise<void> {
    const key = await this.organizationKey(secret.organizationId);
    const { name, value, note, projectId, link } = changes;
    const body = {
      ...(name !== undefined && { key: await this.encrypt(name, key) }),
      ...(value !== undefined && {
        value: await this.encrypt(value, key),
        ...(await this.toExpiryRequest(value, key)),
      }),
      ...(note !== undefined && { note: await this.encrypt(note, key) }),
      ...(projectId !== undefined && { projectIds: projectId ? [projectId] : [] }),
      ...(link !== undefined && {
        link: link && (await this.toLinkRequest(link, key, secret.link)),
      }),
      lastKnownRevisionDate: secret.revisionDate,
    };
    const path = `/secrets/${secret.id}`;
    await this.send(secret.organizationId, "PUT", path, body, true, stillWanted);
  }

  /** Into the trash. */
  async deleteSecrets(organizationId: string, ids: string[]): Promise<void> {
    await this.deleteMany(organizationId, "/secrets/delete", ids);
  }

  /** The values the secret had before, newest first. */
  async getSecretVersions(secret: SmSecretListItem): Promise<SmSecretVersion[]> {
    const key = await this.organizationKey(secret.organizationId);
    const path = `/secrets/${secret.id}/versions`;
    const { data } = await this.send(secret.organizationId, "GET", path);
    return await Promise.all(
      data.map(async (version: any) => ({
        id: version.id,
        value: await this.decrypt(version.value, key),
        date: version.versionDate,
        editorMachineAccountId: version.editorServiceAccountId,
        editorOrganizationUserId: version.editorOrganizationUserId,
        fromVault: version.fromVault === true,
      })),
    );
  }

  /** The current value becomes a version. Like `updateSecret`, not when somebody else changed the secret since then. */
  async restoreSecretVersion(
    secret: SmSecretListItem,
    versionId: string,
    stillWanted?: StillWanted,
  ): Promise<void> {
    const body = { versionId, lastKnownRevisionDate: secret.revisionDate };
    const path = `/secrets/${secret.id}/versions/restore`;
    await this.send(secret.organizationId, "PUT", path, body, true, stillWanted);
  }

  // Trash

  async getTrash(organizationId: string): Promise<SmSecretListItem[]> {
    const path = `/secrets/${organizationId}/trash`;
    const { secrets } = await this.send(organizationId, "GET", path);
    return await this.toSecrets(organizationId, secrets);
  }

  async restoreSecrets(organizationId: string, ids: string[]): Promise<void> {
    const path = `/secrets/${organizationId}/trash/restore`;
    let someRestored = false;
    try {
      await this.inParts(ids, async (part) => {
        await this.send(organizationId, "POST", path, part, false);
        someRestored = true;
      });
    } catch (error) {
      if (someRestored) {
        throw new Error(this.i18nService.t("smNotAllRestored"));
      }
      throw error;
    }
  }

  /**
   * For good, with their earlier values. Not when one of them was restored, changed and deleted again since the list was
   * loaded: then somebody would lose a value which nobody wanted to delete here.
   */
  async deleteSecretsPermanently(
    organizationId: string,
    secrets: SmSecretListItem[],
  ): Promise<void> {
    const path = `/secrets/${organizationId}/trash`;
    const response = await this.send(organizationId, "GET", path);
    const revisions = new Map(
      response.secrets.map(({ id, revisionDate }: SecretResponse) => [id, revisionDate]),
    );
    if (secrets.some(({ id, revisionDate }) => revisions.get(id) !== revisionDate)) {
      throw new Error(this.i18nService.t("smChangedMeanwhile"));
    }
    let someDeleted = false;
    try {
      // The server checks it again while it deletes them
      await this.inParts(
        secrets.map(({ id, revisionDate }) => ({ id, revisionDate })),
        async (part) => {
          const path = `/secrets/${organizationId}/trash/empty`;
          await this.send(organizationId, "POST", path, part, false);
          someDeleted = true;
        },
      );
    } catch (error) {
      if (someDeleted) {
        throw new Error(this.i18nService.t("smNotAllDeleted"));
      }
      if (error instanceof ErrorResponse && error.statusCode === 409) {
        throw new Error(this.i18nService.t("smChangedMeanwhile"));
      }
      throw error;
    }
  }

  // Machine accounts

  async getMachineAccounts(organizationId: string): Promise<SmMachineAccount[]> {
    const path = `/organizations/${organizationId}/service-accounts`;
    const { data } = await this.send(organizationId, "GET", path);
    const entries = await this.toEntries(organizationId, data);
    return entries.map((entry, index) => ({
      ...entry,
      mayChangeVault: data[index].mayChangeVault,
    }));
  }

  async createMachineAccount(
    organizationId: string,
    name: string,
    access: SmProjectAccess[],
    mayChangeVault: boolean,
    stillWanted?: StillWanted,
  ): Promise<void> {
    const key = await this.organizationKey(organizationId);
    const body = {
      name: await this.encrypt(name, key),
      mayChangeVault,
      ...this.toAccessRequest(access),
    };
    const path = `/organizations/${organizationId}/service-accounts`;
    await this.send(organizationId, "POST", path, body, true, stillWanted);
  }

  async renameMachineAccount(
    account: SmMachineAccount,
    name: string,
    stillWanted?: StillWanted,
  ): Promise<void> {
    const key = await this.organizationKey(account.organizationId);
    const body = { name: await this.encrypt(name, key) };
    const path = `/service-accounts/${account.id}`;
    await this.send(account.organizationId, "PUT", path, body, true, stillWanted);
  }

  async deleteMachineAccounts(organizationId: string, ids: string[]): Promise<void> {
    await this.deleteMany(organizationId, "/service-accounts/delete", ids);
  }

  async getProjectAccess(account: SmMachineAccount): Promise<SmProjectAccessList> {
    const path = `/service-accounts/${account.id}/granted-policies`;
    const response = await this.send(account.organizationId, "GET", path);
    return {
      version: response.accessVersion,
      mayChangeVault: response.mayChangeVault,
      access: response.grantedProjectPolicies.map(({ accessPolicy }: any) => ({
        projectId: accessPolicy.grantedProjectId,
        write: accessPolicy.write,
      })),
    };
  }

  /**
   * Replaces all of its access. The server refuses it when somebody else changed the access since it was loaded, so that
   * this can't bring back what was just taken away. Returns the new version.
   */
  async setProjectAccess(
    account: SmMachineAccount,
    access: SmProjectAccess[],
    mayChangeVault: boolean,
    lastKnownAccessVersion: string,
    stillWanted?: StillWanted,
  ): Promise<string> {
    const { accessVersion } = await this.send(
      account.organizationId,
      "PUT",
      `/service-accounts/${account.id}/granted-policies`,
      { ...this.toAccessRequest(access), mayChangeVault, lastKnownAccessVersion },
      true,
      stillWanted,
    );
    return accessVersion;
  }

  async getAccessTokens(account: SmMachineAccount): Promise<SmAccessToken[]> {
    const key = await this.organizationKey(account.organizationId);
    const path = `/service-accounts/${account.id}/access-tokens`;
    const { data } = await this.send(account.organizationId, "GET", path);
    return await Promise.all(
      data.map(async (token: any) => ({
        id: token.id,
        name: this.displayName(await this.decrypt(token.name, key)),
        expireAt: token.expireAt,
      })),
    );
  }

  /**
   * Returns the token. It can't be shown again: the server only stores a hash of one part and never gets the other
   * part, which decrypts the key of the organization.
   */
  async createAccessToken(
    account: SmMachineAccount,
    name: string,
    expireAt: Date | null,
    stillWanted?: StillWanted,
  ): Promise<string> {
    const key = await this.organizationKey(account.organizationId);
    if (key.inner().type !== EncryptionType.AesCbc256_HmacSha256_B64) {
      throw new Error(this.i18nService.t("smUnsupportedOrganizationKey"));
    }
    // The format of Bitwarden's access tokens, so these strings must stay
    const { material, derivedKey } = await this.keyGenerationService.createKeyWithPurpose(
      128,
      "sm-access-token",
      "bitwarden-accesstoken",
    );
    const payload = JSON.stringify({ encryptionKey: key.toBase64() });
    const { id, clientSecret } = await this.send(
      account.organizationId,
      "POST",
      `/service-accounts/${account.id}/access-tokens`,
      {
        name: await this.encrypt(name, key),
        encryptedPayload: (await this.encryptService.encryptString(payload, derivedKey))
          .encryptedString,
        key: await this.encrypt(derivedKey.toBase64(), key),
        expireAt: expireAt?.toISOString() ?? null,
      },
      true,
      stillWanted,
    );
    if (!Utils.isGuid(id) || !clientSecret) {
      throw new Error(this.i18nService.t("smUnusableToken"));
    }
    return `0.${id}.${clientSecret}:${Utils.fromBufferToB64(material)}`;
  }

  async revokeAccessToken(
    account: SmMachineAccount,
    tokenId: string,
    stillWanted?: StillWanted,
  ): Promise<void> {
    await this.send(
      account.organizationId,
      "POST",
      `/service-accounts/${account.id}/access-tokens/revoke`,
      { ids: [tokenId] },
      false,
      stillWanted,
    );
  }

  // Event logs

  async getEvents(
    organizationId: string,
    start: string,
    end: string,
    continuationToken: string | null,
  ): Promise<ListResponse<EventResponse>> {
    const query = new URLSearchParams({ start, end });
    if (continuationToken) {
      query.set("continuationToken", continuationToken);
    }
    const path = `/organizations/${organizationId}/sm-events?${query}`;
    const response = await this.send(organizationId, "GET", path);
    return new ListResponse(response, EventResponse);
  }

  // What official paths answer for the pages of the Secrets Manager. Asked like everything else here, since a refusal
  // must not log anybody out, and the rights can be taken away at any moment

  async getMembers(organizationId: string, stillWanted?: StillWanted): Promise<SmMember[]> {
    const path = `/organizations/${organizationId}/users/mini-details`;
    const { data } = await this.send(organizationId, "GET", path, null, true, stillWanted);
    return data.map(({ id, userId, name, email }: SmMember) => ({ id, userId, name, email }));
  }

  async getGroups(
    organizationId: string,
    stillWanted?: StillWanted,
  ): Promise<{ id: string; name: string }[]> {
    const path = `/organizations/${organizationId}/groups`;
    const { data } = await this.send(organizationId, "GET", path, null, true, stillWanted);
    return data.map(({ id, name }: { id: string; name: string }) => ({ id, name }));
  }

  /** Of the vault entry which a secret of this organization is connected to. */
  async getCipherRevisionDate(organizationId: string, cipherId: string): Promise<Date> {
    const { revisionDate } = await this.send(organizationId, "GET", `/ciphers/${cipherId}`);
    return new Date(revisionDate);
  }

  async requestAccess(request: RequestSMAccessRequest): Promise<void> {
    const path = "/request-access/request-sm-access";
    await this.send(request.OrganizationId, "POST", path, request, false);
  }

  // Helpers

  /**
   * Every request for the Secrets Manager goes through here. `organizationId` is the organization whose Secrets Manager
   * it is for, and nothing is sent while that one has it off.
   */
  private async send(
    organizationId: string | undefined,
    method: "GET" | "POST" | "PUT",
    path: string,
    body: unknown = null,
    hasResponse = true,
    stillWanted?: StillWanted,
  ): Promise<any> {
    try {
      return await this.request(organizationId, method, path, body, hasResponse, stillWanted);
    } catch (error) {
      if (error instanceof ErrorResponse && error.statusCode === 404) {
        await this.noticeSwitchedOff();
      }
      throw error;
    }
  }

  /**
   * Sends with the access token of the user, but not as a request of the user: for such a request
   * the API service logs the user out of the whole vault at a 401 or 403. From the Secrets Manager
   * that answer only says that it is not available, for example behind a proxy which refuses its
   * paths, and it must not end the session of the password manager.
   */
  private async request(
    organizationId: string | undefined,
    method: "GET" | "POST" | "PUT",
    path: string,
    body: unknown = null,
    hasResponse = true,
    stillWanted?: StillWanted,
  ): Promise<any> {
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
    // Refreshing the token is a request too
    await this.checkUnlocked(userId);
    // Refreshes the token first when it is about to run out
    const token = await this.apiService.getActiveBearerToken(userId);
    // Also for a caller which started before the switch, or a page which is about to go away
    const off =
      organizationId != null &&
      (await this.organizations()).some(
        ({ id, useSecretsManager }) => id === organizationId && useSecretsManager === false,
      );
    const synced = await this.lastSync();
    await this.checkUnlocked(userId);
    // Nothing is waited for between this and the request
    const since = organizationId == null ? undefined : this.switchingOff.get(organizationId);
    if (off || (since !== undefined && synced <= since)) {
      throw new SmSwitchedOffError(this.i18nService.t("smOffTitle"));
    }
    if (stillWanted?.() === false) {
      throw new Error("The request is not wanted anymore");
    }
    const request = this.apiService.send(method, path, body, false, hasResponse, null, (headers) =>
      headers.set("Authorization", `Bearer ${token}`),
    );
    if (organizationId != null) {
      this.pending.set(request, organizationId);
    }
    try {
      return await request;
    } finally {
      this.pending.delete(request);
    }
  }

  private async lastSync(): Promise<number> {
    return (await this.syncService.getLastSync())?.getTime() ?? 0;
  }

  /**
   * A 404 can mean that somebody else switched the Secrets Manager off meanwhile. It can also only mean that one thing is
   * gone, so this looks at the profile first: a sync after every 404 would load the page again, which asks again.
   */
  private async noticeSwitchedOff(): Promise<void> {
    this.lookingForSwitch ??= (async () => {
      try {
        const on = (await this.organizations()).filter(
          ({ useSecretsManager }) => useSecretsManager,
        );
        if (on.length === 0) {
          return;
        }
        const { organizations } = await this.request(undefined, "GET", "/accounts/profile");
        const off = organizations.filter((organization: any) => !organization.useSecretsManager);
        if (on.some(({ id }) => off.some((other: { id: string }) => other.id === id))) {
          await this.syncService.fullSync(true);
        }
      } catch {
        // The error of the request is the one to show
      } finally {
        this.lookingForSwitch = null;
      }
    })();
    await this.lookingForSwitch;
  }

  private async checkUnlocked(userId: UserId) {
    if (!(await isUnlocked(this.accountService, this.authService, userId))) {
      throw new SmLockedError();
    }
  }

  private async organizations() {
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
    return await firstValueFrom(this.organizationService.organizations$(userId));
  }

  private async inParts<T>(ids: T[], action: (part: T[]) => Promise<any>): Promise<any[]> {
    const responses = [];
    for (let start = 0; start < ids.length; start += MAX_IDS) {
      responses.push(await action(ids.slice(start, start + MAX_IDS)));
    }
    return responses;
  }

  private async deleteMany(organizationId: string, path: string, ids: string[]): Promise<void> {
    const responses = await this.inParts(ids, (part) =>
      this.send(organizationId, "POST", path, part),
    );
    if (responses.some(({ data }) => data.some(({ error }: any) => error))) {
      throw new Error(this.i18nService.t("smNotAllDeleted"));
    }
  }

  private toAccessRequest(access: SmProjectAccess[]) {
    return {
      projectGrantedPolicyRequests: access.map(({ projectId, write }) => ({
        grantedId: projectId,
        read: true,
        write,
      })),
    };
  }

  /** Goes with every value which is written. Without it, the server removes the date of the old value. */
  private async toExpiryRequest(value: string, key: OrgKey) {
    const date = certificateExpiry(value);
    return date && { expiryDate: await this.encrypt(date.toISOString().replace(".000", ""), key) };
  }

  private async toLinkRequest(link: SmLinkInput, key: OrgKey, saved?: SmSecretLink | null) {
    const { cipherId, field, fieldName, cipherRevisionDate, keptDifferent } = link;
    const encryptName = async (name: string) =>
      name === saved?.fieldName ? saved.encryptedFieldName : await this.encrypt(name, key);
    return {
      cipherId,
      field,
      fieldName: fieldName == null ? null : await encryptName(fieldName),
      cipherRevisionDate: cipherRevisionDate.toISOString(),
      ...(keptDifferent && { keptDifferent }),
    };
  }

  private async toLink(link: LinkResponse, key: OrgKey): Promise<SmSecretLink> {
    return {
      cipherId: link.cipherId,
      field: link.field,
      fieldName: link.fieldName == null ? null : await this.decrypt(link.fieldName, key),
      state: link.state,
      encryptedFieldName: link.fieldName,
      entryTouched: link.entryTouched,
      passwordDateKnown: link.passwordDateKnown,
      entryInTrash: link.entryInTrash,
      keptDifferent: link.keptDifferent,
      secretChangedDate: link.secretChangedDate,
      secretChangedByMachineAccountId: link.secretChangedByServiceAccountId,
      secretChangedByOrganizationUserId: link.secretChangedByOrganizationUserId,
    };
  }

  private async organizationKey(organizationId: string): Promise<OrgKey> {
    const keys = await firstValueFrom(
      this.accountService.activeAccount$.pipe(
        getUserId,
        switchMap((userId) => this.keyService.orgKeys$(userId)),
      ),
    );
    const key = keys?.[organizationId as OrganizationId];
    if (key == null) {
      throw new Error(this.i18nService.t("smMissingOrganizationKey"));
    }
    return key;
  }

  private async encrypt(text: string, key: OrgKey): Promise<string> {
    const encrypted = (await this.encryptService.encryptString(text, key)).encryptedString;
    if (encrypted == null) {
      throw new Error(this.i18nService.t("unexpectedError"));
    }
    return encrypted;
  }

  /** `null` when it is damaged or encrypted with another key, so that one such entry doesn't hide all others. */
  private async decrypt(encrypted: string, key: OrgKey): Promise<string | null> {
    try {
      return await this.encryptService.decryptString(new EncString(encrypted), key);
    } catch {
      return null;
    }
  }

  private displayName(name: string | null): string {
    return name == null ? this.i18nService.t("errorCannotDecrypt") : visibleText(name);
  }

  private async toEntries(organizationId: string, entries: EntryResponse[]): Promise<SmEntry[]> {
    // Otherwise it could end up in another organization when it is saved, or overwrite the change of somebody else
    if (entries.some((entry) => entry.organizationId !== organizationId || !entry.revisionDate)) {
      throw new Error(this.i18nService.t("unexpectedError"));
    }
    const key = await this.organizationKey(organizationId);
    return await Promise.all(
      entries.map(async ({ id, name, revisionDate }) => {
        const originalName = await this.decrypt(name, key);
        return {
          id,
          organizationId,
          name: this.displayName(originalName),
          originalName,
          revisionDate,
        };
      }),
    );
  }

  private async toSecrets(
    organizationId: string,
    secrets: SecretResponse[],
  ): Promise<SmSecretListItem[]> {
    const key = await this.organizationKey(organizationId);
    // Many secrets are in the same project
    const projectNames = new Map<string, Promise<string>>();
    for (const { projects } of secrets) {
      for (const { id, name } of projects) {
        if (!projectNames.has(id)) {
          projectNames.set(
            id,
            this.decrypt(name, key).then((name) => this.displayName(name)),
          );
        }
      }
    }
    const entries = await this.toEntries(
      organizationId,
      secrets.map((secret) => ({ ...secret, name: secret.key })),
    );
    return await Promise.all(
      entries.map(async (entry, index) => {
        const {
          projects: [project],
          creationDate,
          link,
          connected,
          write,
          expiryDate,
        } = secrets[index];
        return {
          ...entry,
          creationDate,
          link: link ? await this.toLink(link, key) : null,
          connected: connected === true || !!link,
          write: write === true,
          expiryDate: expiryDate ? parseExpiryDate(await this.decrypt(expiryDate, key)) : null,
          project: project
            ? { id: project.id, name: (await projectNames.get(project.id)) ?? "" }
            : null,
        };
      }),
    );
  }
}
