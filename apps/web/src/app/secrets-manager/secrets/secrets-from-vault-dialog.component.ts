import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { FormBuilder, Validators } from "@angular/forms";
import { firstValueFrom, map } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SharedModule } from "../../shared";
import { guardDialog } from "../shared/dialog-guard";
import { notBlank } from "../shared/not-blank";
import { SmProject, SmSecretListItem } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { dialogOwner, smDialog } from "../shared/sm-dialogs";
import { visibleText } from "../shared/visible-text";

import { suggestNames } from "./suggested-names";
import { PickedField } from "./vault-picker-dialog.component";

export interface SecretsFromVaultData {
  organizationId: string;
  projects: SmProject[];
  /** All of the same entry. Each one becomes a secret. */
  picked: PickedField[];
  /** What was typed for the new secret before. The suggested names start with the name, if there is one. */
  name: string;
  projectId: string | null;
  note: string;
}

interface DialogData extends SecretsFromVaultData {
  /** Called for each secret, since the dialog can also be closed when only some of them are created. */
  onCreated: () => void;
}

@Component({
  selector: "app-sm-secrets-from-vault-dialog",
  templateUrl: "secrets-from-vault-dialog.component.html",
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecretsFromVaultDialogComponent {
  protected readonly data = inject<DialogData>(DIALOG_DATA);
  private readonly dialogRef = inject<DialogRef<boolean>>(DialogRef);
  private readonly formBuilder = inject(FormBuilder).nonNullable;
  private readonly i18nService = inject(I18nService);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly entryName = visibleText(this.data.picked[0].cipher.name);
  protected readonly loading = signal(true);
  /** The positions of those which are already saved. */
  protected readonly created = signal<ReadonlySet<number>>(new Set());
  private readonly existing = signal<SmSecretListItem[]>([]);

  protected readonly form = this.formBuilder.group({
    names: this.formBuilder.array(
      suggestNames(this.data.name.trim() || this.data.picked[0].cipher.name, this.data.picked).map(
        (name) => this.formBuilder.control(name, [Validators.required, notBlank]),
      ),
    ),
    projectId: this.data.projectId,
  });
  private readonly typed = toSignal(
    this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
    { initialValue: this.form.getRawValue() },
  );

  /** For each name, whether another secret of the project has it. `vwsm run` can't choose between them. */
  protected readonly taken = computed(() => {
    const { names, projectId } = this.typed();
    const existing = this.existing()
      .filter(({ project }) => (project?.id ?? null) === projectId)
      .map(({ originalName }) => originalName);
    return names.map(
      (name, index) =>
        existing.includes(name) || names.some((other, at) => at !== index && other === name),
    );
  });

  protected readonly guard = guardDialog(this.data.organizationId, () => this.form.dirty);
  private readonly owner = dialogOwner();

  constructor() {
    void this.load();
  }

  private async load() {
    try {
      await this.loadExisting();
      this.loading.set(false);
    } catch (error) {
      if (this.owner.isOpen()) {
        this.validationService.showError(error);
        await this.dialogRef.close();
      }
    }
  }

  private async loadExisting() {
    this.existing.set(await this.secretsManagerService.getSecrets(this.data.organizationId));
  }

  protected readonly submit = async () => {
    this.form.markAllAsTouched();
    if (!this.owner.isOpen() || this.loading() || this.guard.saving() || this.form.invalid) {
      return;
    }
    await this.guard.save(async () => {
      try {
        await this.createMissing();
      } catch (error) {
        if (!this.owner.isOpen()) {
          return;
        }
        // An answer can get lost after the secret was saved. Then its name is taken now, and the user sees that.
        await this.loadExisting().catch(() => {});
        throw error;
      }
    });
    if (!this.owner.isOpen()) {
      return;
    }
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t("smSecretsCreated", this.data.picked.length),
    });
    await this.dialogRef.close(true);
  };

  /** One after the other. After a failure, the next try goes on with the one which failed. */
  private async createMissing() {
    const { organizationId, picked, note, onCreated } = this.data;
    const { names, projectId } = this.form.getRawValue();
    for (const [index, { value, link }] of picked.entries()) {
      if (!this.owner.isOpen()) {
        return;
      }
      if (this.created().has(index)) {
        continue;
      }
      await this.secretsManagerService.createSecret(
        organizationId,
        { name: names[index], value, note, projectId, ...(link && { link }) },
        () => this.owner.isOpen(),
      );
      this.created.update((created) => new Set([...created, index]));
      this.form.controls.names.at(index).disable({ emitEvent: false });
      // All of them belong into the same project
      this.form.controls.projectId.disable({ emitEvent: false });
      onCreated();
    }
  }
}

/** Returns whether at least one secret was created. */
export async function createSecretsFromVault(
  dialogService: DialogService,
  data: SecretsFromVaultData,
  opened?: (ref: DialogRef<boolean>) => void,
): Promise<boolean> {
  let created = false;
  const dialog: DialogRef<boolean> = smDialog(
    data.organizationId,
    dialogService.open<boolean, DialogData>(SecretsFromVaultDialogComponent, {
      data: { ...data, onCreated: () => (created = true) },
    }),
  );
  opened?.(dialog);
  await firstValueFrom(dialog.closed);
  return created;
}
