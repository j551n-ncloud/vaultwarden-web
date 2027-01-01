import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { FormBuilder, Validators } from "@angular/forms";

import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import {
  DIALOG_DATA,
  DialogRef,
  DialogService,
  SwitchComponent,
  ToastService,
} from "@bitwarden/components";
// FIXME: remove `src` and fix import
// eslint-disable-next-line no-restricted-imports
import { SelectItemView } from "@bitwarden/components/src/multi-select/models/select-item-view";

import { SharedModule } from "../../shared";
import { guardDialog } from "../shared/dialog-guard";
import { notBlank } from "../shared/not-blank";
import { isInside } from "../shared/project-nesting";
import { SmMachineAccount, SmProject, SmProjectAccess } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { smDialog } from "../shared/sm-dialogs";

import { AccessTokensComponent } from "./access-tokens.component";

export const MachineAccountTab = Object.freeze({
  General: 0,
  Projects: 1,
  AccessTokens: 2,
} as const);
export type MachineAccountTab = (typeof MachineAccountTab)[keyof typeof MachineAccountTab];

export interface MachineAccountDialogData {
  organizationId: string;
  /** Without it, the dialog creates a machine account. */
  account?: SmMachineAccount;
  tab?: MachineAccountTab;
}

@Component({
  selector: "app-sm-machine-account-dialog",
  templateUrl: "machine-account-dialog.component.html",
  imports: [AccessTokensComponent, SharedModule, SwitchComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MachineAccountDialogComponent {
  private readonly data = inject<MachineAccountDialogData>(DIALOG_DATA);
  private readonly dialogRef = inject<DialogRef<boolean>>(DialogRef);
  private readonly i18nService = inject(I18nService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly account = this.data.account;
  protected readonly loading = signal(true);
  /** Why the last save saved only a part, or nothing, as a text key. */
  protected readonly notice = signal<string | null>(null);
  protected readonly tab = signal<number>(this.data.tab ?? MachineAccountTab.General);

  private readonly projects = signal<SmProject[]>([]);
  protected readonly access = signal<SmProjectAccess[]>([]);
  /** For each row which was added because it is inside picked projects: their ids. */
  private readonly addedInside = new Map<string, string[]>();
  /** Projects whose rows were taken out again at the last save, since they changed. */
  protected readonly changedProjects = signal<string[]>([]);
  private readonly accessChanged = signal(false);
  protected readonly availableProjects = computed<SelectItemView[]>(() => {
    const used = new Set(this.access().map(({ projectId }) => projectId));
    return this.projects()
      .filter(({ id }) => !used.has(id))
      .map(({ id, name }) => ({ id, listName: name, labelName: name, icon: "bwi-collection" }));
  });

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: [this.account?.originalName ?? "", [Validators.required, notBlank]],
    /** Only for the projects which are added next */
    newWrite: false,
    mayChangeVault: false,
  });

  /** What the server has, for only sending what changed. */
  private readonly savedName = signal(this.account?.originalName);
  private readonly savedMayChangeVault = signal(false);
  private readonly accessVersion = signal("");

  protected readonly guard = guardDialog(
    this.data.organizationId,
    () => this.form.getRawValue().name !== (this.savedName() ?? "") || this.hasNewAccess(),
  );

  private readonly closed = signal(false);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.closed.set(true));
    if (this.account && this.account.originalName == null) {
      // A damaged name stays as it is unless a new one is typed in
      const { name } = this.form.controls;
      name.setValidators((control) => (control.value === "" ? null : notBlank(control)));
      name.updateValueAndValidity();
    }
    void this.load();
  }

  private async load() {
    try {
      const [projects, { access, mayChangeVault, version }] = await Promise.all([
        this.secretsManagerService.getProjects(this.data.organizationId),
        this.account
          ? this.secretsManagerService.getProjectAccess(this.account)
          : { access: [], mayChangeVault: false, version: "" },
      ]);
      this.setProjects(projects);
      this.access.set(access);
      this.form.controls.mayChangeVault.setValue(mayChangeVault);
      this.savedMayChangeVault.set(mayChangeVault);
      this.accessVersion.set(version);
      this.loading.set(false);
    } catch (error) {
      if (!this.closed()) {
        this.validationService.showError(error);
        await this.dialogRef.close();
      }
    }
  }

  private setProjects(projects: SmProject[]) {
    const compare = this.i18nService.collator?.compare;
    this.projects.set(projects.sort((a, b) => compare?.(a.name, b.name) ?? 0));
  }

  protected projectName(projectId: string): string {
    return (
      this.projects().find(({ id }) => id === projectId)?.name ?? this.i18nService.t("unknown")
    );
  }

  protected addProjects(items: SelectItemView[]) {
    const { newWrite } = this.form.getRawValue();
    const picked = new Set(items.map(({ id }) => id));
    const parents = this.projects().filter(({ id }) => picked.has(id));
    const used = new Set(this.access().map(({ projectId }) => projectId));
    const added = new Set([...picked].filter((id) => !used.has(id)));
    picked.forEach((id) => this.addedInside.delete(id));
    // The server can't know the nesting, so the projects inside get rows of their own
    for (const { id, originalName } of this.projects()) {
      if (used.has(id) || picked.has(id)) {
        continue;
      }
      const sources = parents.filter((parent) => isInside(originalName, parent.originalName));
      if (sources.length > 0) {
        added.add(id);
        this.addedInside.set(
          id,
          sources.map((parent) => parent.id),
        );
      }
    }
    this.changeAccess((access) => [
      ...access,
      ...[...added].map((id) => ({ projectId: id, write: newWrite })),
    ]);
  }

  protected setWrite(projectId: string, write: boolean) {
    this.changeAccess((access) =>
      access.map((item) => (item.projectId === projectId ? { projectId, write } : item)),
    );
  }

  protected removeProject(projectId: string) {
    this.addedInside.delete(projectId);
    this.changeAccess((access) => access.filter((item) => item.projectId !== projectId));
  }

  private hasNewAccess(): boolean {
    return (
      this.accessChanged() || this.form.getRawValue().mayChangeVault !== this.savedMayChangeVault()
    );
  }

  private changeAccess(change: (access: SmProjectAccess[]) => SmProjectAccess[]) {
    this.access.update(change);
    this.accessChanged.set(true);
  }

  protected readonly submit = async () => {
    this.form.markAllAsTouched();
    if (this.closed() || this.loading() || this.guard.saving()) {
      return;
    }
    if (this.form.invalid) {
      this.tab.set(MachineAccountTab.General);
      return;
    }
    let saved = false;
    await this.guard.save(async () => {
      try {
        saved = await this.save();
      } catch (error) {
        // Nothing to tell anybody once the dialog is gone
        if (!this.closed()) {
          throw error;
        }
      }
    });
    if (!saved || this.closed()) {
      return;
    }
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(this.account ? "machineAccountUpdated" : "machineAccountCreated"),
    });
    await this.dialogRef.close(true);
  };

  /**
   * Reads the names again: a row which was added because of its name must still be inside what was picked. Takes out the
   * others and returns `false`, so that the user sees the list before it is saved.
   */
  private async stillInside(): Promise<boolean> {
    this.changedProjects.set([]);
    if (this.addedInside.size === 0) {
      return true;
    }
    const projects = await this.secretsManagerService.getProjects(this.data.organizationId);
    const nameOf = (id: string) => projects.find((project) => project.id === id)?.originalName;
    const changed = [...this.addedInside]
      .filter(
        ([id, sources]) =>
          !sources.some((source) => isInside(nameOf(id) ?? null, nameOf(source) ?? null)),
      )
      .map(([id]) => id);
    if (changed.length === 0) {
      return true;
    }
    // The names which the rows had
    this.changedProjects.set(changed.map((id) => this.projectName(id)));
    changed.forEach((id) => this.removeProject(id));
    this.setProjects(projects);
    this.tab.set(MachineAccountTab.Projects);
    return false;
  }

  /** Returns `false` when nothing was saved. */
  private async save(): Promise<boolean> {
    if (!(await this.stillInside()) || this.closed()) {
      return false;
    }
    this.notice.set(null);
    const { name, mayChangeVault } = this.form.getRawValue();
    const { account, secretsManagerService } = this;
    if (account == null) {
      await secretsManagerService.createMachineAccount(
        this.data.organizationId,
        name,
        this.access(),
        mayChangeVault,
        () => !this.closed(),
      );
      return true;
    }
    // The name first: when the second request fails, changed rights would stay unnoticed
    const rename = name !== (this.savedName() ?? "");
    if (rename) {
      await secretsManagerService.renameMachineAccount(account, name, () => !this.closed());
      this.savedName.set(name);
    }
    if (!this.closed() && this.hasNewAccess()) {
      try {
        this.accessVersion.set(
          await secretsManagerService.setProjectAccess(
            account,
            this.access(),
            mayChangeVault,
            this.accessVersion(),
            () => !this.closed(),
          ),
        );
      } catch (error) {
        if (this.closed()) {
          throw error;
        }
        if (error instanceof ErrorResponse && error.statusCode === 409) {
          await this.showCurrentAccess(account, rename);
          return false;
        }
        if (!rename) {
          throw error;
        }
        this.notice.set("smNameSavedAccessNot");
        this.validationService.showError(error);
        return false;
      }
      this.accessChanged.set(false);
      this.savedMayChangeVault.set(mayChangeVault);
    }
    return true;
  }

  /** Somebody else changed the access: shows what it is now. The user decides what to save then. */
  private async showCurrentAccess(account: SmMachineAccount, renamed: boolean) {
    try {
      const [projects, { access, mayChangeVault, version }] = await Promise.all([
        this.secretsManagerService.getProjects(this.data.organizationId),
        this.secretsManagerService.getProjectAccess(account),
      ]);
      this.setProjects(projects);
      this.addedInside.clear();
      this.changedProjects.set([]);
      this.access.set(access);
      this.form.controls.mayChangeVault.setValue(mayChangeVault);
      this.savedMayChangeVault.set(mayChangeVault);
      this.accessVersion.set(version);
      this.accessChanged.set(false);
      this.notice.set(renamed ? "smNameSavedAccessChanged" : "smMachineAccessChanged");
    } catch (error) {
      // The rows are out of date, but saving them is still refused
      this.notice.set(renamed ? "smNameSavedAccessNot" : null);
      this.validationService.showError(error);
    }
    this.tab.set(MachineAccountTab.Projects);
  }
}

/** Closes with `true` when something was saved. */
export const openMachineAccountDialog = (
  dialogService: DialogService,
  data: MachineAccountDialogData,
) =>
  smDialog(
    data.organizationId,
    dialogService.open<boolean, MachineAccountDialogData>(MachineAccountDialogComponent, { data }),
  );
