import { inject, Injectable } from "@angular/core";
import { distinctUntilChanged, firstValueFrom, map, Observable, switchMap } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { getById } from "@bitwarden/common/platform/misc";

/** A project or secret, as far as it matters for what may be done with it. */
interface Writable {
  write?: boolean;
  connected?: boolean;
  link?: unknown;
}

/**
 * The one answer to what the user may do in the Secrets Manager of an organization. It only decides what is shown, the
 * server checks everything itself.
 */
export class SmRights {
  constructor(
    private readonly admin: boolean,
    /** The organization has groups. */
    readonly groups = false,
  ) {}

  /** Projects and who has access, machine accounts, the event log, deleting for good, secrets without a project. */
  get manage() {
    return this.admin;
  }

  /** Anything between secrets and vault entries: choosing from the vault, sync, connect and disconnect. */
  get connect() {
    return this.admin;
  }

  /** Change a secret, or create secrets in a project. Members only change what is not connected to a vault entry. */
  mayWrite(item: Writable | null | undefined): boolean {
    return this.admin || (item?.write === true && !item.connected && !item.link);
  }
}

/** Until it is known who the user is: the least. */
export const NO_RIGHTS = new SmRights(false);

@Injectable({ providedIn: "root" })
export class SmRightsService {
  private readonly accountService = inject(AccountService);
  private readonly organizationService = inject(OrganizationService);

  rights$(organizationId: string): Observable<SmRights> {
    return this.accountService.activeAccount$.pipe(
      getUserId,
      switchMap((userId) => this.organizationService.organizations$(userId)),
      getById(organizationId),
      // Owners and Admins of the organization
      map((organization) => [organization?.isAdmin === true, organization?.useGroups === true]),
      distinctUntilChanged(([admin, groups], other) => admin === other[0] && groups === other[1]),
      map(([admin, groups]) => new SmRights(admin, groups)),
    );
  }

  rights(organizationId: string): Promise<SmRights> {
    return firstValueFrom(this.rights$(organizationId));
  }
}
