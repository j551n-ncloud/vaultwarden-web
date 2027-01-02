import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { FormBuilder, FormControl, Validators } from "@angular/forms";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SharedModule } from "../../shared";
import { confirmFor } from "../shared/confirm-dialog.component";
import { guardDialog } from "../shared/dialog-guard";
import { notBlank } from "../shared/not-blank";
import { findParent, isInside, joinName, splitName } from "../shared/project-nesting";
import { SmMachineAccount, SmProject, SmProjectAccess } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { smDialog } from "../shared/sm-dialogs";
import { SmNamesService } from "../shared/sm-names.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";
import { visibleText } from "../shared/visible-text";

import { ProjectAccess } from "./project-access";

export const ProjectTab = Object.freeze({ Info: 0, Access: 1 } as const);

export interface ProjectDialogData {
  organizationId: string;
  /** Without it, the dialog creates a project. */
  project?: SmProject;
}

interface AccountAccess {
  account: SmMachineAccount;
  access: SmProjectAccess[];
}

/** The projects and who has access to them, as they were when they were read. */
interface Lists {
  projects: SmProject[];
  accounts: AccountAccess[];
  /** Their access could not be read, so they get none. */
  unchecked: SmMachineAccount[];
}

/** A machine account with the permission which was shown, or asked about. */
interface Recipient {
  account: SmMachineAccount;
  write: boolean;
}

/** The project which gets the access of its parent, and both names as they have to be. */
interface Inheritance {
  projectId: string;
  name: string;
  parentId: string;
  parentName: string | null;
}

/** A machine account which did not get access, and the text key which says why. */
interface NotGiven {
  account: SmMachineAccount;
  reason: string;
}

/** Something is not as it was shown. */
class Difference extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface Outcome {
  /** Machine accounts which did not get access. */
  failed: SmMachineAccount[];
  /** Set when a difference stopped it: the dialog stays and names these. */
  stopped?: NotGiven[];
  /** The project as it is saved now. */
  saved?: { id: string; name: string };
  unchecked: SmMachineAccount[];
  /** The text which says why nobody got access. */
  skipped?: "smAccessNotLoaded" | "smAccessParentChanged";
  /** The new project is there, but members and groups did not get access. */
  peopleFailed?: boolean;
}

const NOTHING_LEFT: Outcome = Object.freeze({ failed: [], unchecked: [] });

const withAccessTo = (accounts: AccountAccess[], projectId: string) =>
  accounts.flatMap(({ account, access }) => {
    const item = access.find((item) => item.projectId === projectId);
    return item ? [{ account, write: item.write }] : [];
  });

/** Who a new project of this name gets access from. */
const recipientsOf = (lists: Lists, name: string) => {
  const parent = findParent(name, lists.projects);
  return { parent, recipients: parent ? withAccessTo(lists.accounts, parent.id) : [] };
};

const sameRecipients = (a: Recipient[], b: Recipient[]) =>
  a.length === b.length &&
  a.every(({ account, write }) =>
    b.some(
      (other) =>
        other.account.id === account.id &&
        other.account.originalName === account.originalName &&
        other.write === write,
    ),
  );

@Component({
  selector: "app-sm-project-dialog",
  templateUrl: "project-dialog.component.html",
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProjectDialogComponent {
  protected readonly data = inject<ProjectDialogData>(DIALOG_DATA);
  private readonly dialogRef = inject<DialogRef<boolean>>(DialogRef);
  private readonly dialogService = inject(DialogService);
  private readonly i18nService = inject(I18nService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly smNamesService = inject(SmNamesService);
  private readonly smRightsService = inject(SmRightsService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: [this.data.project?.originalName ?? "", [Validators.required, notBlank]],
    /** The project this one is put inside, by id. Its name and "/" go in front of the name. */
    parent: null as string | null,
  });
  /** Only for the members and groups which are added next. */
  protected readonly newWrite = new FormControl(false, { nonNullable: true });
  /** The project as the dialog shows it, which somebody else can rename while the dialog is open. */
  protected readonly current = signal(this.data.project);
  /** What both fields said when the name was split, so that an unchanged name stays exactly as it is. */
  private readonly split = signal({
    name: this.data.project?.originalName ?? "",
    parent: null as string | null,
  });

  private readonly name = toSignal(this.form.controls.name.valueChanges, {
    initialValue: this.form.controls.name.value,
  });
  private readonly parentId = toSignal(this.form.controls.parent.valueChanges, {
    initialValue: this.form.controls.parent.value,
  });
  protected readonly tab = signal<number>(ProjectTab.Info);
  protected readonly rights = signal<SmRights | null>(null);
  protected readonly people = signal<ProjectAccess | null>(null);
  protected readonly parentChanged = signal(false);
  protected readonly notGiven = signal<NotGiven[]>([]);
  /** Why the last save stopped, as a text key. */
  protected readonly notice = signal<string | null>(null);
  /** An existing project is only shown once its name could be split. */
  protected readonly splitting = computed(
    () => this.data.project != null && this.preview() == null && !this.loadFailed(),
  );
  /** The projects this one can be put inside: not itself, and none which is inside it. */
  protected readonly parents = computed(() => {
    const projects = this.preview()?.projects ?? [];
    const project = this.current();
    const own = projects.find(({ id }) => id === project?.id) ?? project;
    const compare = this.i18nService.collator?.compare;
    return projects
      .filter(
        ({ id, originalName }) =>
          // Nothing can be inside a name which is only slashes
          originalName != null &&
          /[^/]/.test(originalName) &&
          id !== project?.id &&
          !(own && isInside(originalName, own.originalName)),
      )
      .sort((a, b) => compare?.(a.name, b.name) ?? 0);
  });
  /** What the dialog shows. Saving reads again, and may only take away from it. */
  private readonly preview = signal<Lists | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly listChanged = signal(false);
  protected readonly unchecked = computed(() => this.preview()?.unchecked ?? []);
  /** The machine accounts which a new project with this name takes over from its parent. */
  protected readonly inheriting = computed(() => {
    const lists = this.preview();
    if (this.current() || lists == null) {
      return [];
    }
    return recipientsOf(lists, this.fullName(this.name(), this.parentId())).recipients;
  });

  protected readonly guard = guardDialog(
    this.data.organizationId,
    () => this.form.dirty || this.people()?.changed() === true,
  );

  /** Also without asking, like when the vault locks. */
  private readonly closed = signal(false);
  private readonly loaded: Promise<void>;
  /** The machine accounts which were visible, the last time the tab with them was shown. */
  private readonly seen = signal<Recipient[]>([]);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.closed.set(true));
    const { project } = this.data;
    if (project && project.originalName == null) {
      // A damaged name stays as it is unless a new one is typed in
      const { name } = this.form.controls;
      name.setValidators((control) => (control.value === "" ? null : notBlank(control)));
      name.updateValueAndValidity();
    }
    this.loaded = this.load();
  }

  protected selectTab(tab: number) {
    this.noteSeen();
    this.tab.set(tab);
  }

  /** The names of the machine accounts are only on the first tab. */
  private noteSeen() {
    if (this.tab() === ProjectTab.Info && this.preview() != null) {
      this.seen.set(this.inheriting());
    }
  }

  /** The name which gets saved. */
  private fullName(name: string, parentId: string | null): string {
    const project = this.current();
    if (project && name === this.split().name && parentId === this.split().parent) {
      return project.originalName ?? "";
    }
    // A damaged name stays, also with a parent picked
    if (name === "") {
      return project?.originalName ?? "";
    }
    const parent = this.preview()?.projects.find(({ id }) => id === parentId);
    return joinName(parent?.originalName ?? null, name);
  }

  /** Splits the name of an existing project into the two fields, unless something was typed already. */
  private splitFields(projects: SmProject[]) {
    const project = this.current();
    const { name, parent } = this.form.getRawValue();
    if (project == null || name !== this.split().name || parent != null) {
      return;
    }
    const parts = splitName(
      project.originalName ?? "",
      projects.filter(({ id }) => id !== project.id),
    );
    this.split.set({ name: parts.rest, parent: parts.parent?.id ?? null });
    this.form.setValue(this.split());
  }

  private async load() {
    const { organizationId, project } = this.data;
    const rights = await this.smRightsService.rights(organizationId);
    this.rights.set(rights);
    const people = rights.manage
      ? new ProjectAccess(
          organizationId,
          project?.id,
          rights.groups,
          this.secretsManagerService,
          this.smNamesService,
          () => this.closed(),
        )
      : null;
    this.people.set(people);
    // The dialog is only for Owners and Admins
    if (!rights.manage) {
      await this.dialogRef.close();
      return;
    }
    try {
      const lists = await this.readLists();
      this.preview.set(lists);
      const fresh = lists.projects.find(({ id }) => id === project?.id);
      if (fresh && fresh.originalName !== project?.originalName) {
        this.adopt(fresh);
      }
      this.splitFields(lists.projects);
    } catch (error) {
      if (!this.closed()) {
        this.loadFailed.set(true);
        this.validationService.showError(error);
      }
    }
    // After the other lists, so that their errors are shown by themselves. It reports its own
    if (!this.closed()) {
      await people?.load();
    }
  }

  private async readLists(): Promise<Lists> {
    const { organizationId } = this.data;
    const [projects, accounts] = await Promise.all([
      this.secretsManagerService.getProjects(organizationId),
      this.secretsManagerService.getMachineAccounts(organizationId),
    ]);
    const lists: Lists = { projects, accounts: [], unchecked: [] };
    if (this.closed()) {
      return lists;
    }
    const compare = this.i18nService.collator?.compare;
    accounts.sort((a, b) => compare?.(a.name, b.name) ?? 0);
    const results = await Promise.all(
      accounts.map(async (account) => {
        try {
          const { access } = await this.secretsManagerService.getProjectAccess(account);
          return { account, access };
        } catch {
          return { account, access: null };
        }
      }),
    );
    for (const { account, access } of results) {
      if (access) {
        lists.accounts.push({ account, access });
      } else {
        lists.unchecked.push(account);
      }
    }
    return lists;
  }

  /** `null` when nobody may get access because of it: names which were never shown can't count. */
  private async readAgain(): Promise<Lists | null> {
    if (this.loadFailed()) {
      return null;
    }
    try {
      return await this.readLists();
    } catch {
      return null;
    }
  }

  protected readonly submit = async () => {
    this.form.markAllAsTouched();
    if (this.guard.saving()) {
      return;
    }
    if (this.form.invalid) {
      this.selectTab(ProjectTab.Info);
      return;
    }
    // What the dialog shows now, when the button is pressed
    const project = this.current();
    const typed = this.form.getRawValue();
    const early = this.preview() == null && !this.loadFailed();
    this.noteSeen();
    const shown = this.seen();
    this.listChanged.set(false);
    this.parentChanged.set(false);
    this.notice.set(null);
    this.notGiven.set([]);
    let outcome: Outcome | undefined;
    // Waiting happens in here, so that the dialog can't be cancelled meanwhile
    await this.guard.save(async () => {
      try {
        await this.loaded;
        if (this.closed() || !this.rights()?.manage) {
          return;
        }
        // An early save of an existing project used the field as it was, before it was split
        const name =
          early && project && typed.parent == null && typed.name === project.originalName
            ? typed.name
            : this.fullName(typed.name, typed.parent);
        const onlySlashes = typed.name !== "" && !/[^/\s]/.test(typed.name);
        if (typed.parent != null && onlySlashes && name !== project?.originalName) {
          this.stop("smNameOnlySlashes");
          return;
        }
        outcome = project ? await this.update(project, name) : await this.create(name, shown);
        if (outcome && !this.closed() && this.stays(outcome)) {
          await this.showState(outcome);
        }
      } catch (error) {
        // Nothing to tell anybody once the dialog is gone
        if (!this.closed()) {
          throw error;
        }
      }
    });
    if (outcome == null || this.closed()) {
      return;
    }
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(project ? "projectSaved" : "projectCreated"),
    });
    if (outcome.peopleFailed) {
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("smPeopleAccessNotGiven"),
      });
    }
    if (outcome.skipped) {
      this.toastService.showToast({
        variant: "warning",
        message: this.i18nService.t(outcome.skipped),
      });
    }
    // One line each, names can contain commas
    if (outcome.unchecked.length > 0) {
      this.toastService.showToast({
        variant: "warning",
        message: [
          this.i18nService.t("smAccessNotChecked"),
          ...outcome.unchecked.map((a) => a.name),
        ],
      });
    }
    if (outcome.failed.length > 0) {
      this.toastService.showToast({
        variant: "error",
        message: [this.i18nService.t("smAccessNotGiven"), ...outcome.failed.map((a) => a.name)],
      });
    }
    if (!this.stays(outcome)) {
      await this.dialogRef.close(true);
    }
  };

  /** Whether something of the save is missing which the dialog has to show. */
  private stays({ peopleFailed, stopped }: Outcome): boolean {
    return peopleFailed === true || stopped != null;
  }

  /** From here on the dialog edits the saved project, so that saving again does not create it twice. */
  private async showState({ saved, stopped, peopleFailed }: Outcome) {
    const { id, name } = saved!;
    this.current.set({
      ...this.current(),
      id,
      organizationId: this.data.organizationId,
      name: visibleText(name),
      originalName: name,
    } as SmProject);
    // What the fields say stands for this name
    this.split.set(this.form.getRawValue());
    this.form.markAsPristine();
    this.notGiven.set(stopped ?? []);
    const lists = await this.readAgain();
    if (this.closed()) {
      return;
    }
    if (lists) {
      this.preview.set(lists);
    }
    // Also when there was nothing to save, so that the next save knows that the project exists
    if (this.people()?.attached === false) {
      await this.people()!.attach(id);
    }
    if (peopleFailed) {
      this.notice.set("smPeopleNotSaved");
    }
    this.tab.set(peopleFailed ? ProjectTab.Access : ProjectTab.Info);
  }

  private stop(notice: string) {
    this.notice.set(notice);
    this.tab.set(ProjectTab.Info);
  }

  /** Shows the project under its new name. What was typed stays. */
  private adopt(project: SmProject) {
    const { name, parent } = this.form.getRawValue();
    const untouched = name === this.split().name && parent === this.split().parent;
    this.current.set(project);
    this.split.set({ name: project.originalName ?? "", parent: null });
    if (untouched) {
      this.form.setValue(this.split());
      this.splitFields(this.preview()?.projects ?? []);
    }
  }

  private show(projects: SmProject[], lists: Lists | null) {
    this.preview.update((shown) => lists ?? { accounts: [], unchecked: [], ...shown, projects });
  }

  /** Whether the project still has the name which was shown when the button was pressed. */
  private projectAsShown(shown: SmProject, projects: SmProject[], lists: Lists | null): boolean {
    const fresh = projects.find(({ id }) => id === shown.id);
    if (fresh == null) {
      this.stop("smProjectGone");
      return false;
    }
    if (fresh.originalName === shown.originalName) {
      return true;
    }
    this.show(projects, lists);
    this.adopt(fresh);
    this.stop("smProjectRenamed");
    return false;
  }

  /**
   * Whether the project picked to put this one inside still has the name which was shown, and is not inside this one.
   * Otherwise the new names are shown and nothing is saved.
   */
  private parentAsShown(projects: SmProject[], lists: Lists | null): boolean {
    const parentId = this.form.getRawValue().parent;
    if (parentId == null) {
      return true;
    }
    const nameIn = (projects: SmProject[]) =>
      projects.find(({ id }) => id === parentId)?.originalName;
    const fresh = nameIn(projects);
    const project = this.current();
    const inside =
      project != null && (parentId === project.id || isInside(fresh ?? null, project.originalName));
    if (fresh === nameIn(this.preview()?.projects ?? []) && !inside) {
      return true;
    }
    this.show(projects, lists);
    // The fields have to be composed from what is shown from now on
    if (project) {
      this.split.set({ name: project.originalName ?? "", parent: null });
    }
    if (fresh == null || inside) {
      this.form.controls.parent.setValue(null);
    }
    this.parentChanged.set(true);
    this.tab.set(ProjectTab.Info);
    return false;
  }

  private async peopleAsShown(): Promise<boolean> {
    const people = this.people();
    const shown = people == null || (await people.stillShown());
    if (!shown) {
      this.tab.set(ProjectTab.Access);
    }
    return shown && !this.closed();
  }

  /** `false` when somebody else changed the access meanwhile. */
  private async savePeople(projectId: string): Promise<boolean> {
    const saved = (await this.people()?.save(projectId)) ?? true;
    if (!saved) {
      this.tab.set(ProjectTab.Access);
    }
    return saved;
  }

  /** `undefined` when nothing was saved. */
  private async create(name: string, shown: Recipient[]): Promise<Outcome | undefined> {
    const { organizationId } = this.data;
    const lists = await this.readAgain();
    if (this.closed()) {
      return;
    }
    if (this.form.getRawValue().parent != null) {
      const projects =
        lists?.projects ?? (await this.secretsManagerService.getProjects(organizationId));
      if (this.closed() || !this.parentAsShown(projects, lists)) {
        return;
      }
    }
    const fresh = lists && recipientsOf(lists, name);
    if (lists && !sameRecipients(shown, fresh.recipients)) {
      // Nobody gets access who was not shown, so the new list has to be saved again
      this.preview.set(lists);
      this.listChanged.set(true);
      this.tab.set(ProjectTab.Info);
      return;
    }
    if (!(await this.peopleAsShown())) {
      return;
    }
    const id = await this.secretsManagerService.createProject(
      organizationId,
      name,
      () => !this.closed(),
    );
    if (this.closed()) {
      return;
    }
    let peopleFailed = false;
    try {
      await this.people()?.save(id);
    } catch {
      peopleFailed = true;
    }
    if (this.closed()) {
      return;
    }
    const saved = { id, name };
    if (lists == null) {
      return { failed: [], unchecked: [], skipped: "smAccessNotLoaded", peopleFailed, saved };
    }
    const { parent, recipients } = fresh;
    if (parent == null) {
      return { ...NOTHING_LEFT, peopleFailed, saved };
    }
    return {
      ...(await this.inherit(recipients, {
        projectId: id,
        name,
        parentId: parent.id,
        parentName: parent.originalName,
      })),
      unchecked: lists.unchecked,
      peopleFailed,
      saved,
    };
  }

  /** Saves an existing project. `undefined` when the dialog has to stay. */
  private async update(project: SmProject, name: string): Promise<Outcome | undefined> {
    const rename = name !== (project.originalName ?? "");
    const accessChanged = this.people()?.changed() === true;
    if (!rename && !accessChanged) {
      return NOTHING_LEFT;
    }
    const lists = rename ? await this.readAgain() : null;
    if (this.closed()) {
      return;
    }
    const projects =
      lists?.projects ?? (await this.secretsManagerService.getProjects(this.data.organizationId));
    if (this.closed() || !this.projectAsShown(project, projects, lists)) {
      return;
    }
    if (rename) {
      if (!this.parentAsShown(projects, lists)) {
        return;
      }
      // Also when it was typed with a "/" instead of picked
      if (isInside(name, project.originalName)) {
        this.stop("smNestedInItself");
        return;
      }
    }
    // The access first: when it was changed meanwhile, nothing at all is saved
    if (!(await this.peopleAsShown()) || !(await this.savePeople(project.id)) || this.closed()) {
      return;
    }
    if (!rename) {
      return NOTHING_LEFT;
    }
    try {
      await this.secretsManagerService.renameProject(project, name, () => !this.closed());
    } catch (error) {
      if (!accessChanged || this.closed()) {
        throw error;
      }
      this.stop("smAccessSavedNotRenamed");
      this.validationService.showError(error);
      return;
    }
    if (lists == null) {
      return { failed: [], unchecked: [], skipped: "smAccessNotLoaded" };
    }
    return await this.inheritAfterRename(project, name, lists);
  }

  /** Rule 3: a rename which gives another parent asks about the machine accounts of that one. */
  private async inheritAfterRename(
    project: SmProject,
    name: string,
    lists: Lists,
  ): Promise<Outcome> {
    const others = lists.projects.filter(({ id }) => id !== project.id);
    const parent = findParent(name, others);
    if (parent == null || parent.id === findParent(project.originalName, others)?.id) {
      return NOTHING_LEFT;
    }
    const done: Outcome = { failed: [], unchecked: lists.unchecked };
    const asked = this.missing(lists.accounts, parent.id, project.id);
    if (asked.length === 0 || this.closed()) {
      return done;
    }
    const confirmed = await confirmFor(this.dialogService, {
      titleKey: "smInheritAccessTitle",
      textKey: "smInheritAccessDesc",
      acceptKey: "smGiveAccess",
      entries: asked.map(({ account }) => account),
    });
    if (!confirmed || this.closed()) {
      return done;
    }

    // The question may have been open for long
    const fresh = await this.readAgain();
    if (fresh == null) {
      return { failed: [], unchecked: [], skipped: "smAccessNotLoaded" };
    }
    const renamed = fresh.projects.find(({ id }) => id === project.id);
    const freshParent = findParent(
      name,
      fresh.projects.filter(({ id }) => id !== project.id),
    );
    const saved = { id: project.id, name };
    // The yes was about this name inside this parent
    if (
      renamed?.originalName !== name ||
      freshParent?.id !== parent.id ||
      freshParent.originalName !== parent.originalName
    ) {
      const stopped = asked.map(({ account }) => ({ account, reason: "smWhyProjectChanged" }));
      return { failed: [], unchecked: [], skipped: "smAccessParentChanged", stopped, saved };
    }
    // Also those who lost the parent meanwhile, so that they are named
    return {
      ...(await this.inherit(asked, {
        projectId: project.id,
        name,
        parentId: parent.id,
        parentName: parent.originalName,
      })),
      unchecked: fresh.unchecked,
      saved,
    };
  }

  /** The machine accounts which have the parent but not the project. */
  private missing(accounts: AccountAccess[], parentId: string, projectId: string) {
    const has = new Set(withAccessTo(accounts, projectId).map(({ account }) => account.id));
    return withAccessTo(accounts, parentId).filter(({ account }) => !has.has(account.id));
  }

  /**
   * One after the other. Returns the machine accounts which did not get access, and when something is not as it was
   * shown, none after that one is tried.
   */
  private async inherit(recipients: Recipient[], to: Inheritance) {
    const failed: SmMachineAccount[] = [];
    const reasons: NotGiven[] = [];
    let stop = false;
    for (const recipient of recipients) {
      const { account } = recipient;
      if (this.closed()) {
        break;
      }
      if (stop) {
        failed.push(account);
        reasons.push({ account, reason: "smWhyStopped" });
        continue;
      }
      try {
        try {
          await this.addAccess(recipient, to);
        } catch (error) {
          if (!(error instanceof ErrorResponse && error.statusCode === 409)) {
            throw error;
          }
          await this.addAccess(recipient, to);
        }
      } catch (error) {
        stop = error instanceof Difference;
        failed.push(account);
        reasons.push({
          account,
          reason: error instanceof Difference ? error.reason : "smWhyFailed",
        });
      }
    }
    return { failed, ...(stop && { stopped: reasons }) };
  }

  /**
   * Reads the access again, so that nothing else changes, and the names: throws a `Difference` when the account, the
   * project or its parent is not called as it was shown, or the account lost the parent.
   */
  private async addAccess({ account, write }: Recipient, to: Inheritance) {
    if (this.closed()) {
      return;
    }
    const { organizationId } = this.data;
    const [{ access, mayChangeVault, version }, projects, accounts] = await Promise.all([
      this.secretsManagerService.getProjectAccess(account).catch((error: unknown) => {
        // Deleted meanwhile
        if (error instanceof ErrorResponse && error.statusCode === 404) {
          throw new Difference("smWhyAccountRenamed");
        }
        throw error;
      }),
      this.secretsManagerService.getProjects(organizationId),
      this.secretsManagerService.getMachineAccounts(organizationId),
    ]);
    // Somebody else gave it already
    if (this.closed() || access.some((item) => item.projectId === to.projectId)) {
      return;
    }
    const parent = access.find((item) => item.projectId === to.parentId);
    if (parent == null) {
      throw new Difference("smWhyParentLost");
    }
    const others = projects.filter(({ id }) => id !== to.projectId);
    const freshParent = findParent(to.name, others);
    const current = accounts.find(({ id }) => id === account.id);
    // Also when it was deleted meanwhile
    if (current?.originalName !== account.originalName || current == null) {
      throw new Difference("smWhyAccountRenamed");
    }
    if (
      projects.find(({ id }) => id === to.projectId)?.originalName !== to.name ||
      freshParent?.id !== to.parentId ||
      freshParent.originalName !== to.parentName
    ) {
      throw new Difference("smWhyProjectChanged");
    }
    await this.secretsManagerService.setProjectAccess(
      account,
      // Never more than what was shown
      [...access, { projectId: to.projectId, write: write && parent.write }],
      mayChangeVault,
      version,
      () => !this.closed(),
    );
  }
}

/** Closes with `true` when something was saved. */
export const openProjectDialog = (dialogService: DialogService, data: ProjectDialogData) =>
  smDialog(
    data.organizationId,
    dialogService.open<boolean, ProjectDialogData>(ProjectDialogComponent, { data }),
  );
