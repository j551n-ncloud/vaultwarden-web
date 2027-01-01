import { DestroyRef, inject } from "@angular/core";
import { firstValueFrom } from "rxjs";

import { DialogRef, DialogService, SimpleDialogOptions } from "@bitwarden/components";

/** The open dialogs of the Secrets Manager with their organization, so that only those are closed when rights are lost. */
const opened = new Map<DialogRef<any, any>, string>();

/** Closes at once, without asking about unsaved changes. */
export function forceClose(ref: DialogRef<any, any>) {
  ref.closePredicate = undefined;
  ref.disableClose = false;
  void ref.close();
}

/** Every dialog which the Secrets Manager opens goes through here. */
export function smDialog<T extends DialogRef<any, any>>(organizationId: string, ref: T): T {
  if (ref) {
    opened.set(ref, organizationId);
    ref.closed?.subscribe(() => opened.delete(ref));
  }
  return ref;
}

/** Without an organization, all of them. */
export function closeSmDialogs(organizationId?: string) {
  // The one on top first
  for (const [ref, organization] of [...opened].reverse()) {
    if (organizationId === undefined || organization === organizationId) {
      opened.delete(ref);
      forceClose(ref);
    }
  }
}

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
  const closeOwn = () => {
    // The one on top first
    const refs = [...own].reverse();
    own.clear();
    refs.forEach(forceClose);
  };
  const end = () => {
    open = false;
    closeOwn();
  };
  inject(DestroyRef).onDestroy(end);
  return {
    isOpen: () => open,
    own: (ref) => {
      if (ref) {
        own.add(ref);
        ref.closed?.subscribe(() => own.delete(ref));
      }
      return ref;
    },
    closeOwn,
    end,
  };
}

/** Like `openSimpleDialog`, as a dialog of the Secrets Manager. */
export async function askSm(
  organizationId: string,
  dialogService: DialogService,
  options: SimpleDialogOptions,
  owner?: DialogOwner,
): Promise<boolean> {
  const ref = smDialog(organizationId, dialogService.openSimpleDialogRef(options));
  owner?.own(ref);
  return (await firstValueFrom(ref.closed, { defaultValue: false })) === true;
}
