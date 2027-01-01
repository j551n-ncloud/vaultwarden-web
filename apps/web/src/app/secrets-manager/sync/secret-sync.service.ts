import { inject, Injectable } from "@angular/core";
import { filter, firstValueFrom, Subject, takeUntil } from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { filterOutNullish } from "@bitwarden/common/vault/utils/observable-utilities";
import { LogService } from "@bitwarden/logging";

import { isTooLong } from "../secrets/vault-entry";
import { certificateExpiry, expiryState } from "../shared/certificate-expiry";
import {
  SmLinkInput,
  SmSecret,
  SmSecretLink,
  SmSecretListItem,
} from "../shared/secrets-manager.models";
import { SecretsManagerService, SmSwitchedOffError } from "../shared/secrets-manager.service";
import { rightsOf } from "../shared/sm-rights";
import { isUnlocked } from "../shared/unlocked";
import { getVaultValue, hasVaultPlace, isReadable, setVaultValue } from "../shared/vault-value";

import { mayDiffer, nextStep } from "./next-step";

/** A secret and its vault entry have different values, and a person has to say which one is right. */
export interface SyncQuestion {
  userId: UserId;
  secret: SmSecret & { link: SmSecretLink; value: string };
  entry: CipherView;
  vaultValue: string | null;
}

export interface SyncResult {
  /** Whose secrets these are. */
  userId: UserId;
  /** The names of the secrets which got the new value of their entry. */
  updated: string[];
  questions: SyncQuestion[];
  /** Certificates which run out soon, the earliest first. */
  expiring: { name: string; date: Date }[];
  /** Whether nothing failed, so no certificate is missing. */
  complete: boolean;
}

const linkTo = (link: SmSecretLink, entry: CipherView, keptDifferent = false): SmLinkInput => ({
  cipherId: link.cipherId,
  field: link.field,
  fieldName: link.fieldName,
  cipherRevisionDate: entry.revisionDate,
  keptDifferent,
});

/** Somebody else, or another tab, was faster. The next time there is another state to look at. */
const isConflict = (error: unknown) => error instanceof ErrorResponse && error.statusCode === 409;

/** The request was cut off by the network, or by the page going away. */
const isCutOff = (error: unknown) =>
  error instanceof TypeError && /Failed to fetch|NetworkError|Load failed/i.test(error.message);

/**
 * Brings connected secrets and their vault entries together. This happens in the browser, since the server can't read
 * any of the values.
 */
@Injectable({ providedIn: "root" })
export class SecretSyncService {
  private readonly accountService = inject(AccountService);
  private readonly apiService = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly cipherService = inject(CipherService);
  private readonly i18nService = inject(I18nService);
  private readonly logService = inject(LogService);
  private readonly organizationService = inject(OrganizationService);
  private readonly secretsManagerService = inject(SecretsManagerService);

  private readonly changedSubject = new Subject<void>();
  /** A secret or its connection was changed here. */
  readonly changed$ = this.changedSubject.asObservable();

  /** Copies new values of the user's entries into the secrets. Never changes an entry. */
  async sync(): Promise<SyncResult> {
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
    const organizations = await firstValueFrom(this.organizationService.organizations$(userId));
    const result: SyncResult = {
      userId,
      updated: [],
      questions: [],
      expiring: [],
      complete: true,
    };
    const listed: SmSecretListItem[] = [];
    for (const organization of organizations) {
      if (!(await this.isUnlocked(userId))) {
        break;
      }
      const { id, enabled, canAccessSecretsManager } = organization;
      if (enabled && canAccessSecretsManager && !(await this.isSwitchedOff(id, userId))) {
        try {
          const { connect } = rightsOf(organization);
          await this.syncOrganization(id, userId, connect, result, listed);
        } catch (error) {
          // The other organizations don't depend on it
          result.complete = false;
          // Locking takes the keys away while this runs, which is no fault
          if (error instanceof SmSwitchedOffError || !(await this.isUnlocked(userId))) {
            continue;
          }
          this.logFailure("Can't sync the connected secrets of an organization", error);
        }
      }
    }
    result.expiring = listed
      .flatMap(({ name, expiryDate: date }) =>
        date && expiryState(date) === "soon" ? [{ name, date }] : [],
      )
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    return result;
  }

  private async syncOrganization(
    organizationId: string,
    userId: UserId,
    connect: boolean,
    result: SyncResult,
    listed: SmSecretListItem[],
  ) {
    const secrets = await this.secretsManagerService.getSecrets(organizationId);
    listed.push(...secrets);
    // A member only lists them, for the certificates: they load no value and write nothing
    const toCompare = connect ? secrets.filter(({ link }) => mayDiffer(link)) : [];
    if (toCompare.length === 0) {
      return;
    }
    // Locking empties the entries, and they would never come
    const views = await firstValueFrom(
      this.cipherService
        .cipherViews$(userId)
        .pipe(
          filterOutNullish(),
          takeUntil(
            this.authService
              .authStatusFor$(userId)
              .pipe(filter((status) => status !== AuthenticationStatus.Unlocked)),
          ),
        ),
      { defaultValue: [] as CipherView[] },
    );
    // Never one of another organization, whatever the server says: its values would end up in this one
    const usable = views.filter(
      (entry) =>
        isReadable(entry) && (!entry.organizationId || entry.organizationId === organizationId),
    );
    const entries = new Map(usable.map((entry) => [entry.id, entry]));
    for (const item of toCompare) {
      const { id, link } = item;
      // For an entry of somebody else, only they can sync it
      const entry = entries.get(link?.cipherId ?? "");
      if (entry == null) {
        continue;
      }
      // Somebody else can switch the Secrets Manager off while the secrets are synced
      if ((await this.isSwitchedOff(organizationId, userId)) || !(await this.isUnlocked(userId))) {
        return;
      }
      try {
        await this.syncSecret(organizationId, item, entry, userId, result);
      } catch (error) {
        if (!(await this.isUnlocked(userId))) {
          return;
        }
        if (!isConflict(error) && !(error instanceof SmSwitchedOffError)) {
          this.logFailure(`Can't sync the connected secret ${id}`, error);
        }
      }
    }
  }

  private isUnlocked(userId: UserId) {
    return isUnlocked(this.accountService, this.authService, userId);
  }

  async isSwitchedOff(organizationId: string, userId: UserId): Promise<boolean> {
    const organizations = await firstValueFrom(this.organizationService.organizations$(userId));
    return organizations.find(({ id }) => id === organizationId)?.useSecretsManager === false;
  }

  /** A question can be open while the Secrets Manager of its organization is switched off. */
  private async checkSwitchedOn({ userId, secret }: SyncQuestion) {
    if (await this.isSwitchedOff(secret.organizationId, userId)) {
      throw new Error(this.i18nService.t("smOffTitle"));
    }
  }

  /** Nothing is broken by a request which was cut off, and the next sync tries again. */
  private logFailure(message: string, error: unknown) {
    if (isCutOff(error)) {
      this.logService.info(message, error);
    } else {
      this.logService.error(message, error);
    }
  }

  private async syncSecret(
    organizationId: string,
    item: SmSecretListItem,
    entry: CipherView,
    userId: UserId,
    result: SyncResult,
  ) {
    const secret = await this.secretsManagerService.getSecret(organizationId, item.id);
    // It could have been changed since the list was loaded
    const { link, value } = secret;
    if (!mayDiffer(link) || link.cipherId !== entry.id) {
      return;
    }
    const vaultValue = getVaultValue(entry, link);
    switch (nextStep(link, value, vaultValue)) {
      case "settle":
        await this.save(secret, linkTo(link, entry, value !== vaultValue));
        break;
      case "copyToSecret":
        // The server would refuse it every time. The secret stays marked as outdated, and its history says why
        if (vaultValue == null || isTooLong(vaultValue)) {
          break;
        }
        await this.save(secret, linkTo(link, entry), vaultValue);
        result.updated.push(secret.name);
        // The list still has the date of the old value
        item.expiryDate = certificateExpiry(vaultValue);
        break;
      case "ask":
        if (value != null && entry.edit && hasVaultPlace(entry, link)) {
          result.questions.push({ userId, secret: { ...secret, link, value }, entry, vaultValue });
        }
        break;
    }
  }

  /** The entry gets the value of the secret, like when the user edits it. */
  async useSecretValue(question: SyncQuestion, stillWanted?: () => boolean): Promise<void> {
    await this.checkSwitchedOn(question);
    const { userId, secret, entry } = question;
    const stored = await this.cipherService.get(entry.id, userId);
    // Not the shared view, which every other page shows too
    const edited = stored && (await this.cipherService.decrypt(stored, userId));
    if (
      edited?.revisionDate.getTime() !== entry.revisionDate.getTime() ||
      !(await this.putIntoEntry(edited, secret.link, secret.value))
    ) {
      throw new Error(this.i18nService.t("smEntryChangedMeanwhile"));
    }
    // A private key can be written in another format there, then the secret gets the same text
    const written = getVaultValue(edited, secret.link);
    await this.checkUnchanged(secret, entry);
    // The entry is saved on a path of the password manager, which would not look
    if (stillWanted?.() === false || !(await this.isUnlocked(userId))) {
      return;
    }
    const saved = await this.cipherService.updateWithServer(edited, userId);
    await this.save(
      secret,
      linkTo(secret.link, saved),
      written === secret.value ? null : written,
      stillWanted,
    );
  }

  private async putIntoEntry(entry: CipherView, link: SmSecretLink, value: string) {
    if (link.field !== "privateKey") {
      return setVaultValue(entry, link, value);
    }
    await SdkLoadService.Ready;
    try {
      return setVaultValue(entry, link, value);
    } catch {
      // Not the error of the SDK, it could contain a part of the key
      throw new Error(this.i18nService.t("smNotAPrivateKey"));
    }
  }

  /**
   * The question can be open for a long time, and another device could have saved the entry a moment ago. The server
   * accepts an old copy of an entry for up to two seconds, and a password saved in between would be in no history.
   */
  private async checkUnchanged(secret: SmSecret, entry: CipherView) {
    const current = await this.secretsManagerService.getSecret(secret.organizationId, secret.id);
    // Last, since only the entry has no other protection
    const { revisionDate } = await this.apiService.getCipher(entry.id);
    if (
      current.revisionDate !== secret.revisionDate ||
      new Date(revisionDate).getTime() !== entry.revisionDate.getTime()
    ) {
      throw new Error(this.i18nService.t("smEntryChangedMeanwhile"));
    }
  }

  /** The value which the secret has now becomes a version. */
  async useVaultValue(question: SyncQuestion, stillWanted?: () => boolean): Promise<void> {
    await this.checkSwitchedOn(question);
    const { secret, entry, vaultValue } = question;
    if (vaultValue != null && isTooLong(vaultValue)) {
      throw new Error(this.i18nService.t("smValueTooLong"));
    }
    await this.save(secret, linkTo(secret.link, entry), vaultValue, stillWanted);
  }

  /** Until one of them gets a new value again. */
  async keepBoth(question: SyncQuestion, stillWanted?: () => boolean): Promise<void> {
    await this.checkSwitchedOn(question);
    const { secret, entry } = question;
    await this.save(secret, linkTo(secret.link, entry, true), undefined, stillWanted);
  }

  private async save(
    secret: SmSecret,
    link: SmLinkInput,
    value?: string | null,
    stillWanted?: () => boolean,
  ) {
    await this.secretsManagerService.updateSecret(
      secret,
      { link, ...(value != null && { value }) },
      stillWanted,
    );
    this.changedSubject.next();
  }
}
