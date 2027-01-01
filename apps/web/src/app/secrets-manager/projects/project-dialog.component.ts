import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { FormBuilder, Validators } from "@angular/forms";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SharedModule } from "../../shared";
import { confirmFor } from "../shared/confirm-dialog.component";
import { guardDialog } from "../shared/dialog-guard";
import { notBlank } from "../shared/not-blank";
import { findParent } from "../shared/project-nesting";
import { SmMachineAccount, SmProject, SmProjectAccess } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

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
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: [this.data.project?.originalName ?? "", [Validators.required, notBlank]],
  });

  private readonly name = toSignal(this.form.controls.name.valueChanges, {
    initialValue: this.form.controls.name.value,
  });
  /** What the dialog shows. Saving reads again, and may only take away from it. */
  private readonly preview = signal<Lists | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly listChanged = signal(false);
  protected readonly unchecked = computed(() => this.preview()?.unchecked ?? []);
  /** The machine accounts which a new project with this name takes over from its parent. */
  protected readonly inheriting = computed(() => {
    const lists = this.preview();
    return this.data.project || lists == null ? [] : recipientsOf(lists, this.name()).recipients;
  });

  protected readonly guard = guardDialog(() => this.form.dirty);

  /** Also without asking, like when the vault locks. */
  private readonly closed = signal(false);
  private readonly loaded: Promise<void>;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.closed.set(true));
    this.loaded = this.load();
  }

  private async load() {
    try {
      this.preview.set(await this.readLists());
    } catch (error) {
      if (!this.closed()) {
        this.loadFailed.set(true);
        this.validationService.showError(error);
      }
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
    if (this.guard.saving() || this.form.invalid) {
      return;
    }
    const { project } = this.data;
    const { name } = this.form.getRawValue();
    const early = this.preview() == null && !this.loadFailed();
    this.listChanged.set(false);
    let outcome: Outcome | undefined;
    // Waiting happens in here, so that the dialog can't be cancelled meanwhile
    await this.guard.save(async () => {
      await this.loaded;
      // The names appear only now, they have to be seen before saving
      if (this.closed() || (early && this.inheriting().length > 0)) {
        return;
      }
      if (project == null) {
        outcome = await this.create(name);
      } else if (name !== project.originalName) {
        outcome = await this.rename(project, name);
      } else {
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

  /** `undefined` when nothing was saved. */
  private async create(name: string): Promise<Outcome | undefined> {
    const shown = this.inheriting();
    const lists = await this.readAgain();
    if (this.closed()) {
      return;
    }
    const fresh = lists && recipientsOf(lists, name);
    if (lists && !sameRecipients(shown, fresh.recipients)) {
      // Nobody gets access who was not shown, so the new list has to be saved again
      this.preview.set(lists);
      this.listChanged.set(true);
      return;
    }
    const id = await this.secretsManagerService.createProject(this.data.organizationId, name);
    if (this.closed()) {
      return;
    }
    if (lists == null) {
      return { failed: [], unchecked: [], skipped: "smAccessNotLoaded" };
    }
    const { parent, recipients } = fresh;
    if (parent == null) {
      return NOTHING_LEFT;
    }
    return {
      failed: await this.inherit(recipients, parent.id, id),
      unchecked: lists.unchecked,
    };
  }

  private async rename(project: SmProject, name: string): Promise<Outcome | undefined> {
    const lists = await this.readAgain();
    if (this.closed()) {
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
