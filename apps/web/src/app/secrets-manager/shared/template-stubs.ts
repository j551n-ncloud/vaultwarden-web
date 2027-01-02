// Test stand-ins, loaded with the compiler at run time, which knows no signal inputs
/* eslint-disable @angular-eslint/prefer-signals, @angular-eslint/prefer-on-push-component-change-detection */
// Only for specs which render a real template: stand-ins for the parts of the component library which would draw
// nothing in jsdom, or which need a value accessor. Everything else stays an unknown element.
import { CommonModule } from "@angular/common";
import {
  Component,
  ContentChild,
  Directive,
  forwardRef,
  inject,
  Input,
  NO_ERRORS_SCHEMA,
  OnChanges,
  TemplateRef,
  Type,
  ViewContainerRef,
} from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  ControlValueAccessor,
  FormsModule,
  NG_VALUE_ACCESSOR,
  ReactiveFormsModule,
} from "@angular/forms";

import { I18nPipe } from "@bitwarden/ui-common";

/** The template with the rows, not one of an `@if` in the header. */
@Directive({ selector: "ng-template[body]" })
class BodyStubDirective {
  readonly template = inject(TemplateRef<unknown>);
}

@Component({
  selector: "bit-table",
  template: `<table>
    <thead>
      <ng-content select="[header]"></ng-content>
    </thead>
    <tbody>
      <ng-container
        *ngTemplateOutlet="body.template; context: { $implicit: dataSource?.data }"
      ></ng-container>
    </tbody>
  </table>`,
  imports: [CommonModule],
})
class TableStubComponent {
  @Input() dataSource?: { data: unknown[] };
  @ContentChild(BodyStubDirective) body!: BodyStubDirective;
}

/** Draws every row. */
@Directive({ selector: "[cdkVirtualFor][cdkVirtualForOf]" })
class VirtualForStubDirective implements OnChanges {
  @Input() cdkVirtualForOf: unknown[] = [];
  @Input() cdkVirtualForTrackBy: unknown;
  private readonly template = inject(TemplateRef<unknown>);
  private readonly container = inject(ViewContainerRef);

  ngOnChanges() {
    this.container.clear();
    for (const item of this.cdkVirtualForOf ?? []) {
      this.container.createEmbeddedView(this.template, { $implicit: item });
    }
  }
}

@Directive({
  selector: "bit-search, bit-select, bit-multi-select",
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ValueStubDirective), multi: true },
  ],
})
class ValueStubDirective implements ControlValueAccessor {
  writeValue() {}
  registerOnChange() {}
  registerOnTouched() {}
}

/** Call it after `configureTestingModule`, before the component is created. */
export function renderTemplateOf(component: Type<unknown>) {
  TestBed.overrideComponent(component, {
    set: {
      imports: [
        CommonModule,
        BodyStubDirective,
        FormsModule,
        I18nPipe,
        ReactiveFormsModule,
        TableStubComponent,
        ValueStubDirective,
        VirtualForStubDirective,
      ],
      schemas: [NO_ERRORS_SCHEMA],
    },
  });
}

/** The texts of all buttons and links, as the i18n keys of the mock. */
export const controlsOf = (element: HTMLElement) =>
  Array.from(element.querySelectorAll("button, a[bitMenuItem]")).map((control) =>
    (control.textContent ?? "").trim(),
  );
