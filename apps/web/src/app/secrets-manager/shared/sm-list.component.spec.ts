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
    const load = jest.spyOn(ListComponent.prototype as any, "load");
    const fixture = TestBed.createComponent(ListComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    params.next({ organizationId: "off" });
    await fixture.whenStable();

    expect(load).toHaveBeenLastCalledWith({ organizationId: "off" });
    // Nothing of the organization before stays
    expect((fixture.componentInstance as any).dataSource.data).toEqual([]);
    expect(validationService.showError).not.toHaveBeenCalled();
  });

  it("unticks a row which can't be selected anymore", async () => {
    let writable = true;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { params: of({ organizationId: "on" }), queryParamMap: EMPTY },
        },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: mock<I18nService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
        {
          provide: SmRightsService,
          useValue: { rights$: () => of(new SmRights(false)), changes$: () => EMPTY },
        },
      ],
    });
    const fixture = TestBed.createComponent(ListComponent);
    const list = fixture.componentInstance as any;
    list.selectable = () => writable;
    fixture.detectChanges();
    await fixture.whenStable();
    list.dataSource.data[0].checked = true;

    writable = false;
    list.refresh();
    await fixture.whenStable();

    expect(list.selected()).toEqual([]);
  });
});
