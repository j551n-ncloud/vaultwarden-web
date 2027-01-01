import { ScrollingModule } from "@angular/cdk/scrolling";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { Params } from "@angular/router";
import { lastValueFrom } from "rxjs";

import { NoFolders } from "@bitwarden/assets/svg";
import { CopyClickDirective, ScrollLayoutDirective, SearchModule } from "@bitwarden/components";

import { HeaderModule } from "../../layouts/header/header.module";
import { SharedModule } from "../../shared";
import { confirmFor } from "../shared/confirm-dialog.component";
import { SmProject } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmListComponent } from "../shared/sm-list.component";

import { openProjectDialog } from "./project-dialog.component";

type ProjectRow = SmProject & { secretCount: number; checked?: boolean };

@Component({
  selector: "app-sm-projects",
  templateUrl: "projects.component.html",
  imports: [
    CopyClickDirective,
    HeaderModule,
    ScrollingModule,
    ScrollLayoutDirective,
    SearchModule,
    SharedModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProjectsComponent extends SmListComponent<ProjectRow> {
  private readonly secretsManagerService = inject(SecretsManagerService);

  protected readonly emptyIcon = NoFolders;

  protected async load({ organizationId }: Params): Promise<ProjectRow[]> {
    const [projects, secrets] = await Promise.all([
      this.secretsManagerService.getProjects(organizationId),
      this.secretsManagerService.getSecrets(organizationId),
    ]);
    const counts = new Map<string, number>();
    for (const { project } of secrets) {
      if (project) {
        counts.set(project.id, (counts.get(project.id) ?? 0) + 1);
      }
    }
    return projects.map((project) => ({ ...project, secretCount: counts.get(project.id) ?? 0 }));
  }

  protected async add() {
    if (!this.rights().manage) {
      return;
    }
    await this.openDialog();
  }

  protected async edit(project: ProjectRow) {
    if (!this.rights().manage) {
      return;
    }
    await this.openDialog(project);
  }

  private async openDialog(project?: SmProject) {
    const dialog = openProjectDialog(this.dialogService, {
      organizationId: project?.organizationId ?? this.organizationId,
      project,
    });
    await lastValueFrom(dialog.closed);
    // Also when it was cancelled: the project can be saved although a part of the access could not
    this.refresh();
  }

  protected async delete(projects: ProjectRow[]) {
    if (projects.length === 0 || !this.rights().manage) {
      return;
    }
    const one = projects.length === 1;
    const confirmed = await confirmFor(this.dialogService, {
      titleKey: one ? "deleteProject" : "deleteProjects",
      textKey: "smDeleteProjectsDesc",
      acceptKey: "delete",
      entries: projects,
    });
    if (!confirmed || !this.owner.isOpen() || !this.rights().manage) {
      return;
    }
    await this.change(async () => {
      await this.secretsManagerService.deleteProjects(
        projects[0].organizationId,
        projects.map(({ id }) => id),
      );
      this.showSuccess(one ? "deleteProjectToast" : "deleteProjectsToast");
    });
  }
}
