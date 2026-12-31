import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { FormBuilder, Validators } from "@angular/forms";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SharedModule } from "../../shared";
import { guardDialog } from "../shared/dialog-guard";
import { notBlank } from "../shared/not-blank";
import { SmProject } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

export interface ProjectDialogData {
  organizationId: string;
  /** Without it, the dialog creates a project. */
  project?: SmProject;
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
  private readonly i18nService = inject(I18nService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly toastService = inject(ToastService);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: [this.data.project?.originalName ?? "", [Validators.required, notBlank]],
  });

  protected readonly guard = guardDialog(() => this.form.dirty);

  protected readonly submit = async () => {
    this.form.markAllAsTouched();
    if (this.guard.saving() || this.form.invalid) {
      return;
    }
    const { organizationId, project } = this.data;
    const { name } = this.form.getRawValue();
    await this.guard.save(async () => {
      if (project == null) {
        await this.secretsManagerService.createProject(organizationId, name);
      } else if (name !== project.originalName) {
        await this.secretsManagerService.renameProject(project, name);
      }
    });
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(project ? "projectSaved" : "projectCreated"),
    });
    await this.dialogRef.close(true);
  };
}

/** Closes with `true` when something was saved. */
export const openProjectDialog = (dialogService: DialogService, data: ProjectDialogData) =>
  dialogService.open<boolean, ProjectDialogData>(ProjectDialogComponent, { data });
