import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";
import { of, Subject } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SecretCopyService } from "../shared/secret-copy.service";
import { SmSecret } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmNamesService } from "../shared/sm-names.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";
import { controlsOf, renderTemplateOf } from "../shared/template-stubs";

import { SecretVersionsDialogComponent } from "./secret-versions-dialog.component";

describe("earlier values of a secret, for a member", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const smNamesService = mock<SmNamesService>();
  const validationService = mock<ValidationService>();

  let synced: Subject<void>;
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    synced = new Subject();
    mockReset(secretsManagerService);
    mockReset(smNamesService);
    mockReset(validationService);
    secretsManagerService.getSecretVersions.mockResolvedValue([
      {
        id: "v1",
        value: "old",
        date: "2027-01-01",
        editorMachineAccountId: null,
        editorOrganizationUserId: "member",
        fromVault: false,
      },
    ]);
  });

  async function open(changes: Partial<SmSecret>) {
    secretsManagerService.getSecret.mockResolvedValue({
      id: "s1",
      value: "new",
      creationDate: "2027-01-01",
      link: null,
      ...changes,
    } as SmSecret);
    const dialogRef = mock<DialogRef>();
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: { id: "s1", organizationId: "o1", name: "NAME" } },
        { provide: DialogRef, useValue: dialogRef },
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user" }) } },
        { provide: CipherService, useValue: mock<CipherService>() },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: PasswordRepromptService, useValue: mock<PasswordRepromptService>() },
        { provide: SecretCopyService, useValue: mock<SecretCopyService>() },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: SmNamesService, useValue: smNamesService },
        {
          provide: SmRightsService,
          useValue: { rights: async () => new SmRights(false), changes$: () => synced },
        },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: validationService },
      ],
    });
    renderTemplateOf(SecretVersionsDialogComponent);
    const fixture = TestBed.createComponent(SecretVersionsDialogComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return {
      element: fixture.nativeElement as HTMLElement,
      component: fixture.componentInstance as any,
      dialogRef,
      fixture,
    };
  }

  it("shows a value with what can't be seen written out", async () => {
    const { element, component, fixture } = await open({ value: "ne\u200fw" });

    component.rows.update((rows: any[]) => rows.map((row) => ({ ...row, shown: true })));
    fixture.detectChanges();

    expect(element.textContent).toContain("ne⟨U+200F⟩w");
  });

  it("asks for no names and shows no editors", async () => {
    const { element } = await open({ write: true });

    expect(smNamesService.members).not.toHaveBeenCalled();
    expect(smNamesService.machineAccounts).not.toHaveBeenCalled();
    expect(element.textContent).not.toContain("smSetBy");
    expect(controlsOf(element)).toContain("restoreThisVersion");
  });

  it.each([{ write: false }, { write: true, connected: true }])(
    "offers no restore for %j",
    async (changes) => {
      const { element, component } = await open(changes);

      expect(controlsOf(element)).toContain("copySecretValue");
      expect(controlsOf(element)).not.toContain("restoreThisVersion");

      await component.restore({ versionId: "v1" });
      expect(TestBed.inject(DialogService).openSimpleDialogRef).not.toHaveBeenCalled();
      expect(secretsManagerService.restoreSecretVersion).not.toHaveBeenCalled();
    },
  );

  it("closes with the error when it is refused", async () => {
    const refused = new ErrorResponse(null, 404);
    secretsManagerService.getSecretVersions.mockRejectedValue(refused);

    const { dialogRef } = await open({ write: true });

    expect(validationService.showError).toHaveBeenCalledWith(refused);
    expect(dialogRef.close).toHaveBeenCalled();
  });

  async function sync(items: unknown[]) {
    secretsManagerService.getSecrets.mockResolvedValue(items as never);
    synced.next();
    await settle();
  }

  /** The question whether to restore, which is answered later. With `deaf`, closing it does not stop the answer. */
  function slowQuestion(deaf = false) {
    const closed = new Subject<boolean>();
    const question = { closed, close: jest.fn(() => (deaf ? undefined : closed.complete())) };
    (TestBed.inject(DialogService).openSimpleDialogRef as jest.Mock).mockReturnValue(question);
    return { question, answer: () => (closed.next(true), closed.complete()) };
  }

  it("closes when the secret is gone from the list", async () => {
    const { dialogRef } = await open({ write: true });

    await sync([]);

    expect(dialogRef.close).toHaveBeenCalled();
  });

  it("offers no restore anymore when write becomes read", async () => {
    const { component, element, fixture, dialogRef } = await open({ write: true });
    const { question } = slowQuestion();
    const restoring = component.restore({ versionId: "v1" });

    await sync([{ id: "s1", write: false }]);
    fixture.detectChanges();
    await restoring;

    expect(question.close).toHaveBeenCalled();
    expect(controlsOf(element)).not.toContain("restoreThisVersion");
    expect(dialogRef.close).not.toHaveBeenCalled();
    expect(secretsManagerService.restoreSecretVersion).not.toHaveBeenCalled();
    expect(secretsManagerService.getSecretVersions).toHaveBeenCalledTimes(1);
  });

  it("keeps a question which only reads when write becomes read", async () => {
    const { component } = await open({ write: true });
    const question = { closed: new Subject<boolean>(), close: jest.fn() };
    (TestBed.inject(SecretCopyService).copy as jest.Mock).mockImplementation(
      async (_organization, _text, _label, owner) => {
        owner.own(question);
      },
    );
    await component.copy({ type: "version", value: "old" });

    await sync([{ id: "s1", write: false }]);

    expect(question.close).not.toHaveBeenCalled();

    await sync([]);

    expect(question.close).toHaveBeenCalled();
  });

  it.each([new Error("offline"), new ErrorResponse(null, 500), new ErrorResponse(null, 429)])(
    "stays when the rights can't be read (%s)",
    async (failed) => {
      const { dialogRef, component } = await open({ write: true });
      secretsManagerService.getSecrets.mockRejectedValue(failed);

      synced.next();
      await settle();

      expect(dialogRef.close).not.toHaveBeenCalled();
      expect(component.rows()).toHaveLength(2);
      expect(validationService.showError).not.toHaveBeenCalled();
    },
  );

  it("hides the values and asks again after a pause while the rights are not known", async () => {
    const { component, dialogRef } = await open({ write: true });
    jest.useFakeTimers();
    try {
      await component.toggle(component.rows()[0]);
      expect(component.rows()[0].shown).toBe(true);
      secretsManagerService.getSecrets.mockRejectedValueOnce(new Error("offline"));
      secretsManagerService.getSecrets.mockResolvedValue([]);

      synced.next();
      await jest.advanceTimersByTimeAsync(0);

      expect(component.rows()[0].shown).toBe(false);
      await component.toggle(component.rows()[0]);
      await component.copy(component.rows()[0]);
      expect(component.rows()[0].shown).toBe(false);
      expect(TestBed.inject(SecretCopyService).copy).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(2000);

      expect(dialogRef.close).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("says so when the server refuses a restore", async () => {
    const { component, dialogRef } = await open({ write: true });
    const closed = new Subject<boolean>();
    (TestBed.inject(DialogService).openSimpleDialogRef as jest.Mock).mockReturnValue({
      closed,
      close: jest.fn(),
    });
    secretsManagerService.restoreSecretVersion.mockRejectedValue(new ErrorResponse(null, 404));

    const restoring = component.restore({ versionId: "v1" });
    closed.next(true);
    closed.complete();
    await restoring;

    expect(TestBed.inject(ToastService).showToast).toHaveBeenCalledWith({
      variant: "error",
      message: "smRestoreRefused",
    });
    expect(dialogRef.close).not.toHaveBeenCalled();
  });

  it("closes when the reread says not found", async () => {
    const { dialogRef } = await open({ write: true });
    secretsManagerService.getSecrets.mockRejectedValue(new ErrorResponse(null, 404));

    synced.next();
    await settle();

    expect(dialogRef.close).toHaveBeenCalled();
  });

  it("restores nothing when the yes comes after it was destroyed", async () => {
    const { component, fixture } = await open({ write: true });
    // Otherwise the yes never arrives, and the check after it is not tried
    const { answer } = slowQuestion(true);
    const restoring = component.restore({ versionId: "v1" });

    fixture.destroy();
    answer();
    await restoring;

    expect(secretsManagerService.restoreSecretVersion).not.toHaveBeenCalled();
  });

  it("tells a restore which waits not to send once write is gone", async () => {
    const { component } = await open({ write: true });
    const { answer } = slowQuestion();
    let wanted: () => boolean;
    let refuse: () => void;
    secretsManagerService.restoreSecretVersion.mockImplementation(
      (_, __, stillWanted) =>
        new Promise((_, reject) => {
          wanted = stillWanted!;
          refuse = () => reject(new Error("not wanted"));
        }),
    );
    const restoring = component.restore({ versionId: "v1" });
    answer();
    await settle();
    expect(wanted!()).toBe(true);

    await sync([{ id: "s1", write: false }]);

    expect(wanted!()).toBe(false);
    refuse!();
    await restoring;
    expect(validationService.showError).not.toHaveBeenCalled();
  });
});
