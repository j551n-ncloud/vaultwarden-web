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

import { certificateExpiry, parseExpiryDate } from "./certificate-expiry";
import {
  SmAccessToken,
  SmEntry,
  SmLinkInput,
  SmMachineAccount,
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

/** The organization of the paths which name it, but not of the switch itself. */
const ORGANIZATION_PATH =
  /^\/(?:organizations\/([^/]+)\/(?!secrets-manager$)|secrets\/([^/]+)\/trash)/;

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
  /** Switched off here, before the organization shows it. */
  private readonly switchingOff = new Set<string>();
  private readonly pending = new Set<Promise<unknown>>();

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
    if (enabled) {
      this.switchingOff.delete(organizationId);
      await this.send("PUT", path, { enabled });
    } else {
      // Nothing new is sent from here on, and what is on its way is answered before the switch
      this.switchingOff.add(organizationId);
      try {
        await Promise.allSettled([...this.pending]);
        await this.send("PUT", path, { enabled });
      } catch (error) {
        this.switchingOff.delete(organizationId);
        throw error;
      }
    }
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
    const { data } = await this.send("GET", `/organizations/${organizationId}/projects`);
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
    await this.send("PUT", `/projects/${project.id}`, body, true, stillWanted);
    this.projectsChanged$.next();
  }

  async deleteProjects(ids: string[]): Promise<void> {
    try {
      await this.deleteMany("/projects/delete", ids);
    } finally {
      this.projectsChanged$.next();
    }
  }

  // Access of members and groups. Only for Owners and Admins

  async getPeopleAccess(projectId: string): Promise<SmPeopleAccessList> {
    const response = await this.send("GET", `/projects/${projectId}/granted-policies`);
    return {
      version: response.accessVersion,
      access: [
        ...response.userGrantedPolicies.map(
          ({ organizationUserId, write }: any): SmPersonAccess => ({
            type: "member",
            id: organizationUserId,
            write,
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
      "GET",
      projectId ? `/projects/${projectId}/secrets` : `/organizations/${organizationId}/secrets`,
      null,
      true,
      undefined,
      organizationId,
    );
    return await this.toSecrets(organizationId, secrets);
  }

  /** This is logged as access to the secret. */
  async getSecret(organizationId: string, id: string): Promise<SmSecret> {
    const response: SecretResponse = await this.send(
      "GET",
      `/secrets/${id}`,
      null,
      true,
      undefined,
      organizationId,
    );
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
    await this.send("POST", `/organizations/${organizationId}/secrets`, body, true, stillWanted);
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
    await this.send("PUT", `/secrets/${secret.id}`, body, true, stillWanted, secret.organizationId);
  }

  /** Into the trash. */
  async deleteSecrets(ids: string[]): Promise<void> {
    await this.deleteMany("/secrets/delete", ids);
  }

  /** The values the secret had before, newest first. */
  async getSecretVersions(secret: SmSecretListItem): Promise<SmSecretVersion[]> {
    const key = await this.organizationKey(secret.organizationId);
    const { data } = await this.send("GET", `/secrets/${secret.id}/versions`);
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
    await this.send("PUT", `/secrets/${secret.id}/versions/restore`, body, true, stillWanted);
  }

  // Trash

  async getTrash(organizationId: string): Promise<SmSecretListItem[]> {
    const { secrets } = await this.send("GET", `/secrets/${organizationId}/trash`);
    return await this.toSecrets(organizationId, secrets);
  }

  async restoreSecrets(organizationId: string, ids: string[]): Promise<void> {
    await this.inParts(ids, (part) =>
      this.send("POST", `/secrets/${organizationId}/trash/restore`, part, false),
    );
  }

  /**
   * For good, with their earlier values. Not when one of them was restored, changed and deleted again since the list was
   * loaded: then somebody would lose a value which nobody wanted to delete here.
   */
  async deleteSecretsPermanently(
    organizationId: string,
    secrets: SmSecretListItem[],
  ): Promise<void> {
    const response = await this.send("GET", `/secrets/${organizationId}/trash`);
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
          await this.send("POST", `/secrets/${organizationId}/trash/empty`, part, false);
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
    const { data } = await this.send("GET", `/organizations/${organizationId}/service-accounts`);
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
    await this.send("POST", path, body, true, stillWanted);
  }

  async renameMachineAccount(
    account: SmMachineAccount,
    name: string,
    stillWanted?: StillWanted,
  ): Promise<void> {
    const key = await this.organizationKey(account.organizationId);
    const body = { name: await this.encrypt(name, key) };
    await this.send("PUT", `/service-accounts/${account.id}`, body, true, stillWanted);
  }

  async deleteMachineAccounts(ids: string[]): Promise<void> {
    await this.deleteMany("/service-accounts/delete", ids);
  }

  async getProjectAccess(account: SmMachineAccount): Promise<SmProjectAccessList> {
    const response = await this.send("GET", `/service-accounts/${account.id}/granted-policies`);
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
    const { data } = await this.send("GET", `/service-accounts/${account.id}/access-tokens`);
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
    const response = await this.send("GET", `/organizations/${organizationId}/sm-events?${query}`);
    return new ListResponse(response, EventResponse);
  }

  // Helpers

  /**
   * Sends with the access token of the user, but not as a request of the user: for such a request
   * the API service logs the user out of the whole vault at a 401 or 403. From the Secrets Manager
   * that answer only says that it is not available, for example behind a proxy which refuses its
   * paths, and it must not end the session of the password manager.
   */
  private async send(
    method: "GET" | "POST" | "PUT",
    path: string,
    body: unknown = null,
    hasResponse = true,
    stillWanted?: StillWanted,
    organizationId = ORGANIZATION_PATH.exec(path)?.slice(1).find(Boolean),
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
    await this.checkUnlocked(userId);
    // Nothing is waited for between this and the request
    if (off || (organizationId != null && this.switchingOff.has(organizationId))) {
      throw new SmSwitchedOffError(this.i18nService.t("smOffTitle"));
    }
    if (stillWanted?.() === false) {
      throw new Error("The write is not wanted anymore");
    }
    const request = this.apiService.send(method, path, body, false, hasResponse, null, (headers) =>
      headers.set("Authorization", `Bearer ${token}`),
    );
    // Not the switch itself, which waits for the others
    if (!path.endsWith("/secrets-manager")) {
      this.pending.add(request);
    }
    try {
      return await request;
    } catch (error) {
      if (error instanceof ErrorResponse && error.statusCode === 404) {
        await this.noticeSwitchedOff();
      }
      throw error;
    } finally {
      this.pending.delete(request);
    }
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
        const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
        await this.checkUnlocked(userId);
        const { organizations } = await this.apiService.getProfile();
        const off = organizations.filter(({ useSecretsManager }) => !useSecretsManager);
        if (on.some(({ id }) => off.some((other) => other.id === id))) {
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

  private async deleteMany(path: string, ids: string[]): Promise<void> {
    const responses = await this.inParts(ids, (part) => this.send("POST", path, part));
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
