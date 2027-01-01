import { DestroyRef, inject } from "@angular/core";
import { firstValueFrom } from "rxjs";

import { DialogRef, DialogService, SimpleDialogOptions } from "@bitwarden/components";

/** The open dialogs of the Secrets Manager, so that only those are closed when rights are lost. */
const opened = new Set<DialogRef<any, any>>();

function remember(set: Set<DialogRef<any, any>>, ref: DialogRef<any, any>) {
  if (ref) {
    set.add(ref);
    ref.closed?.subscribe(() => set.delete(ref));
  }
}

/** Closes at once, without asking about unsaved changes. */
export function forceClose(ref: DialogRef<any, any>) {
  ref.closePredicate = undefined;
  ref.disableClose = false;
  void ref.close();
}

function closeEach(set: Set<DialogRef<any, any>>) {
  // The one on top first
  const refs = [...set].reverse();
  set.clear();
  refs.forEach(forceClose);
}

/** Every dialog which the Secrets Manager opens goes through here. */
export function smDialog<T extends DialogRef<any, any>>(ref: T): T {
  remember(opened, ref);
  return ref;
}

export const closeSmDialogs = () => closeEach(opened);

/** A dialog or page: whether it is still there, and the dialogs which go away with it. */
export interface DialogOwner {
  isOpen(): boolean;
  own<T extends DialogRef<any, any>>(ref: T): T;
  closeOwn(): void;
  /** For a dialog which closes itself: from now on, nothing more is done for it. */
  end(): void;
}

/** Call it in an injection context. */
export function dialogOwner(): DialogOwner {
  const own = new Set<DialogRef<any, any>>();
  let open = true;
  const end = () => {
    open = false;
    closeEach(own);
  };
  inject(DestroyRef).onDestroy(end);
  return {
    isOpen: () => open,
    own: (ref) => {
      remember(own, ref);
      return ref;
    },
    closeOwn: () => closeEach(own),
    end,
  };
}

/** Like `openSimpleDialog`, as a dialog of the Secrets Manager. */
export async function askSm(
  dialogService: DialogService,
  options: SimpleDialogOptions,
  owner?: DialogOwner,
): Promise<boolean> {
  const ref = smDialog(dialogService.openSimpleDialogRef(options));
  owner?.own(ref);
  return (await firstValueFrom(ref.closed, { defaultValue: false })) === true;
}
