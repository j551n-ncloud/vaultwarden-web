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
}

interface Outcome {
  /** Machine accounts which did not get access. */
  failed: SmMachineAccount[];
  /** The lists could not be read, so nobody got access. */
  unlisted: boolean;
}

const withAccessTo = (accounts: AccountAccess[], projectId: string) =>
  accounts.filter(({ access }) => access.some((item) => item.projectId === projectId));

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
  /** For the line with the names only: saving reads everything again. */
  private readonly preview = signal<Lists | null>(null);
  protected readonly loadFailed = signal(false);
  /** The machine accounts which a new project with this name takes over from its parent. */
  protected readonly inheriting = computed(() => {
    const lists = this.preview();
    if (this.data.project || lists == null) {
      return [];
    }
    const parent = findParent(this.name(), lists.projects);
    return parent ? withAccessTo(lists.accounts, parent.id).map(({ account }) => account) : [];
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
      this.loadFailed.set(true);
      this.validationService.showError(error);
    }
  }

  private async readLists(): Promise<Lists> {
    const { organizationId } = this.data;
    const [projects, accounts] = await Promise.all([
      this.secretsManagerService.getProjects(organizationId),
      this.secretsManagerService.getMachineAccounts(organizationId),
    ]);
    const compare = this.i18nService.collator?.compare;
    accounts.sort((a, b) => compare?.(a.name, b.name) ?? 0);
    const withAccess = await Promise.all(
      accounts.map(async (account) => {
        const { access } = await this.secretsManagerService.getProjectAccess(account);
        return { account, access };
      }),
    );
    return { projects, accounts: withAccess };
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
        outcome = { failed: [], unlisted: false };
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
    if (outcome.unlisted) {
      this.toastService.showToast({
        variant: "warning",
        message: this.i18nService.t("smAccessNotLoaded"),
      });
    }
    if (outcome.failed.length > 0) {
      this.toastService.showToast({
        variant: "error",
        // One line each, names can contain commas
        message: [this.i18nService.t("smAccessNotGiven"), ...outcome.failed.map((a) => a.name)],
      });
    }
    await this.dialogRef.close(true);
  };

  /** `undefined` when the dialog was closed and nothing was saved. */
  private async create(name: string): Promise<Outcome | undefined> {
    const lists = await this.readAgain();
    if (this.closed()) {
      return;
    }
    const id = await this.secretsManagerService.createProject(this.data.organizationId, name);
    if (lists == null) {
      return { failed: [], unlisted: true };
    }
    const parent = findParent(name, lists.projects);
    const accounts = parent ? withAccessTo(lists.accounts, parent.id) : [];
    return {
      failed: parent
        ? await this.inherit(
            accounts.map(({ account }) => account),
            parent.id,
            id,
          )
        : [],
      unlisted: false,
    };
  }

  private async rename(project: SmProject, name: string): Promise<Outcome | undefined> {
    const lists = await this.readAgain();
    if (this.closed()) {
      return;
    }
    await this.secretsManagerService.renameProject(project, name);
    if (lists == null) {
      return { failed: [], unlisted: true };
    }
    const done: Outcome = { failed: [], unlisted: false };
    const others = lists.projects.filter(({ id }) => id !== project.id);
    // Somebody else may have renamed it since the dialog was opened
    const current = lists.projects.find(({ id }) => id === project.id) ?? project;
    const parent = findParent(name, others);
    if (parent == null || parent.id === findParent(current.originalName, others)?.id) {
      return done;
    }
    const asked = this.missing(lists.accounts, parent.id, project.id);
    if (asked.length === 0 || this.closed()) {
      return done;
    }
    const confirmed = await confirmFor(this.dialogService, {
      titleKey: "smInheritAccessTitle",
      textKey: "smInheritAccessDesc",
      acceptKey: "smGiveAccess",
      entries: asked,
    });
    if (!confirmed || this.closed()) {
      return done;
    }

    // The question may have been open for long
    const fresh = await this.readAgain();
    if (fresh == null) {
      return { failed: [], unlisted: true };
    }
    const renamed = fresh.projects.find(({ id }) => id === project.id);
    const freshParent = findParent(
      renamed?.originalName ?? null,
      fresh.projects.filter(({ id }) => id !== project.id),
    );
    if (freshParent == null) {
      return done;
    }
    // Only the accounts which the yes was about
    const ids = new Set(asked.map(({ id }) => id));
    const accounts = this.missing(fresh.accounts, freshParent.id, project.id).filter(({ id }) =>
      ids.has(id),
    );
    return { failed: await this.inherit(accounts, freshParent.id, project.id), unlisted: false };
  }

  /** The machine accounts which have the parent but not the project. */
  private missing(accounts: AccountAccess[], parentId: string, projectId: string) {
    return withAccessTo(accounts, parentId)
      .filter(({ access }) => !access.some((item) => item.projectId === projectId))
      .map(({ account }) => account);
  }

  /** One after the other. Returns the machine accounts which did not get access. */
  private async inherit(
    accounts: SmMachineAccount[],
    parentId: string,
    projectId: string,
  ): Promise<SmMachineAccount[]> {
    const failed: SmMachineAccount[] = [];
    for (const account of accounts) {
      try {
        try {
          await this.addAccess(account, parentId, projectId);
        } catch (error) {
          if (!(error instanceof ErrorResponse && error.statusCode === 409)) {
            throw error;
          }
          await this.addAccess(account, parentId, projectId);
        }
      } catch {
        failed.push(account);
      }
    }
    return failed;
  }

  /** Reads the access again, so that the permission is the current one and nothing else changes. */
  private async addAccess(account: SmMachineAccount, parentId: string, projectId: string) {
    const { access, mayChangeVault, version } =
      await this.secretsManagerService.getProjectAccess(account);
    const parent = access.find((item) => item.projectId === parentId);
    if (this.closed() || parent == null || access.some((item) => item.projectId === projectId)) {
      return;
    }
    await this.secretsManagerService.setProjectAccess(
      account,
      [...access, { projectId, write: parent.write }],
      mayChangeVault,
      version,
    );
  }
}

/** Closes with `true` when something was saved. */
export const openProjectDialog = (dialogService: DialogService, data: ProjectDialogData) =>
  dialogService.open<boolean, ProjectDialogData>(ProjectDialogComponent, { data });
