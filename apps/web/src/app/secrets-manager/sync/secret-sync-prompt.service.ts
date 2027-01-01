import { Dialog } from "@angular/cdk/dialog";
import { DatePipe } from "@angular/common";
import { inject, Injectable, LOCALE_ID } from "@angular/core";
import {
  debounceTime,
  concatMap,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  merge,
  of,
  Subject,
  switchMap,
  tap,
} from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { filterOutNullish } from "@bitwarden/common/vault/utils/observable-utilities";
import { DialogService, ToastService } from "@bitwarden/components";
import { LogService } from "@bitwarden/logging";

import { openSecretSyncDialog } from "./secret-sync-dialog.component";
import { SecretSyncService, SyncQuestion, SyncResult } from "./secret-sync.service";

const MAX_NAMES = 3;

const shortList = (names: string[]) => {
  const more = names.length - MAX_NAMES;
  return names.slice(0, MAX_NAMES).join(", ") + (more > 0 ? ` +${more}` : "");
};

const newestRevision = (entries: CipherView[]) =>
  entries.reduce((newest, { revisionDate }) => Math.max(newest, revisionDate.getTime()), 0);

/** This question about exactly these two values. */
const keyOf = ({ secret, entry }: SyncQuestion) =>
  [secret.id, secret.revisionDate, entry.revisionDate.getTime()].join();

/**
 * Syncs when the vault is opened and after each change of an entry, asks what the sync can't decide, and warns about
 * certificates once after each unlock.
 */
@Injectable({ providedIn: "root" })
export class SecretSyncPromptService {
  private readonly accountService = inject(AccountService);
  private readonly authService = inject(AuthService);
  private readonly cdkDialog = inject(Dialog);
  private readonly cipherService = inject(CipherService);
  private readonly dialogService = inject(DialogService);
  private readonly i18nService = inject(I18nService);
  private readonly logService = inject(LogService);
  private readonly secretSyncService = inject(SecretSyncService);
  private readonly toastService = inject(ToastService);
  private readonly datePipe = new DatePipe(inject(LOCALE_ID));

  private started = false;
  private warned = false;
  private unlockedUserId: UserId | null = null;
  private readonly requested = new Subject<void>();
  private readonly postponed = new Set<string>();

  /** Can be called by every page which needs it. */
  start() {
    if (this.started) {
      this.requested.next();
      return;
    }
    this.started = true;

    const unlockedUserId$ = this.accountService.activeAccount$.pipe(
      map((account) => account?.id),
      distinctUntilChanged(),
      switchMap((userId) =>
        userId == null
          ? of(null)
          : this.authService
              .authStatusFor$(userId)
              .pipe(map((status) => (status === AuthenticationStatus.Unlocked ? userId : null))),
      ),
      distinctUntilChanged(),
      tap((userId) => {
        this.unlockedUserId = userId;
        this.postponed.clear();
        this.warned = false;
      }),
    );
    const entriesChanged$ = unlockedUserId$.pipe(
      switchMap((userId) =>
        userId == null
          ? of(null)
          : this.cipherService.cipherViews$(userId).pipe(filterOutNullish(), map(newestRevision)),
      ),
      distinctUntilChanged(),
      filter((revision) => revision != null),
    );
    merge(entriesChanged$, this.requested)
      .pipe(
        debounceTime(1000),
        concatMap(() => this.run()),
      )
      .subscribe();
  }

  /** Asks again, also what was postponed. */
  askAgain() {
    this.postponed.clear();
    this.start();
  }

  private async run() {
    // A run can wait its turn while the user locks or logs out
    const runningFor = this.unlockedUserId;
    try {
      let question: SyncQuestion | undefined;
      do {
        if (runningFor == null || this.unlockedUserId !== runningFor) {
          return;
        }
        const result = await this.secretSyncService.sync();
        const { updated, questions } = result;
        // Not the names of somebody who has locked or logged out meanwhile
        if (this.unlockedUserId !== runningFor) {
          return;
        }
        this.showUpdated(updated);
        this.warnAboutExpiring(result);
        // One after the other, and with the values as they are then
        question = questions.find((question) => !this.postponed.has(keyOf(question)));
        if (question) {
          // Not on top of something the user is working on
          await firstValueFrom(this.cdkDialog.afterAllClosed);
          // The question contains values, and locking closes the other dialogs too
          if (this.unlockedUserId !== question.userId) {
            return;
          }
          // Also the Secrets Manager could have been switched off while waiting
          const off = await this.isOff(question);
          if (this.unlockedUserId !== question.userId) {
            return;
          }
          if (off) {
            continue;
          }
          const answered = await openSecretSyncDialog(this.dialogService, question);
          // A dialog which closed because of that was not postponed by the user
          if (!answered && !(await this.isOff(question))) {
            this.postponed.add(keyOf(question));
          }
        }
      } while (question);
    } catch (error) {
      // Cut off by locking or logging out, which is no fault
      if (this.unlockedUserId !== runningFor) {
        this.logService.info("Stopped syncing the connected secrets", error);
        return;
      }
      this.logService.error("Can't sync the connected secrets", error);
    }
  }

  private isOff({ secret, userId }: SyncQuestion) {
    return this.secretSyncService.isSwitchedOff(secret.organizationId, userId);
  }

  private showUpdated(names: string[]) {
    if (names.length === 0) {
      return;
    }
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t("smUpdatedFromVault", shortList(names)),
    });
  }

  private warnAboutExpiring({ userId, expiring, complete }: SyncResult) {
    // Not the names of somebody who has locked or logged out meanwhile
    if (this.warned || this.unlockedUserId !== userId) {
      return;
    }
    // When something failed and nothing was found, the next sync looks again
    this.warned = complete || expiring.length > 0;
    if (expiring.length === 0) {
      return;
    }
    const names = expiring.map(
      ({ name, date }) => `${name} (${this.datePipe.transform(date, "mediumDate")})`,
    );
    this.toastService.showToast({
      variant: "warning",
      message: this.i18nService.t("smExpiringSoon", shortList(names)),
    });
  }
}
