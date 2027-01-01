import { Subject } from "rxjs";

import { DialogRef, DialogService } from "@bitwarden/components";

import { askSm, closeSmDialogs, smDialog } from "./sm-dialogs";

const dialog = () => {
  const closed = new Subject<boolean>();
  return {
    closed,
    disableClose: true,
    closePredicate: async () => false,
    close: jest.fn(() => closed.complete()),
  } as unknown as DialogRef<boolean> & { closed: Subject<boolean>; close: jest.Mock };
};

describe("dialogs of the Secrets Manager", () => {
  beforeEach(() => closeSmDialogs());

  it("closes its own ones without asking, and no others", () => {
    const ours = dialog();
    const other = dialog();
    smDialog(ours);

    closeSmDialogs();

    expect(ours.close).toHaveBeenCalled();
    expect(ours.disableClose).toBe(false);
    expect(ours.closePredicate).toBeUndefined();
    expect(other.close).not.toHaveBeenCalled();
  });

  it("forgets those which were closed", () => {
    const ours = dialog();
    smDialog(ours);
    ours.closed.next(true);

    closeSmDialogs();

    expect(ours.close).not.toHaveBeenCalled();
  });

  it("closes a question too, which then counts as no", async () => {
    const question = dialog();
    const dialogService = { openSimpleDialogRef: () => question } as unknown as DialogService;
    const answer = askSm(dialogService, { title: "t", content: "c", type: "warning" });

    closeSmDialogs();

    await expect(answer).resolves.toBe(false);
  });
});
