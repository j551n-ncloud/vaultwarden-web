import { computed, DestroyRef, Directive, inject, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { FormControl } from "@angular/forms";
import { ActivatedRoute, Params } from "@angular/router";
import {
  catchError,
  combineLatest,
  debounceTime,
  defer,
  EMPTY,
  startWith,
  Subject,
  switchMap,
  tap,
} from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DialogService, TableDataSource, ToastService } from "@bitwarden/components";

import { SmLockedError, SmSwitchedOffError } from "./secrets-manager.service";
import { dialogOwner } from "./sm-dialogs";
import { NO_RIGHTS, SmRightsService } from "./sm-rights";

type Row = { id: string; name: string; checked?: boolean };

/** What the lists of secrets, projects, machine accounts and the trash have in common. */
@Directive()
export abstract class SmListComponent<T extends Row> implements OnInit {
  protected readonly dialogService = inject(DialogService);
  protected readonly i18nService = inject(I18nService);
  protected readonly route = inject(ActivatedRoute);
  protected readonly toastService = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly validationService = inject(ValidationService);
  protected readonly rightsService = inject(SmRightsService);
  protected readonly owner = dialogOwner();

  /** What the templates are built on. */
  protected readonly rights = toSignal(
    this.route.params.pipe(
      switchMap(({ organizationId }) => this.rightsService.rights$(organizationId)),
    ),
    { initialValue: NO_RIGHTS },
  );

  protected readonly state = signal<"loading" | "loaded" | "failed">("loading");
  protected readonly dataSource = new TableDataSource<T>();
  protected readonly searchControl = new FormControl("", { nonNullable: true });
  protected readonly rows = signal<T[]>([]);

  // Fixed sizes used for cdkVirtualScroll
  protected readonly rowHeight = 50;
  protected readonly rowHeightClass = "tw-h-[50px]";

  private readonly refresh$ = new Subject<void>();
  protected readonly search = toSignal(this.searchControl.valueChanges.pipe(debounceTime(200)), {
    initialValue: "",
  });
  protected readonly filteredCount = computed(
    () => this.rows().filter(this.matches(this.search())).length,
  );

  /** The organization is in `params`, since it can change while the page is open. */
  protected abstract load(params: Params): Promise<T[]>;

  ngOnInit() {
    this.route.params
      .pipe(
        tap(() => {
          this.state.set("loading");
          this.setRows([]);
        }),
        switchMap((params) =>
          this.refresh$.pipe(
            startWith(undefined),
            // Only the newest answer counts, the ones before could be of another organization
            switchMap(() =>
              defer(() => this.load(params)).pipe(
                catchError((error: unknown) => {
                  // The organization which was just chosen has it off, and the page goes away
                  if (error instanceof SmSwitchedOffError || error instanceof SmLockedError) {
                    return EMPTY;
                  }
                  this.validationService.showError(error);
                  this.state.set("failed");
                  this.setRows([]);
                  return EMPTY;
                }),
              ),
            ),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((rows) => {
        this.setRows(rows);
        this.state.set("loaded");
      });

    // The access to projects can change while the page is open
    this.route.params
      .pipe(
        switchMap(({ organizationId }) => this.rightsService.changes$(organizationId)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => this.refresh());

    // The event log links to `?search=<id>`
    combineLatest([this.route.queryParamMap, this.route.params])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([query]) => this.searchControl.setValue(query.get("search") ?? ""));

    this.searchControl.valueChanges
      .pipe(startWith(this.searchControl.value), debounceTime(200))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((search) => (this.dataSource.filter = this.matches(search)));
  }

  protected refresh() {
    this.refresh$.next();
  }

  /** Loads the list again also when it fails, since a part can be done or somebody else changed something. */
  protected async change(action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      this.validationService.showError(error);
    }
    this.refresh();
  }

  protected get organizationId(): string {
    return this.route.snapshot.params.organizationId;
  }

  protected toggle(row: T) {
    row.checked = !row.checked;
  }

  protected toggleAll(event: Event) {
    const checked = (event.target as HTMLInputElement).checked;
    this.dataSource.filteredData?.forEach((row) => (row.checked = checked && this.selectable(row)));
  }

  /** Whether the row has a checkbox. */
  protected selectable(_row: T): boolean {
    return true;
  }

  /** Only those which are shown, so that nothing is deleted which the search hides. */
  protected selected(): T[] {
    return (this.dataSource.filteredData ?? []).filter((row) => row.checked);
  }

  protected showSuccess(key: string, ...values: string[]) {
    this.toastService.showToast({
      variant: "success",
      message: this.i18nService.t(key, ...values),
    });
  }

  /** Otherwise the rows would swap their elements when the list is loaded again, also below an open menu. */
  protected readonly trackById = (_index: number, { id }: T) => id;

  private setRows(rows: T[]) {
    // The list is also loaded again while the user selects something
    const checked = new Set(
      this.rows()
        .filter((row) => row.checked)
        .map(({ id }) => id),
    );
    // The right to some of them can be gone meanwhile
    rows.forEach((row) => (row.checked = checked.has(row.id) && this.selectable(row)));
    this.dataSource.data = rows;
    this.rows.set(rows);
  }

  private matches(search: string) {
    const text = search.trim().toLowerCase();
    return (row: T) => row.id.toLowerCase().includes(text) || row.name.toLowerCase().includes(text);
  }
}
