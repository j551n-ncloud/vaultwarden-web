import { ChangeDetectionStrategy, Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, EMPTY, of } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, ToastService } from "@bitwarden/components";

import { SmSwitchedOffError } from "./secrets-manager.service";
import { SmListComponent } from "./sm-list.component";
import { SmRights, SmRightsService } from "./sm-rights";

@Component({ template: "", changeDetection: ChangeDetectionStrategy.OnPush })
class ListComponent extends SmListComponent<{ id: string; name: string }> {
  protected async load({ organizationId }: { organizationId: string }) {
    if (organizationId === "off") {
      throw new SmSwitchedOffError();
    }
    return [{ id: organizationId, name: "a" }];
  }
}

describe("SmListComponent", () => {
  it("says nothing when the chosen organization has the Secrets Manager off", async () => {
    const params = new BehaviorSubject({ organizationId: "on" });
    const validationService = mock<ValidationService>();
    TestBed.configureTestingModule({
      providers: [
        { provide: ActivatedRoute, useValue: { params, queryParamMap: EMPTY } },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: mock<I18nService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: validationService },
        {
          provide: SmRightsService,
          useValue: { rights$: () => of(new SmRights(true)), changes$: () => EMPTY },
        },
      ],
    });
    const fixture = TestBed.createComponent(ListComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    params.next({ organizationId: "off" });
    await fixture.whenStable();

    expect(validationService.showError).not.toHaveBeenCalled();
  });
});
