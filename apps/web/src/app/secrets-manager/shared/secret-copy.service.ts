import { inject, Injectable } from "@angular/core";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, ToastService } from "@bitwarden/components";

import { askSm, DialogOwner } from "./sm-dialogs";
import { hasControlCharacters, hasHiddenCharacters } from "./visible-text";

class NotCopied extends Error {}

type Label = "value" | "name" | "accessToken";

/** Copies text which isn't on the screen and which a machine account may have written. */
@Injectable({ providedIn: "root" })
export class SecretCopyService {
  private readonly dialogService = inject(DialogService);
  private readonly i18nService = inject(I18nService);
  private readonly platformUtilsService = inject(PlatformUtilsService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  private newest = 0;

  /** Call it directly in the click, before any waiting. `null` is a text which can't be decrypted. */
  async copy(
    /** Of what is copied. */
    organizationId: string,
    text: Promise<string | null>,
    label: Label = "value",
    /** The dialog it was copied from. Nothing is copied or asked for it once it is gone. */
    owner?: DialogOwner,
  ): Promise<void> {
    const request = ++this.newest;
    // A slow answer must not replace what was copied after it
    const isNewest = () => request === this.newest && owner?.isOpen() !== false;
    const isSuspicious = label === "name" ? hasHiddenCharacters : hasControlCharacters;
    try {
      const copied = this.write(text, (content) => isNewest() && !isSuspicious(content));
      const content = await text;
      if (!isNewest()) {
        return;
      }
      if (content == null) {
        throw new Error(this.i18nService.t("errorCannotDecrypt"));
      }
      let done: boolean;
      if (isSuspicious(content)) {
        const confirmed = await askSm(
          organizationId,
          this.dialogService,
          {
            title: { key: "smControlCharactersTitle" },
            content: { key: "smControlCharactersDesc" },
            type: "warning",
            acceptButtonText: { key: "copy" },
          },
          owner,
        );
        if (!confirmed || !isNewest()) {
          return;
        }
        done = await this.write(Promise.resolve(content), () => true);
      } else {
        done =
          (await copied) || (isNewest() && !!this.platformUtilsService.copyToClipboard(content));
      }
      if (!isNewest()) {
        return;
      }
      if (!done) {
        throw new Error(this.i18nService.t("smNotCopied"));
      }
      this.toastService.showToast({
        variant: "success",
        message: this.i18nService.t("valueCopied", this.i18nService.t(label)),
      });
    } catch (error) {
      if (owner?.isOpen() !== false) {
        this.validationService.showError(error);
      }
    }
  }

  /**
   * Safari only allows it directly in the click, but takes a promise there. It also keeps the line breaks as they are,
   * unlike `copyToClipboard`.
   */
  private async write(
    text: Promise<string | null>,
    isAllowed: (content: string) => boolean,
  ): Promise<boolean> {
    // Otherwise it would count as not handled if the lines below throw first
    text.catch(() => {});
    try {
      const blob = text.then((content) => {
        if (content == null || !isAllowed(content)) {
          throw new NotCopied();
        }
        return new Blob([content], { type: "text/plain" });
      });
      blob.catch(() => {});
      const item = new ClipboardItem({ "text/plain": blob });
      // Its own promise stays without a handler when the browser refuses the clipboard
      item.getType("text/plain").catch(() => {});
      await navigator.clipboard.write([item]);
      return true;
    } catch {
      return false;
    }
  }
}
