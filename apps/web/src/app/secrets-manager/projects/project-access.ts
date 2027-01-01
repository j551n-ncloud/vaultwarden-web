import { computed, signal } from "@angular/core";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
// FIXME: remove `src` and fix import
// eslint-disable-next-line no-restricted-imports
import { SelectItemView } from "@bitwarden/components/src/multi-select/models/select-item-view";

import { SmPersonAccess, SmPersonRemoval } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmNamesService } from "../shared/sm-names.service";

type Names = Awaited<ReturnType<SmNamesService["people"]>>;

const namesOf = (names: Names, type: SmPersonAccess["type"]) =>
  type === "member" ? names.members : names.groups;

const NO_NAMES: Names = { members: new Map(), groups: new Map(), expected: new Map() };

/** The members and groups with access to one project, in the project dialog. Only for Owners and Admins. */
export class ProjectAccess {
  readonly loading = signal(true);
  readonly failed = signal(false);
  readonly access = signal<SmPersonAccess[]>([]);
  readonly changed = signal(false);
  /** Why the last save did nothing, as a text key. */
  readonly notice = signal<string | null>(null);
  private readonly names = signal<Names>(NO_NAMES);
  private version: string | undefined;
  /** The list of the server, for telling what was changed here. */
  private saved: SmPersonAccess[] = [];
  /** The name which was shown for each one who was removed here, by id. */
  private readonly removed = new Map<string, string>();

  readonly rows = computed(() =>
    this.access().map((item) => ({ ...item, name: namesOf(this.names(), item.type).get(item.id) })),
  );

  readonly choices = computed<SelectItemView[]>(() => {
    const used = new Set(this.access().map(({ id }) => id));
    const choices = (names: Map<string, string>, icon: string) =>
      [...names]
        .filter(([id]) => !used.has(id))
        .map(([id, name]) => ({ id, listName: name, labelName: name, icon }))
        .sort((a, b) => a.listName.localeCompare(b.listName));
    return [
      ...choices(this.names().groups, "bwi-users"),
      ...choices(this.names().members, "bwi-user"),
    ];
  });

  constructor(
    private readonly organizationId: string,
    /** `undefined` for a project which does not exist yet. */
    private projectId: string | undefined,
    private readonly withGroups: boolean,
    private readonly secretsManagerService: SecretsManagerService,
    private readonly smNamesService: SmNamesService,
    /** The dialog is gone, then nothing more is asked for or sent. */
    private readonly closed: () => boolean,
  ) {}

  /** Never throws: without it, the rest of the dialog still works. */
  async load(): Promise<void> {
    try {
      const { list, names } = await this.read();
      this.names.set(names);
      if (list) {
        this.access.set(list.access);
        this.saved = list.access;
        this.version = list.version;
      }
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    }
    this.loading.set(false);
  }

  add(items: SelectItemView[], write: boolean) {
    const { groups } = this.names();
    const used = new Set(this.access().map(({ id }) => id));
    this.change((access) => [
      ...access,
      ...items
        .filter(({ id }) => !used.has(id))
        .map(({ id }): SmPersonAccess => ({
          type: groups.has(id) ? "group" : "member",
          id,
          write,
        })),
    ]);
  }

  setWrite(id: string, write: boolean) {
    this.change((access) => access.map((item) => (item.id === id ? { ...item, write } : item)));
  }

  remove(id: string) {
    const name = this.names().expected.get(id);
    if (name !== undefined) {
      this.removed.set(id, name);
    }
    this.change((access) => access.filter((item) => item.id !== id));
  }

  /**
   * Reads again right before a save. `false` when something is not as it was shown, then the new state is shown and
   * nothing may be saved. Nothing to check without a change.
   */
  async stillShown(): Promise<boolean> {
    this.notice.set(null);
    if (!this.changed()) {
      return true;
    }
    const { list, names } = await this.read();
    if (list && list.version !== this.version) {
      this.conflict(list, names);
      return false;
    }
    const shown = this.names();
    // Those who are gone can't get access, and the server would refuse the whole list with them
    const gone = new Set(
      this.access()
        .filter(({ type, id }) => namesOf(shown, type).has(id) && !namesOf(names, type).has(id))
        .map(({ id }) => id),
    );
    if (gone.size > 0) {
      this.names.set(names);
      this.access.update((access) => access.filter(({ id }) => !gone.has(id)));
      this.notice.set("smPeopleRemoved");
      return false;
    }
    const renamed = this.access().some(
      ({ type, id }) => namesOf(names, type).get(id) !== namesOf(shown, type).get(id),
    );
    this.names.set(names);
    if (renamed) {
      this.notice.set("smPeopleNamesChanged");
    }
    return !renamed;
  }

  /** Replaces the access of the project. `false` when somebody else changed it meanwhile. */
  async save(projectId: string): Promise<boolean> {
    if (!this.changed()) {
      return true;
    }
    if (this.projectId == null) {
      await this.readNewProject(projectId);
    }
    const sent = this.access();
    try {
      this.version = await this.secretsManagerService.setPeopleAccess(
        this.organizationId,
        projectId,
        this.withExpectedNames(),
        this.version,
        () => !this.closed(),
        this.removals(),
      );
    } catch (error) {
      const conflict = error instanceof ErrorResponse && error.statusCode === 409;
      // A new project has nothing to show again, the user is told that nobody got access
      if (!conflict || this.projectId == null) {
        throw error;
      }
      await this.showConflict();
      return false;
    }
    // The dialog can stay open, then the next save compares with this, also for a project which was just created
    this.projectId = projectId;
    this.saved = sent;
    this.removed.clear();
    this.changed.set(false);
    return true;
  }

  /** Whether the list is the one of a project which exists. */
  get attached() {
    return this.projectId != null;
  }

  /**
   * The new project is there, but nothing of this list is saved to it. From now on it is the list of that project: when
   * the server has none, what was chosen stays for the next save, otherwise its list is shown.
   */
  async attach(projectId: string): Promise<void> {
    this.projectId = projectId;
    try {
      const { list, names } = await this.read();
      if (list!.access.length > 0) {
        this.conflict(list!, names);
        return;
      }
      this.names.set(names);
      this.version = list!.version;
      this.saved = [];
      this.removed.clear();
    } catch {
      // Without its version a save could replace what somebody else gave
      this.access.set([]);
      this.changed.set(false);
      this.failed.set(true);
    }
  }

  /** Those who lose their access with this save, with the name which was shown. Without a known name, not named. */
  private removals(): SmPersonRemoval[] {
    const kept = new Set(this.access().map(({ id }) => id));
    return this.saved.flatMap(({ type, id }) => {
      const expectedName = this.removed.get(id);
      return kept.has(id) || expectedName === undefined ? [] : [{ type, id, expectedName }];
    });
  }

  /** With the name which was shown for each one who gets something new. */
  private withExpectedNames(): SmPersonAccess[] {
    const { expected } = this.names();
    return this.access().map((item) => {
      const name = expected.get(item.id);
      const unchanged = this.saved.some(({ id, write }) => id === item.id && write === item.write);
      return unchanged || name === undefined ? item : { ...item, expectedName: name };
    });
  }

  /**
   * The first write of a new project gets the version of the empty list, so that it is refused when somebody else gives
   * access first. It throws when somebody already did.
   */
  private async readNewProject(projectId: string) {
    this.stopWhenClosed();
    const { access, version } = await this.secretsManagerService.getPeopleAccess(
      this.organizationId,
      projectId,
    );
    if (access.length > 0) {
      throw new Error("Somebody else gave access to the new project");
    }
    this.version = version;
  }

  private async showConflict() {
    try {
      const { list, names } = await this.read();
      this.conflict(list!, names);
    } catch {
      // The rows are out of date, so they must not look current
      this.access.set([]);
      this.changed.set(false);
      this.failed.set(true);
      this.notice.set("smPeopleConflictNotLoaded");
    }
  }

  private stopWhenClosed() {
    if (this.closed()) {
      throw new Error("The dialog was closed");
    }
  }

  private async read() {
    this.stopWhenClosed();
    // Refused to everybody but Owners and Admins, like the first request for the names
    const list =
      this.projectId == null
        ? null
        : await this.secretsManagerService.getPeopleAccess(this.organizationId, this.projectId);
    this.stopWhenClosed();
    const names = await this.smNamesService.people(
      this.organizationId,
      this.withGroups,
      () => !this.closed(),
    );
    return { list, names };
  }

  private conflict(list: { access: SmPersonAccess[]; version: string }, names: Names) {
    this.names.set(names);
    this.access.set(list.access);
    this.saved = list.access;
    this.removed.clear();
    this.version = list.version;
    this.changed.set(false);
    this.notice.set("smPeopleAccessChanged");
  }

  private change(change: (access: SmPersonAccess[]) => SmPersonAccess[]) {
    this.access.update(change);
    this.changed.set(true);
    this.notice.set(null);
  }
}
