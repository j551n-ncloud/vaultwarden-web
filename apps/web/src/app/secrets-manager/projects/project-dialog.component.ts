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
import { SmNamesService } from "../shared/sm-names.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";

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

interface Outcome {
  /** Machine accounts which did not get access. */
  failed: SmMachineAccount[];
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
    b.some((other) => other.account.id === account.id && other.write === write),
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
  /** An existing project is only shown once its name could be split. */
  protected readonly splitting = computed(
    () => this.data.project != null && this.preview() == null && !this.loadFailed(),
  );
  /** The projects this one can be put inside: not itself, and none which is inside it. */
  protected readonly parents = computed(() => {
    const projects = this.preview()?.projects ?? [];
    const { project } = this.data;
    const own = projects.find(({ id }) => id === project?.id) ?? project;
    const compare = this.i18nService.collator?.compare;
    return projects
      .filter(
        ({ id, originalName }) =>
          originalName != null &&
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
    if (this.data.project || lists == null) {
      return [];
    }
    return recipientsOf(lists, this.fullName(this.name(), this.parentId())).recipients;
  });

  protected readonly guard = guardDialog(
    () => this.form.dirty || this.people()?.changed() === true,
  );

  /** Also without asking, like when the vault locks. */
  private readonly closed = signal(false);
  private readonly loaded: Promise<void>;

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

  /** The name which gets saved. */
  private fullName(name: string, parentId: string | null): string {
    const { project } = this.data;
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
    const { project } = this.data;
    const { name, parent } = this.form.getRawValue();
    if (project == null || name !== this.split().name || parent != null) {
      return;
    }
    const current = projects.find(({ id }) => id === project.id) ?? project;
    if (current.originalName !== project.originalName) {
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
        )
      : null;
    this.people.set(people);
    try {
      const lists = await this.readLists();
      this.preview.set(lists);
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
      this.tab.set(ProjectTab.Info);
      return;
    }
    const { project } = this.data;
    const typed = this.form.getRawValue();
    const early = this.preview() == null && !this.loadFailed();
    this.listChanged.set(false);
    this.parentChanged.set(false);
    let outcome: Outcome | undefined;
    // Waiting happens in here, so that the dialog can't be cancelled meanwhile
    await this.guard.save(async () => {
      await this.loaded;
      // The names appear only now, they have to be seen before saving
      if (this.closed() || (early && this.inheriting().length > 0)) {
        return;
      }
      // An early save of an existing project used the field as it was, before it was split
      const name =
        early && project && typed.name === project.originalName
          ? typed.name
          : this.fullName(typed.name, typed.parent);
      if (project == null) {
        outcome = await this.create(name);
      } else if (name !== (project.originalName ?? "")) {
        outcome = await this.rename(project, name);
      } else if ((await this.peopleAsShown()) && (await this.savePeople(project.id))) {
        outcome = NOTHING_LEFT;
      }
    });
    if (outcome == null || this.closed()) {
      return;
    }
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(project ? "projectSaved" : "projectCreated"),
    });
    // The project is saved, so the dialog closes: saving again would create it twice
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
    await this.dialogRef.close(true);
  };

  /**
   * Whether the project picked to put this one inside still has the name which was shown. Otherwise the new names are
   * shown and nothing is saved.
   */
  private parentAsShown(lists: Lists | null): boolean {
    const parentId = this.form.getRawValue().parent;
    // Not changed here, so the name stays as it is
    if (lists == null || parentId == null || parentId === this.split().parent) {
      return true;
    }
    const nameIn = (projects: SmProject[]) =>
      projects.find(({ id }) => id === parentId)?.originalName;
    const fresh = nameIn(lists.projects);
    if (fresh === nameIn(this.preview()?.projects ?? [])) {
      return true;
    }
    this.preview.set(lists);
    if (fresh == null) {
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
  private async create(name: string): Promise<Outcome | undefined> {
    const shown = this.inheriting();
    const lists = await this.readAgain();
    if (this.closed() || !this.parentAsShown(lists)) {
      return;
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
    const id = await this.secretsManagerService.createProject(this.data.organizationId, name);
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
    if (lists == null) {
      return { failed: [], unchecked: [], skipped: "smAccessNotLoaded", peopleFailed };
    }
    const { parent, recipients } = fresh;
    if (parent == null) {
      return { ...NOTHING_LEFT, peopleFailed };
    }
    return {
      failed: await this.inherit(recipients, parent.id, id),
      unchecked: lists.unchecked,
      peopleFailed,
    };
  }

  private async rename(project: SmProject, name: string): Promise<Outcome | undefined> {
    const lists = await this.readAgain();
    if (this.closed() || !this.parentAsShown(lists)) {
      return;
    }
    // The access first: when it was changed meanwhile, nothing at all is saved
    if (!(await this.peopleAsShown()) || !(await this.savePeople(project.id)) || this.closed()) {
      return;
    }
    await this.secretsManagerService.renameProject(project, name);
    if (lists == null) {
      return { failed: [], unchecked: [], skipped: "smAccessNotLoaded" };
    }
    const others = lists.projects.filter(({ id }) => id !== project.id);
    // Somebody else may have renamed it since the dialog was opened
    const current = lists.projects.find(({ id }) => id === project.id) ?? project;
    const parent = findParent(name, others);
    if (parent == null || parent.id === findParent(current.originalName, others)?.id) {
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
    // The yes was about this name inside this parent
    if (renamed?.originalName !== name || freshParent?.id !== parent.id) {
      return { failed: [], unchecked: [], skipped: "smAccessParentChanged" };
    }
    const now = this.missing(fresh.accounts, parent.id, project.id);
    const recipients = asked.filter(({ account }) =>
      now.some((item) => item.account.id === account.id),
    );
    return {
      failed: await this.inherit(recipients, parent.id, project.id),
      unchecked: fresh.unchecked,
    };
  }

  /** The machine accounts which have the parent but not the project. */
  private missing(accounts: AccountAccess[], parentId: string, projectId: string) {
    const has = new Set(withAccessTo(accounts, projectId).map(({ account }) => account.id));
    return withAccessTo(accounts, parentId).filter(({ account }) => !has.has(account.id));
  }

  /** One after the other. Returns the machine accounts which did not get access. */
  private async inherit(
    recipients: Recipient[],
    parentId: string,
    projectId: string,
  ): Promise<SmMachineAccount[]> {
    const failed: SmMachineAccount[] = [];
    for (const recipient of recipients) {
      if (this.closed()) {
        break;
      }
      try {
        try {
          await this.addAccess(recipient, parentId, projectId);
        } catch (error) {
          if (!(error instanceof ErrorResponse && error.statusCode === 409)) {
            throw error;
          }
          await this.addAccess(recipient, parentId, projectId);
        }
      } catch {
        failed.push(recipient.account);
      }
    }
    return failed;
  }

  /** Reads the access again, so that nothing else changes. */
  private async addAccess({ account, write }: Recipient, parentId: string, projectId: string) {
    if (this.closed()) {
      return;
    }
    const { access, mayChangeVault, version } =
      await this.secretsManagerService.getProjectAccess(account);
    const parent = access.find((item) => item.projectId === parentId);
    if (this.closed() || parent == null || access.some((item) => item.projectId === projectId)) {
      return;
    }
    await this.secretsManagerService.setProjectAccess(
      account,
      // Never more than what was shown
      [...access, { projectId, write: write && parent.write }],
      mayChangeVault,
      version,
    );
  }
}

/** Closes with `true` when something was saved. */
export const openProjectDialog = (dialogService: DialogService, data: ProjectDialogData) =>
  dialogService.open<boolean, ProjectDialogData>(ProjectDialogComponent, { data });
