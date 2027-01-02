import { ScrollingModule } from "@angular/cdk/scrolling";
import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { Params, Router } from "@angular/router";
import { lastValueFrom, map } from "rxjs";

import { NoResults } from "@bitwarden/assets/svg";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import {
  CopyClickDirective,
  ScrollLayoutDirective,
  SearchModule,
  SortDirection,
} from "@bitwarden/components";

import { HeaderModule } from "../../layouts/header/header.module";
import { SharedModule } from "../../shared";
import { childProjects, SmProjectNode } from "../layout/sm-project-tree";
import { expiryState } from "../shared/certificate-expiry";
import { confirmFor } from "../shared/confirm-dialog.component";
import { SecretCopyService } from "../shared/secret-copy.service";
import { SmProject, SmSecretListItem } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmListComponent } from "../shared/sm-list.component";
import { mayDiffer } from "../sync/next-step";
import { SecretSyncPromptService } from "../sync/secret-sync-prompt.service";
import { SecretSyncService } from "../sync/secret-sync.service";

import { openSecretDialog } from "./secret-dialog.component";
import { openSecretVersionsDialog } from "./secret-versions-dialog.component";

type SecretRow = SmSecretListItem & { checked?: boolean };

/** All secrets of the organization, or those of one project. */
@Component({
  selector: "app-sm-secrets",
  templateUrl: "secrets.component.html",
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
export class SecretsComponent extends SmListComponent<SecretRow> {
  private readonly secretCopyService = inject(SecretCopyService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly secretSyncPromptService = inject(SecretSyncPromptService);

  private readonly router = inject(Router);
  /** The project page which was left, so that it is said once. */
  private readonly leftProject = signal<string | undefined>(undefined);

  protected readonly emptyIcon = NoResults;
  protected readonly project = signal<SmProject | undefined>(undefined);
  /** The projects directly inside the open one, as the side menu has them. */
  protected readonly children = signal<SmProjectNode[]>([]);
  protected readonly shownChildren = computed(() => {
    const text = (this.search() ?? "").trim().toLowerCase();
    return this.children().filter(({ name }) => name.toLowerCase().includes(text));
  });
  protected readonly mayDiffer = mayDiffer;
  protected readonly expiryState = expiryState;
  /** For members: all projects, for knowing whether there is one they can write to. */
  private readonly projects = signal<SmProject[]>([]);
  /** Which load is the newest, an older one must not change anything. */
  private readonly round = signal(0);
  private readonly organizationShown = signal<string | undefined>(undefined);
  private readonly projectId = toSignal(this.route.params.pipe(map(({ projectId }) => projectId)));
  /** In a project, that one has to be writable. */
  protected readonly canCreate = computed(() => {
    const rights = this.rights();
    if (rights.manage) {
      return true;
    }
    // After a failed load, what is known about the projects is out of date
    if (this.state() === "failed") {
      return false;
    }
    return this.projectId() == null
      ? rights.mayCreateIn(this.projects())
      : rights.mayWrite(this.project());
  });
  protected readonly anyWritable = computed(
    () => this.rights().manage || this.rows().some((secret) => this.rights().mayWrite(secret)),
  );

  constructor() {
    super();
    inject(SecretSyncService)
      .changed$.pipe(takeUntilDestroyed())
      .subscribe(() => this.refresh());
  }

  protected override selectable(secret: SmSecretListItem): boolean {
    return this.rights().mayWrite(secret);
  }

  protected async load({ organizationId, projectId }: Params): Promise<SecretRow[]> {
    const round = this.round() + 1;
    this.round.set(round);
    if (this.organizationShown() !== organizationId) {
      this.organizationShown.set(organizationId);
      this.projects.set([]);
    }
    if (this.project()?.id !== projectId) {
      this.project.set(undefined);
      this.children.set([]);
    }
    const getProjects = () => this.secretsManagerService.getProjects(organizationId);
    if (projectId == null) {
      const { manage } = await this.rightsService.rights(organizationId);
      // A member needs the projects to know where they can create secrets. Without them: nowhere
      const [projects, secrets] = await Promise.all([
        manage ? [] : getProjects().catch((): SmProject[] => []),
        this.secretsManagerService.getSecrets(organizationId),
      ]);
      if (round === this.round()) {
        this.projects.set(projects);
      }
      return secrets;
    }
    let answer: [SmProject[], SmSecretListItem[]];
    try {
      answer = await Promise.all([
        getProjects(),
        this.secretsManagerService.getSecrets(organizationId, projectId),
      ]);
    } catch (error) {
      if (!(error instanceof ErrorResponse && error.statusCode === 404)) {
        throw error;
      }
      // The project was taken away or deleted
      if (round === this.round() && this.owner.isOpen()) {
        await this.leaveProject(organizationId, projectId);
      }
      return [];
    }
    const [projects, secrets] = answer;
    // By now, another project may be open
    if (round === this.round()) {
      this.project.set(projects.find(({ id }) => id === projectId));
      this.children.set(
        childProjects(projects, projectId, (a, b) => this.i18nService.collator?.compare(a, b) ?? 0),
      );
    }
    return secrets;
  }

  private async leaveProject(organizationId: string, projectId: string) {
    if (this.leftProject() === projectId) {
      return;
    }
    this.leftProject.set(projectId);
    this.project.set(undefined);
    this.children.set([]);
    this.toastService.showToast({
      variant: "warning",
      message: this.i18nService.t("smProjectPageLeft"),
    });
    await this.router.navigate(["/sm", organizationId, "secrets"], { replaceUrl: true });
  }

  protected readonly sortByProject = (a: SecretRow, b: SecretRow, _direction?: SortDirection) =>
    this.i18nService.collator?.compare(a.project?.name ?? "", b.project?.name ?? "") ?? 0;

  protected async add() {
    if (!this.canCreate()) {
      return;
    }
    const dialog = openSecretDialog(this.dialogService, {
      organizationId: this.organizationId,
      projectId: this.route.snapshot.params.projectId,
    });
    if (await lastValueFrom(dialog.closed)) {
      this.showSaved();
    }
  }

  protected async edit({ organizationId, id }: SecretRow) {
    const dialog = openSecretDialog(this.dialogService, { organizationId, secretId: id });
    if (await lastValueFrom(dialog.closed)) {
      this.showSaved();
    }
  }

  protected async showVersions(secret: SecretRow) {
    const dialog = openSecretVersionsDialog(this.dialogService, secret);
    if (await lastValueFrom(dialog.closed)) {
      this.showSaved();
    }
  }

  private showSaved() {
    this.refresh();
    // A connected secret with a new value is a question for the user
    this.secretSyncPromptService.start();
  }

  protected sync() {
    if (!this.rights().connect) {
      return;
    }
    this.secretSyncPromptService.askAgain();
  }

  protected async copyValue(secret: SecretRow) {
    await this.secretCopyService.copy(
      secret.organizationId,
      this.secretsManagerService
        .getSecret(secret.organizationId, secret.id)
        .then(({ value }) => value),
    );
  }

  protected async copyName(secret: SecretRow) {
    await this.secretCopyService.copy(
      secret.organizationId,
      Promise.resolve(secret.originalName),
      "name",
    );
  }

  protected async delete(chosen: SecretRow[]) {
    const secrets = chosen.filter((secret) => this.rights().mayWrite(secret));
    if (secrets.length === 0) {
      return;
    }
    const one = secrets.length === 1;
    const confirmed = await confirmFor(this.dialogService, {
      titleKey: one ? "deleteSecret" : "deleteSecrets",
      textKey: "softDeleteSecretWarning",
      acceptKey: "delete",
      entries: secrets,
    });
    if (!confirmed || !this.owner.isOpen()) {
      return;
    }
    // The question may have been open for long: only what can still be changed
    const ids = this.rows()
      .filter((row) => this.rights().mayWrite(row) && secrets.some(({ id }) => id === row.id))
      .map(({ id }) => id);
    if (ids.length === 0) {
      return;
    }
    await this.change(async () => {
      await this.secretsManagerService.deleteSecrets(secrets[0].organizationId, ids);
      this.showSuccess(one ? "softDeleteSuccessToast" : "softDeletesSuccessToast");
    });
  }
}
