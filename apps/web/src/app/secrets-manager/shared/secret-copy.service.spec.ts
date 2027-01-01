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

  /** A clipboard which takes a promise, as the browsers do it. Returns what was written into it. */
  function clipboard() {
    const written: Blob[] = [];
    (globalThis as any).ClipboardItem = class {
      constructor(private readonly items: Record<string, Promise<Blob>>) {}
      getType(type: string) {
        return this.items[type];
      }
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        write: async ([item]: any[]) => {
          written.push(await item.getType("text/plain"));
        },
      },
    });
    return written;
  }

  afterEach(() => {
    delete (globalThis as any).ClipboardItem;
    delete (navigator as any).clipboard;
  });

  function copySlowly() {
    let arrive: (text: string) => void;
    const copying = TestBed.inject(SecretCopyService).copy(
      "o1",
      new Promise((resolve) => (arrive = resolve)),
      "value",
      owner,
    );
    return { copying, arrive: (text: string) => arrive(text) };
  }

  it("puts what arrives into the clipboard while the dialog is open", async () => {
    const written = clipboard();
    const { copying, arrive } = copySlowly();

    arrive("value");
    await copying;

    expect(written).toHaveLength(1);
  });

  it.each([true, false])(
    "copies nothing which arrives after the dialog was closed, with a clipboard for promises %s",
    async (takesPromises) => {
      const written = takesPromises ? clipboard() : [];
      const { copying, arrive } = copySlowly();

      open = false;
      arrive("value");
      await copying;

      expect(written).toEqual([]);
      expect(platformUtilsService.copyToClipboard).not.toHaveBeenCalled();
    },
  );

  it("copies nothing on a yes which comes after the dialog was closed", async () => {
    dialogService.openSimpleDialogRef.mockImplementation(() => {
      open = false;
      return { closed: of(true) } as never;
    });

    await TestBed.inject(SecretCopyService).copy("o1", Promise.resolve("a\u0007"), "value", owner);

    expect(dialogService.openSimpleDialogRef).toHaveBeenCalled();
    expect(platformUtilsService.copyToClipboard).not.toHaveBeenCalled();
  });
});
