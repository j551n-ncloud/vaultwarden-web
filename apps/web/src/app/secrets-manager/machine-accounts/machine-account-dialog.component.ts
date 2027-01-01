import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { FormBuilder, Validators } from "@angular/forms";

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
  protected readonly tab = signal<number>(this.data.tab ?? MachineAccountTab.General);

  private readonly projects = signal<SmProject[]>([]);
  protected readonly access = signal<SmProjectAccess[]>([]);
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
    () => this.form.getRawValue().name !== (this.savedName() ?? "") || this.hasNewAccess(),
  );

  constructor() {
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
      const compare = this.i18nService.collator?.compare;
      this.projects.set(projects.sort((a, b) => compare?.(a.name, b.name) ?? 0));
      this.access.set(access);
      this.form.controls.mayChangeVault.setValue(mayChangeVault);
      this.savedMayChangeVault.set(mayChangeVault);
      this.accessVersion.set(version);
      this.loading.set(false);
    } catch (error) {
      this.validationService.showError(error);
      await this.dialogRef.close();
    }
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
    // The server can't know the nesting, so the projects inside get rows of their own
    const inside = this.projects().filter(({ originalName }) =>
      parents.some((parent) => isInside(originalName, parent.originalName)),
    );
    this.changeAccess((access) => {
      const used = new Set(access.map(({ projectId }) => projectId));
      const added = new Set([...picked, ...inside.map(({ id }) => id)]);
      return [
        ...access,
        ...[...added]
          .filter((id) => !used.has(id))
          .map((id) => ({ projectId: id, write: newWrite })),
      ];
    });
  }

  protected setWrite(projectId: string, write: boolean) {
    this.changeAccess((access) =>
      access.map((item) => (item.projectId === projectId ? { projectId, write } : item)),
    );
  }

  protected removeProject(projectId: string) {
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
    if (this.loading() || this.guard.saving()) {
      return;
    }
    if (this.form.invalid) {
      this.tab.set(MachineAccountTab.General);
      return;
    }
    await this.guard.save(() => this.save());
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(this.account ? "machineAccountUpdated" : "machineAccountCreated"),
    });
    await this.dialogRef.close(true);
  };

  private async save() {
    const { name, mayChangeVault } = this.form.getRawValue();
    const { account, secretsManagerService } = this;
    if (account == null) {
      await secretsManagerService.createMachineAccount(
        this.data.organizationId,
        name,
        this.access(),
        mayChangeVault,
      );
      return;
    }
    // The name first: when the second request fails, changed rights would stay unnoticed
    if (name !== (this.savedName() ?? "")) {
      await secretsManagerService.renameMachineAccount(account, name);
      this.savedName.set(name);
    }
    if (this.hasNewAccess()) {
      this.accessVersion.set(
        await secretsManagerService.setProjectAccess(
          account,
          this.access(),
          mayChangeVault,
          this.accessVersion(),
        ),
      );
      this.accessChanged.set(false);
      this.savedMayChangeVault.set(mayChangeVault);
    }
  }
}

/** Closes with `true` when something was saved. */
export const openMachineAccountDialog = (
  dialogService: DialogService,
  data: MachineAccountDialogData,
) => dialogService.open<boolean, MachineAccountDialogData>(MachineAccountDialogComponent, { data });
