import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";
import { of } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, ToastService } from "@bitwarden/components";

import { SecretCopyService } from "./secret-copy.service";
import { DialogOwner } from "./sm-dialogs";

describe("copying from a dialog", () => {
  const platformUtilsService = mock<PlatformUtilsService>();
  const dialogService = mock<DialogService>();
  let open: boolean;
  const owner = { isOpen: () => open, own: (ref: unknown) => ref } as DialogOwner;

  beforeEach(() => {
    open = true;
    mockReset(platformUtilsService);
    mockReset(dialogService);
    TestBed.configureTestingModule({
      providers: [
        { provide: DialogService, useValue: dialogService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: PlatformUtilsService, useValue: platformUtilsService },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
  });

  it("copies nothing which arrives after the dialog was closed", async () => {
    let arrive: (text: string) => void;
    const copying = TestBed.inject(SecretCopyService).copy(
      new Promise((resolve) => (arrive = resolve)),
      "value",
      owner,
    );

    open = false;
    arrive!("value");
    await copying;

    expect(platformUtilsService.copyToClipboard).not.toHaveBeenCalled();
  });

  it("copies nothing on a yes which comes after the dialog was closed", async () => {
    dialogService.openSimpleDialogRef.mockImplementation(() => {
      open = false;
      return { closed: of(true) } as never;
    });

    await TestBed.inject(SecretCopyService).copy(Promise.resolve("a\u0007"), "value", owner);

    expect(dialogService.openSimpleDialogRef).toHaveBeenCalled();
    expect(platformUtilsService.copyToClipboard).not.toHaveBeenCalled();
  });
});
