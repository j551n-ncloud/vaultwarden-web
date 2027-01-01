import { inject, Injectable } from "@angular/core";

import { OrganizationUserApiService } from "@bitwarden/admin-console/common";

import { GroupApiService } from "../../admin-console/organizations/core/services/group/group-api.service";

import { SecretsManagerService } from "./secrets-manager.service";
import { visibleText } from "./visible-text";

export interface SmMemberNames {
  byMemberId: Map<string, string>;
  byUserId: Map<string, string>;
}

/** The names for the ids in the event log and in the earlier values. */
@Injectable({ providedIn: "root" })
export class SmNamesService {
  private readonly organizationUserApiService = inject(OrganizationUserApiService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly groupApiService = inject(GroupApiService);

  async members(organizationId: string): Promise<SmMemberNames> {
    const { data } = await this.organizationUserApiService.getAllMiniUserDetails(organizationId);
    const names = data.map(({ id, userId, name, email }) => ({
      id,
      userId,
      name: visibleText(name || email),
    }));
    return {
      byMemberId: new Map(names.map(({ id, name }) => [id, name])),
      byUserId: new Map(names.map(({ userId, name }) => [userId, name])),
    };
  }

  /**
   * Members and groups to choose from, by id. With the email, since names can be equal. Only for Owners and Admins:
   * these are official paths, which log anybody else out.
   */
  async people(
    organizationId: string,
    withGroups: boolean,
  ): Promise<{ members: Map<string, string>; groups: Map<string, string> }> {
    const [{ data }, groups] = await Promise.all([
      this.organizationUserApiService.getAllMiniUserDetails(organizationId),
      withGroups ? this.groupApiService.getAll(organizationId) : [],
    ]);
    return {
      members: new Map(
        data.map(({ id, name, email }) => [id, visibleText(name ? `${name} (${email})` : email)]),
      ),
      groups: new Map(groups.map(({ id, name }) => [id, visibleText(name)])),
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

const toNames = (entries: { id: string; name: string }[]) =>
  new Map(entries.map(({ id, name }) => [id, name]));
