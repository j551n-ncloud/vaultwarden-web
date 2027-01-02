import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";
import { Subject } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, ToastService } from "@bitwarden/components";

import { SecretsManagerService } from "../shared/secrets-manager.service";

import { AccessTokensComponent } from "./access-tokens.component";

describe("access tokens", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const dialogService = mock<DialogService>();

  beforeEach(() => {
    mockReset(secretsManagerService);
    mockReset(dialogService);
    secretsManagerService.getAccessTokens.mockResolvedValue([]);
  });

  it("revokes nothing when the yes comes after it was destroyed", async () => {
    const closed = new Subject<boolean>();
    dialogService.openSimpleDialogRef.mockReturnValue({ closed, close: jest.fn() } as never);
    TestBed.configureTestingModule({
      providers: [
        { provide: DialogService, useValue: dialogService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
    TestBed.overrideComponent(AccessTokensComponent, { set: { template: "", imports: [] } });
    const fixture = TestBed.createComponent(AccessTokensComponent);
    fixture.componentRef.setInput("account", { id: "m1" });
    const revoking = (fixture.componentInstance as any).revoke({ id: "t1", name: "ci" });

    fixture.destroy();
    closed.next(true);
    closed.complete();
    await revoking;

    expect(secretsManagerService.revokeAccessToken).not.toHaveBeenCalled();
  });
});
