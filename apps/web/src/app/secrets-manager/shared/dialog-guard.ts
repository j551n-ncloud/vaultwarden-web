import { Dialog } from "@angular/cdk/dialog";
import { afterNextRender, inject, signal, Signal } from "@angular/core";

import { CdkDialogRef, DialogRef, DialogService } from "@bitwarden/components";

import { askSm, dialogOwner } from "./sm-dialogs";

export interface DialogGuard {
  readonly saving: Signal<boolean>;
  /** Runs it once at a time. Until it is done, the dialog can't be closed. */
  save(action: () => Promise<void>): Promise<void>;
}

/**
 * For a dialog with something to save in this organization: asks before unsaved changes get lost. Call it in the constructor.
 *
 * The dialog closes with `true` when something was saved, then nothing is asked.
 */
export function guardDialog(organizationId: string, hasChanges: () => boolean): DialogGuard {
  const dialogRef = inject<DialogRef<boolean>>(DialogRef);
  const dialogService = inject(DialogService);
  const cdkDialog = inject(Dialog);
  const saving = signal(false);
  const owner = dialogOwner();
  let asking = false;

  dialogRef.closePredicate = async (saved) => {
    if (saved || !hasChanges()) {
      return true;
    }
    if (asking) {
      return false;
    }
    asking = true;
    try {
      return await askSm(
        organizationId,
        dialogService,
        {
          title: { key: "discardEditsTitle" },
          content: { key: "discardEditsConfirmation" },
          type: "danger",
          acceptButtonText: { key: "discardEdits" },
          cancelButtonText: { key: "backToEditing" },
        },
        owner,
      );
    } finally {
      asking = false;
    }
  };
  afterNextRender(() => askOutsideToo(dialogRef, cdkDialog));

  return {
    saving: saving.asReadonly(),
    save: async (action) => {
      if (saving()) {
        return;
      }
      saving.set(true);
      dialogRef.disableClose = true;
      try {
        await action();
      } finally {
        dialogRef.disableClose = false;
        saving.set(false);
      }
    },
  };
}

/**
 * A click beside the dialog, and Escape while no field has the focus, are handled by Angular's own dialog. It closes
 * without asking the `closePredicate`, so they must not get there. Locking the vault still closes the dialog at once.
 */
function askOutsideToo(dialogRef: DialogRef<boolean>, cdkDialog: Dialog) {
  if (!(dialogRef instanceof CdkDialogRef)) {
    return;
  }
  const base = dialogRef.cdkDialogRefBase;
  const { backdropElement, overlayElement } = base.overlayRef;
  const close = (event: Event) => {
    event.stopImmediatePropagation();
    if (!dialogRef.disableClose) {
      void dialogRef.close();
    }
  };
  // The focus stays in the dialog
  backdropElement?.addEventListener("mousedown", (event) => event.preventDefault());
  backdropElement?.addEventListener("click", close, { capture: true });
  overlayElement.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      close(event);
    }
  });
  // Nothing has the focus after the button which had it was removed, so the event doesn't get into the dialog
  const closeWithoutFocus = (event: KeyboardEvent) => {
    const onTop = cdkDialog.openDialogs.at(-1)?.id === base.id;
    if (event.key === "Escape" && event.target === document.body && onTop) {
      close(event);
    }
  };
  document.addEventListener("keydown", closeWithoutFocus, { capture: true });
  dialogRef.closed.subscribe(() =>
    document.removeEventListener("keydown", closeWithoutFocus, { capture: true }),
  );
}
