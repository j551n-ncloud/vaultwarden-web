import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";
import { BehaviorSubject } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DIALOG_DATA, DialogRef } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SmNamesService } from "../shared/sm-names.service";
import { SmRights, SmRightsService } from "../shared/sm-rights";

import { SecretSyncDialogComponent } from "./secret-sync-dialog.component";
import { SecretSyncService } from "./secret-sync.service";

describe("sync question", () => {
  const passwordRepromptService = mock<PasswordRepromptService>();
  const secretSyncService = mock<SecretSyncService>();
  const smNamesService = mock<SmNamesService>();
  const dialogRef = mock<DialogRef>();
  let rights: BehaviorSubject<SmRights>;
  let off: BehaviorSubject<boolean>;

  beforeEach(() => {
    mockReset(passwordRepromptService);
    mockReset(secretSyncService);
    mockReset(dialogRef);
    smNamesService.machineAccounts.mockResolvedValue(new Map());
    rights = new BehaviorSubject(new SmRights(true));
    off = new BehaviorSubject(false);
  });

  function open() {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: DIALOG_DATA,
          useValue: {
            secret: {
              organizationId: "o1",
              value: "a",
              link: { field: "password", secretChangedByMachineAccountId: "m1" },
            },
            entry: { name: "Shop" },
            vaultValue: "b",
          },
        },
        { provide: DialogRef, useValue: dialogRef },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: PasswordRepromptService, useValue: passwordRepromptService },
        { provide: SecretSyncService, useValue: secretSyncService },
        { provide: SmNamesService, useValue: smNamesService },
        { provide: SmRightsService, useValue: { rights$: () => rights, off$: () => off } },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
    TestBed.overrideComponent(SecretSyncDialogComponent, { set: { template: "", imports: [] } });
    return TestBed.createComponent(SecretSyncDialogComponent);
  }

  it("shows the values with what can't be seen written out", () => {
    const dialog = open().componentInstance as any;
    dialog.question.secret.value = "a\u{e0041}";
    dialog.valuesShown.set(true);

    expect(dialog.values()[0].text).toBe("a⟨U+E0041⟩");
  });

  it("closes when the right to connect is taken away", () => {
    open();
    expect(dialogRef.close).not.toHaveBeenCalled();

    rights.next(new SmRights(false));

    expect(dialogRef.close).toHaveBeenCalled();
  });

  it("closes when the Secrets Manager is switched off", () => {
    open();
    expect(dialogRef.close).not.toHaveBeenCalled();

    off.next(true);

    expect(dialogRef.close).toHaveBeenCalled();
  });

  it.each(["destroyed", "demoted"])(
    "writes nothing when the master password is given after it was %s",
    async (how) => {
      let give: (given: boolean) => void;
      passwordRepromptService.passwordRepromptCheck.mockReturnValue(
        new Promise((resolve) => (give = resolve)),
      );
      const fixture = open();
      const answering = (fixture.componentInstance as any).useVaultValue();

      if (how === "destroyed") {
        fixture.destroy();
      } else {
        rights.next(new SmRights(false));
      }
      give!(true);
      await answering;

      expect(secretSyncService.useVaultValue).not.toHaveBeenCalled();
    },
  );
});
