import { inject, Injectable } from "@angular/core";

import { OrganizationUserApiService } from "@bitwarden/admin-console/common";

import { GroupApiService } from "../../admin-console/organizations/core/services/group/group-api.service";

import { SecretsManagerService } from "./secrets-manager.service";
import { visibleText } from "./visible-text";

export interface SmMemberNames {
  byMemberId: Map<string, string>;
  byUserId: Map<string, string>;
}

export interface SmPeopleNames {
  members: Map<string, string>;
  groups: Map<string, string>;
  /** What the server compares before it gives access: the email of a member, the name of a group. */
  expected: Map<string, string>;
}

/** The names for the ids in the event log and in the earlier values. */
@Injectable({ providedIn: "root" })
export class SmNamesService {
  private readonly organizationUserApiService = inject(OrganizationUserApiService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly groupApiService = inject(GroupApiService);

  /**
   * The names of members and groups come from official paths, which log the user out when they refuse. So first a path
   * of the Secrets Manager has to say that the user still is an Owner or Admin, since the profile can be behind.
   */
  private async ownerOrAdmin(organizationId: string): Promise<void> {
    await this.secretsManagerService.getMachineAccounts(organizationId);
  }

  async members(organizationId: string, stillWanted?: () => boolean): Promise<SmMemberNames> {
    await this.ownerOrAdmin(organizationId);
    if (stillWanted?.() === false) {
      throw new Error("The names are not wanted anymore");
    }
    const { data } = await this.organizationUserApiService.getAllMiniUserDetails(organizationId);
    const names = data.map(({ id, userId, name, email }) => ({
      id,
      userId,
      name: memberName(name, email),
    }));
    return {
      byMemberId: new Map(names.map(({ id, name }) => [id, name])),
      byUserId: new Map(names.map(({ userId, name }) => [userId, name])),
    };
  }

  /** Members and groups to choose from, by id. With the email, since names can be equal. */
  async people(
    organizationId: string,
    withGroups: boolean,
    stillWanted?: () => boolean,
  ): Promise<SmPeopleNames> {
    await this.ownerOrAdmin(organizationId);
    if (stillWanted?.() === false) {
      throw new Error("The names are not wanted anymore");
    }
    const [{ data }, groups] = await Promise.all([
      this.organizationUserApiService.getAllMiniUserDetails(organizationId),
      withGroups ? this.groupApiService.getAll(organizationId) : [],
    ]);
    return {
      members: new Map(data.map(({ id, name, email }) => [id, memberName(name, email)])),
      groups: new Map(groups.map(({ id, name }) => [id, visibleText(name)])),
      expected: new Map([
        ...data.map(({ id, email }): [string, string] => [id, email]),
        ...groups.map(({ id, name }): [string, string] => [id, name]),
      ]),
    };
  }

  async machineAccounts(organizationId: string): Promise<Map<string, string>> {
    return toNames(await this.secretsManagerService.getMachineAccounts(organizationId));
  }

  async projects(organizationId: string): Promise<Map<string, string>> {
    return toNames(await this.secretsManagerService.getProjects(organizationId));
  }

  /** Also those in the trash. */
  async secrets(organizationId: string): Promise<Map<string, string>> {
    const [secrets, trash] = await Promise.all([
      this.secretsManagerService.getSecrets(organizationId),
      this.secretsManagerService.getTrash(organizationId),
    ]);
    return toNames([...secrets, ...trash]);
  }
}

/** Members choose their name themselves, so the email says who it is. */
const memberName = (name: string | undefined, email: string) =>
  visibleText(name ? `${name} (${email})` : email);

const toNames = (entries: { id: string; name: string }[]) =>
  new Map(entries.map(({ id, name }) => [id, name]));
