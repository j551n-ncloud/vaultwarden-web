import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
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

/** A machine account with the access which it had when the dialog was opened. */
interface AccountAccess {
  account: SmMachineAccount;
  access: SmProjectAccess[];
}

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
  private readonly projects = signal<SmProject[]>([]);
  private readonly accounts = signal<AccountAccess[]>([]);
  /** The machine accounts which a new project with this name takes over from its parent. */
  protected readonly inheritingNames = computed(() => {
    const parent = this.data.project ? undefined : findParent(this.name(), this.projects());
    return parent ? this.namesOf(this.withAccessTo(parent.id)) : "";
  });

  protected readonly guard = guardDialog(() => this.form.dirty);

  /** Resolves to `false` when it failed, then the dialog is closed. */
  private readonly loaded: Promise<boolean>;

  constructor() {
    this.loaded = this.load();
  }

  private async load(): Promise<boolean> {
    const { organizationId } = this.data;
    try {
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
      this.projects.set(projects);
      this.accounts.set(withAccess);
      return true;
    } catch (error) {
      this.validationService.showError(error);
      await this.dialogRef.close();
      return false;
    }
  }

  protected readonly submit = async () => {
    this.form.markAllAsTouched();
    // Without the machine accounts, the new project would silently miss them
    if (this.guard.saving() || this.form.invalid || !(await this.loaded)) {
      return;
    }
    const { project } = this.data;
    const { name } = this.form.getRawValue();
    let failed: SmMachineAccount[] = [];
    await this.guard.save(async () => {
      if (project == null) {
        failed = await this.create(name);
      } else if (name !== project.originalName) {
        failed = await this.rename(project, name);
      }
    });
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(project ? "projectSaved" : "projectCreated"),
    });
    // The project is saved, so the dialog closes: saving again would create it twice
    if (failed.length > 0) {
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("smAccessNotGiven", this.namesOf(failed)),
      });
    }
    await this.dialogRef.close(true);
  };

  /** Returns the machine accounts which did not get access. */
  private async create(name: string): Promise<SmMachineAccount[]> {
    const parent = findParent(name, this.projects());
    const accounts = parent ? this.withAccessTo(parent.id) : [];
    const id = await this.secretsManagerService.createProject(this.data.organizationId, name);
    return parent ? await this.inherit(accounts, parent.id, id) : [];
  }

  private async rename(project: SmProject, name: string): Promise<SmMachineAccount[]> {
    const others = this.projects().filter(({ id }) => id !== project.id);
    const oldParent = findParent(project.originalName, others);
    const parent = findParent(name, others);
    await this.secretsManagerService.renameProject(project, name);
    if (parent == null || parent.id === oldParent?.id) {
      return [];
    }
    const accounts = this.withAccessTo(parent.id).filter(
      (item) => !item.access.some(({ projectId }) => projectId === project.id),
    );
    if (accounts.length === 0) {
      return [];
    }
    const confirmed = await confirmFor(this.dialogService, {
      titleKey: "smInheritAccessTitle",
      textKey: "smInheritAccessDesc",
      acceptKey: "smGiveAccess",
      entries: accounts.map(({ account }) => account),
    });
    return confirmed ? await this.inherit(accounts, parent.id, project.id) : [];
  }

  private withAccessTo(projectId: string): AccountAccess[] {
    return this.accounts().filter(({ access }) =>
      access.some((item) => item.projectId === projectId),
    );
  }

  private namesOf(accounts: (AccountAccess | SmMachineAccount)[]): string {
    return accounts.map((item) => ("account" in item ? item.account : item).name).join(", ");
  }

  /** One after the other. Returns the machine accounts which did not get access. */
  private async inherit(
    accounts: AccountAccess[],
    parentId: string,
    projectId: string,
  ): Promise<SmMachineAccount[]> {
    const failed: SmMachineAccount[] = [];
    for (const { account } of accounts) {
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
    if (parent == null || access.some((item) => item.projectId === projectId)) {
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
