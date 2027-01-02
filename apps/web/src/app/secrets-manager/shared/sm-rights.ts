import { inject, Injectable } from "@angular/core";
import {
  combineLatest,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  Observable,
  skip,
  switchMap,
} from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { getById } from "@bitwarden/common/platform/misc";
import { SyncService } from "@bitwarden/common/platform/sync";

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

  /** Whether there is any project to create a secret in. Owners and Admins also create without a project. */
  mayCreateIn(projects: Writable[]): boolean {
    return this.admin || projects.some((project) => this.mayWrite(project));
  }
}

export function rightsOf(
  organization: { isAdmin?: boolean; useGroups?: boolean } | null | undefined,
): SmRights {
  // Owners and Admins of the organization
  return new SmRights(organization?.isAdmin === true, organization?.useGroups === true);
}

/** Until it is known who the user is: the least. */
export const NO_RIGHTS = new SmRights(false);

@Injectable({ providedIn: "root" })
export class SmRightsService {
  private readonly accountService = inject(AccountService);
  private readonly organizationService = inject(OrganizationService);
  private readonly syncService = inject(SyncService);

  rights$(organizationId: string): Observable<SmRights> {
    return this.accountService.activeAccount$.pipe(
      getUserId,
      switchMap((userId) => this.organizationService.organizations$(userId)),
      getById(organizationId),
      map(rightsOf),
      distinctUntilChanged((a, b) => a.manage === b.manage && a.groups === b.groups),
    );
  }

  /** Whether the organization switched the Secrets Manager off. */
  off$(organizationId: string): Observable<boolean> {
    return this.accountService.activeAccount$.pipe(
      getUserId,
      switchMap((userId) => this.organizationService.organizations$(userId)),
      getById(organizationId),
      map((organization) => organization?.useSecretsManager === false),
      distinctUntilChanged(),
    );
  }

  /**
   * Emits when what the user may see could have changed: other rights, or a sync. The server asks for a sync when the
   * access to projects changes, which the organization itself doesn't show.
   */
  changes$(organizationId: string): Observable<void> {
    // Nothing is loaded again for an organization which switched the Secrets Manager off
    return combineLatest([
      this.rights$(organizationId),
      this.syncService.activeUserLastSync$(),
      this.off$(organizationId),
    ]).pipe(
      filter(([, , off]) => !off),
      distinctUntilChanged(
        ([rights, synced], [other, otherSynced]) =>
          rights === other && synced?.getTime() === otherSynced?.getTime(),
      ),
      skip(1),
      map((): void => undefined),
    );
  }

  rights(organizationId: string): Promise<SmRights> {
    return firstValueFrom(this.rights$(organizationId));
  }
}
