import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { firstValueFrom } from "rxjs";

import { DIALOG_DATA, DialogRef, DialogService } from "@bitwarden/components";

import { SharedModule } from "../../shared";

import { SmEntry } from "./secrets-manager.models";
import { smDialog } from "./sm-dialogs";

export interface ConfirmDialogData {
  titleKey: string;
  textKey: string;
  acceptKey: string;
  entries: (SmEntry & { project?: { name: string } | null })[];
}

/** Like the simple dialog of the vault, but with a list: names can contain commas, spaces and line breaks. */
@Component({
  selector: "app-sm-confirm-dialog",
  template: `
    <bit-simple-dialog>
      <span bitDialogTitle>{{ data.titleKey | i18n }}</span>
      <div bitDialogContent>
        <ul class="tw-mb-4 tw-max-h-60 tw-list-none tw-overflow-y-auto tw-p-0">
          @for (entry of data.entries; track entry.id) {
            <li class="tw-mb-1">
              <span class="tw-whitespace-pre-wrap tw-break-all tw-font-medium">{{
                entry.name
              }}</span>
              @if (entry.originalName == null) {
                <span class="tw-text-sm tw-text-muted"> {{ entry.id }}</span>
              }
              @if (entry.project) {
                <span class="tw-text-sm tw-text-muted"> ({{ entry.project.name }})</span>
              }
            </li>
          }
        </ul>
        {{ data.textKey | i18n }}
      </div>
      <ng-container bitDialogFooter>
        <button type="button" bitButton buttonType="danger" [bitDialogClose]="true">
          {{ data.acceptKey | i18n }}
        </button>
        <button type="button" bitButton buttonType="secondary" [bitDialogClose]="false">
          {{ "cancel" | i18n }}
        </button>
      </ng-container>
    </bit-simple-dialog>
  `,
  imports: [SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmDialogComponent {
  protected readonly data = inject<ConfirmDialogData>(DIALOG_DATA);
}

export async function confirmFor(
  dialogService: DialogService,
  data: ConfirmDialogData,
): Promise<boolean> {
  const dialogRef: DialogRef<boolean> = smDialog(
    // All entries are of the same organization
    data.entries[0].organizationId,
    dialogService.open<boolean>(ConfirmDialogComponent, { data }),
  );
  return (await firstValueFrom(dialogRef.closed)) === true;
}
