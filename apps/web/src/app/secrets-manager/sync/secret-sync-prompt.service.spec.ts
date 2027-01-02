import { Dialog } from "@angular/cdk/dialog";
import { TestBed } from "@angular/core/testing";
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, Subject } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { DialogService, ToastService } from "@bitwarden/components";
import { LogService } from "@bitwarden/logging";

import { SecretSyncPromptService } from "./secret-sync-prompt.service";
import { SecretSyncService, SyncQuestion } from "./secret-sync.service";

const question = (id: string, revisionDate = "1") =>
  ({
    userId: "user",
    secret: { id, revisionDate },
    entry: { revisionDate: new Date(0) },
  }) as unknown as SyncQuestion;

const nothing = {
  userId: "user" as UserId,
  updated: [] as string[],
  questions: [] as SyncQuestion[],
  expiring: [] as { name: string; date: Date }[],
  complete: true,
};

describe("SecretSyncPromptService", () => {
  let service: SecretSyncPromptService;
  let dialogService: MockProxy<DialogService>;
  let secretSyncService: MockProxy<SecretSyncService>;
  let toastService: MockProxy<ToastService>;
  let closed: Subject<boolean | undefined>;
  let logService: MockProxy<LogService>;
  const account$ = new BehaviorSubject<{ id: string } | null>({ id: "user" });
  const status$ = new BehaviorSubject(AuthenticationStatus.Unlocked);
  const entries$ = new BehaviorSubject<{ revisionDate: Date }[] | null>(null);
  const noDialogOpen$ = new BehaviorSubject<void>(undefined);

  const wait = () => jest.advanceTimersByTimeAsync(1100);
  const answer = async (value: boolean | undefined) => {
    closed.next(value);
    closed.complete();
    await jest.advanceTimersByTimeAsync(0);
  };
  const asked = () => dialogService.open.mock.calls.map(([, config]: any) => config.data.secret.id);

  beforeEach(() => {
    jest.useFakeTimers();
    status$.next(AuthenticationStatus.Unlocked);
    account$.next({ id: "user" });
    logService = mock<LogService>();
    entries$.next([{ revisionDate: new Date(1) }]);
    dialogService = mock<DialogService>();
    dialogService.open.mockImplementation((): any => ({ closed: (closed = new Subject()) }));
    secretSyncService = mock<SecretSyncService>();
    secretSyncService.sync.mockResolvedValue(nothing);
    toastService = mock<ToastService>();
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: account$ } },
        { provide: AuthService, useValue: { authStatusFor$: () => status$ } },
        { provide: CipherService, useValue: { cipherViews$: () => entries$ } },
        { provide: Dialog, useValue: { afterAllClosed: noDialogOpen$ } },
        { provide: DialogService, useValue: dialogService },
        {
          provide: I18nService,
          useValue: { t: (key: string, ...values: string[]) => [key, ...values].join() },
        },
        { provide: LogService, useValue: logService },
        { provide: SecretSyncService, useValue: secretSyncService },
        { provide: ToastService, useValue: toastService },
      ],
    });
    service = TestBed.inject(SecretSyncPromptService);
  });

  afterEach(() => jest.useRealTimers());

  it("syncs when it starts and after a change of an entry, but not for anything else", async () => {
    service.start();
    await wait();
    expect(secretSyncService.sync).toHaveBeenCalledTimes(1);
    entries$.next([{ revisionDate: new Date(1) }]);
    await wait();
    expect(secretSyncService.sync).toHaveBeenCalledTimes(1);
    entries$.next([{ revisionDate: new Date(1) }, { revisionDate: new Date(2) }]);
    await wait();
    expect(secretSyncService.sync).toHaveBeenCalledTimes(2);
  });

  it("does nothing while the vault is locked", async () => {
    status$.next(AuthenticationStatus.Locked);
    service.start();
    await wait();
    expect(secretSyncService.sync).not.toHaveBeenCalled();
    status$.next(AuthenticationStatus.Unlocked);
    await wait();
    expect(secretSyncService.sync).toHaveBeenCalledTimes(1);
  });

  it("doesn't sync what was waiting when the user logged out meanwhile", async () => {
    service.start();
    await wait();
    service.start();
    account$.next(null);
    await wait();
    expect(secretSyncService.sync).toHaveBeenCalledTimes(1);
    expect(logService.error).not.toHaveBeenCalled();
  });

  it("logs no error for a sync which the logout cut off", async () => {
    let fail!: (error: Error) => void;
    secretSyncService.sync.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    service.start();
    await wait();
    account$.next(null);
    fail(new Error("Null or undefined account"));
    await wait();
    expect(logService.error).not.toHaveBeenCalled();
  });

  it("doesn't sync again after a question which the logout closed", async () => {
    secretSyncService.sync.mockResolvedValue({ ...nothing, questions: [question("a")] });
    service.start();
    await wait();
    account$.next(null);
    await answer(undefined);
    expect(secretSyncService.sync).toHaveBeenCalledTimes(1);
    expect(logService.error).not.toHaveBeenCalled();
  });

  it("doesn't ask when the vault was locked meanwhile", async () => {
    let finish!: (result: typeof nothing) => void;
    secretSyncService.sync.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    service.start();
    await wait();
    status$.next(AuthenticationStatus.Locked);
    finish({ ...nothing, questions: [question("a")] });
    await wait();
    expect(dialogService.open).not.toHaveBeenCalled();
  });

  it("asks one after the other, and not again what was postponed", async () => {
    secretSyncService.sync
      .mockResolvedValueOnce({ ...nothing, questions: [question("a"), question("b")] })
      .mockResolvedValue({ ...nothing, questions: [question("b")] });
    service.start();
    await wait();
    expect(asked()).toEqual(["a"]);
    await answer(true);
    expect(asked()).toEqual(["a", "b"]);
    await answer(undefined);
    service.start();
    await wait();
    expect(asked()).toEqual(["a", "b"]);

    // But when the user wants to, or when there is a newer value
    service.askAgain();
    await wait();
    await answer(undefined);
    secretSyncService.sync.mockResolvedValue({ ...nothing, questions: [question("b", "2")] });
    service.start();
    await wait();
    expect(asked()).toEqual(["a", "b", "b", "b"]);
  });

  it("doesn't ask when the Secrets Manager was switched off while it waited", async () => {
    secretSyncService.sync.mockResolvedValueOnce({ ...nothing, questions: [question("a")] });
    // Another dialog is open
    const allClosed = new Subject<void>();
    (TestBed.inject(Dialog) as any).afterAllClosed = allClosed;
    secretSyncService.isSwitchedOff.mockResolvedValue(false);
    service.start();
    await wait();
    secretSyncService.isSwitchedOff.mockResolvedValue(true);
    allClosed.next();
    await wait();
    expect(dialogService.open).not.toHaveBeenCalled();
    // The next sync skips the organization
    expect(secretSyncService.sync).toHaveBeenCalledTimes(2);
  });

  it("goes on after an error", async () => {
    secretSyncService.sync.mockRejectedValueOnce(new Error("offline"));
    service.start();
    await wait();
    service.start();
    await wait();
    expect(secretSyncService.sync).toHaveBeenCalledTimes(2);
  });

  it("says which secrets were updated", async () => {
    secretSyncService.sync.mockResolvedValue({
      ...nothing,
      updated: ["A", "B", "C", "D", "E"],
    });
    service.start();
    await wait();
    expect(toastService.showToast.mock.calls).toEqual([
      [{ variant: "success", message: "smUpdatedFromVault,A, B, C +2" }],
    ]);
  });

  describe("certificates which run out soon", () => {
    const expiring = ["A", "B", "C", "D"].map((name) => ({
      name,
      date: new Date("2027-01-05T12:00:00Z"),
    }));
    const warnings = () =>
      toastService.showToast.mock.calls.filter(([{ variant }]) => variant === "warning");
    const unlockAgain = async () => {
      status$.next(AuthenticationStatus.Locked);
      status$.next(AuthenticationStatus.Unlocked);
      await wait();
    };

    it("warns once after each unlock", async () => {
      secretSyncService.sync.mockResolvedValue({ ...nothing, expiring });
      service.start();
      await wait();
      service.askAgain();
      await wait();
      expect(warnings()).toEqual([
        [
          {
            variant: "warning",
            message: "smExpiringSoon,A (Jan 5, 2027), B (Jan 5, 2027), C (Jan 5, 2027) +1",
          },
        ],
      ]);

      await unlockAgain();
      expect(warnings()).toHaveLength(2);
    });

    it("warns later when the first sync failed", async () => {
      secretSyncService.sync
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce({ ...nothing, complete: false })
        .mockResolvedValue({ ...nothing, expiring });
      service.start();
      await wait();
      service.start();
      await wait();
      expect(warnings()).toHaveLength(0);
      service.start();
      await wait();
      expect(warnings()).toHaveLength(1);
    });

    it("doesn't warn later about what was added after the vault was opened", async () => {
      service.start();
      await wait();
      secretSyncService.sync.mockResolvedValue({ ...nothing, expiring });
      service.start();
      await wait();
      expect(warnings()).toHaveLength(0);
    });

    it("shows no names of somebody else", async () => {
      secretSyncService.sync.mockResolvedValue({
        ...nothing,
        userId: "other" as UserId,
        expiring,
      });
      service.start();
      await wait();
      expect(warnings()).toHaveLength(0);
    });

    it("shows nothing when the vault was locked meanwhile", async () => {
      let finish!: (result: typeof nothing) => void;
      secretSyncService.sync.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      service.start();
      await wait();
      status$.next(AuthenticationStatus.Locked);
      finish({ ...nothing, expiring });
      await wait();
      expect(warnings()).toHaveLength(0);
    });
  });

  it("doesn't ask when the vault was locked while it looked at the switch", async () => {
    secretSyncService.sync.mockResolvedValueOnce({ ...nothing, questions: [question("a")] });
    secretSyncService.isSwitchedOff.mockImplementation(async () => {
      status$.next(AuthenticationStatus.Locked);
      return false;
    });
    service.start();
    await wait();
    expect(dialogService.open).not.toHaveBeenCalled();
  });

  it("names no updated secrets after locking", async () => {
    secretSyncService.sync.mockImplementation(async () => {
      status$.next(AuthenticationStatus.Locked);
      return { ...nothing, updated: ["A"] };
    });
    service.start();
    await wait();
    expect(toastService.showToast).not.toHaveBeenCalled();
  });
});
