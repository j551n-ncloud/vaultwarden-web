import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  OnInit,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormBuilder } from "@angular/forms";
import { ActivatedRoute } from "@angular/router";

import { EventResponse } from "@bitwarden/common/dirt/event-logs";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";

import { EventService } from "../../dirt/event-logs/services/event.service";
import { HeaderModule } from "../../layouts/header/header.module";
import { SharedModule } from "../../shared";
import { SecretsManagerService, SmSwitchedOffError } from "../shared/secrets-manager.service";
import { dialogOwner } from "../shared/sm-dialogs";
import { SmNamesService } from "../shared/sm-names.service";
import { SmRightsService } from "../shared/sm-rights";

import { smEventMessageKey } from "./sm-event-messages";

interface EventRow {
  date: string;
  actor: string;
  isMachine: boolean;
  message: string;
  target: string;
  ip: string;
}

interface Names {
  members: Map<string, string>;
  machineAccounts: Map<string, string>;
  projects: Map<string, string>;
  secrets: Map<string, string>;
}

interface Query {
  organizationId: string;
  start: string;
  end: string;
  names: Names;
}

/** The events matter more than their names, without one the id is shown. */
const orNothing = (names: Promise<Map<string, string>>) =>
  names.catch(() => new Map<string, string>());

/** Who read or changed what. The server logs ids only, the names are decrypted here. */
@Component({
  selector: "app-sm-events",
  templateUrl: "sm-events.component.html",
  imports: [HeaderModule, SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SmEventsComponent implements OnInit {
  private readonly eventService = inject(EventService);
  private readonly i18nService = inject(I18nService);
  private readonly route = inject(ActivatedRoute);
  private readonly secretsManagerService = inject(SecretsManagerService);
  private readonly smNamesService = inject(SmNamesService);
  private readonly smRightsService = inject(SmRightsService);
  private readonly validationService = inject(ValidationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly owner = dialogOwner();

  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly events = signal<EventRow[]>([]);
  protected readonly continuationToken = signal<string | null>(null);

  private readonly defaultDates = this.eventService.getDefaultDateFilters();
  protected readonly form = inject(FormBuilder).nonNullable.group({
    start: this.defaultDates[0],
    end: this.defaultDates[1],
  });

  /** What the shown events were asked with, since the next page must fit to them. */
  private readonly query = signal<Query | undefined>(undefined);
  private readonly newestRequest = signal<symbol | undefined>(undefined);

  ngOnInit() {
    this.route.params.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => void this.reload());
  }

  protected async reload() {
    try {
      await this.update();
    } catch (error) {
      // Not when the organization which was just chosen has it off, the page goes away then
      if (this.owner.isOpen() && !(error instanceof SmSwitchedOffError)) {
        this.validationService.showError(error);
      }
    }
  }

  protected readonly update = async () => {
    const request = Symbol();
    this.newestRequest.set(request);
    const organizationId: string = this.route.snapshot.params.organizationId;
    this.query.set(undefined);
    this.events.set([]);
    this.continuationToken.set(null);
    this.loading.set(true);
    this.failed.set(false);
    try {
      const values = this.form.getRawValue();
      const [start, end] = this.eventService.formatDateFilters(values.start, values.end);
      // Not for somebody who isn't an Owner or Admin anymore, the page is left then
      if (!(await this.smRightsService.rights(organizationId)).manage) {
        return;
      }
      const [response, members, machineAccounts, projects, secrets] = await Promise.all([
        this.secretsManagerService.getEvents(organizationId, start, end, null),
        orNothing(
          this.smNamesService
            .members(organizationId, () => this.owner.isOpen())
            .then(({ byUserId }) => byUserId),
        ),
        orNothing(this.smNamesService.machineAccounts(organizationId)),
        orNothing(this.smNamesService.projects(organizationId)),
        orNothing(this.smNamesService.secrets(organizationId)),
      ]);
      // By now, another organization or time range may be chosen
      if (request !== this.newestRequest()) {
        return;
      }
      const names = { members, machineAccounts, projects, secrets };
      this.query.set({ organizationId, start, end, names });
      this.events.set(response.data.map((event) => this.toRow(event, names)));
      this.continuationToken.set(response.continuationToken);
    } catch (error) {
      if (request === this.newestRequest()) {
        this.failed.set(true);
      }
      throw error;
    } finally {
      if (request === this.newestRequest()) {
        this.loading.set(false);
      }
    }
  };

  protected readonly loadMore = async () => {
    const query = this.query();
    if (query == null) {
      return;
    }
    const { organizationId, start, end, names } = query;
    if (!(await this.smRightsService.rights(organizationId)).manage) {
      return;
    }
    const response = await this.secretsManagerService.getEvents(
      organizationId,
      start,
      end,
      this.continuationToken(),
    );
    if (query !== this.query()) {
      return;
    }
    this.events.update((events) => [
      ...events,
      ...response.data.map((event) => this.toRow(event, names)),
    ]);
    this.continuationToken.set(response.continuationToken);
  };

  private toRow(event: EventResponse, names: Names): EventRow {
    const { actingUserId, projectId, secretId, serviceAccountId } = event;
    // Machine accounts can't manage machine accounts, so with a member who acts, this one is what was changed
    const isMachine = !actingUserId;
    const nameOf = (id: string, known: Map<string, string>) => known.get(id) ?? id;
    return {
      date: event.date,
      actor: isMachine
        ? nameOf(serviceAccountId, names.machineAccounts)
        : nameOf(actingUserId, names.members),
      isMachine,
      message: this.i18nService.t(smEventMessageKey(event.type), String(event.type)),
      target: secretId
        ? nameOf(secretId, names.secrets)
        : projectId
          ? nameOf(projectId, names.projects)
          : nameOf(serviceAccountId, names.machineAccounts),
      ip: event.ipAddress ?? "",
    };
  }
}
