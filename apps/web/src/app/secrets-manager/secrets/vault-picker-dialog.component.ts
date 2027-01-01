import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { FormControl } from "@angular/forms";
import { firstValueFrom } from "rxjs";

import { IconComponent } from "@bitwarden/angular/vault/components/icon.component";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  DIALOG_DATA,
  DialogRef,
  DialogService,
  ItemModule,
  SearchModule,
  ToastService,
} from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { SharedModule } from "../../shared";
import { SmLinkField, SmLinkInput } from "../shared/secrets-manager.models";
import { dialogOwner, smDialog } from "../shared/sm-dialogs";
import { FIELD_KEYS, getVaultValue, isReadable } from "../shared/vault-value";
import { visibleText } from "../shared/visible-text";

import { isTooLong, linkTo, loadCiphers } from "./vault-entry";

/** More rows would make typing in the search slow. */
const MAX_SHOWN = 50;

export interface VaultPickerData {
  /** Of the secret. */
  organizationId: string;
  /** Whether more than one value can be chosen. */
  multiple: boolean;
}

export interface VaultPick {
  cipher: CipherView;
  value: string;
  /**
   * `null` when the value can only be copied: the entry is of another organization, or the field can't be found again by
   * its name.
   */
  link: SmLinkInput | null;
}

/** With the value it is, for the name of a secret. */
export interface PickedField extends VaultPick {
  field: SmLinkField;
  fieldName: string | null;
  label: string;
}

interface PickerEntry {
  cipher: CipherView;
  detail: string;
  /** With what can't be seen written out. The search reads the ones above. */
  name: string;
  shownDetail: string;
}

interface PickerField {
  field: SmLinkField;
  fieldName: string | null;
  label: string;
  value: string;
  connectable: boolean;
  tooLong: boolean;
}

const TYPE_KEYS: Partial<Record<CipherType, string>> = {
  [CipherType.Login]: "typeLogin",
  [CipherType.SecureNote]: "typeSecureNote",
  [CipherType.Card]: "typeCard",
  [CipherType.Identity]: "typeIdentity",
  [CipherType.SshKey]: "typeSshKey",
};

@Component({
  selector: "app-sm-vault-picker-dialog",
  templateUrl: "vault-picker-dialog.component.html",
  imports: [IconComponent, ItemModule, SearchModule, SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VaultPickerDialogComponent {
  protected readonly data = inject<VaultPickerData>(DIALOG_DATA);
  private readonly dialogRef = inject<DialogRef<PickedField[]>>(DialogRef);
  private readonly accountService = inject(AccountService);
  private readonly cipherService = inject(CipherService);
  private readonly i18nService = inject(I18nService);
  private readonly organizationService = inject(OrganizationService);
  private readonly passwordRepromptService = inject(PasswordRepromptService);
  private readonly toastService = inject(ToastService);
  private readonly validationService = inject(ValidationService);

  protected readonly search = new FormControl("", { nonNullable: true });
  private readonly searchText = toSignal(this.search.valueChanges, { initialValue: "" });

  private readonly entries = signal<PickerEntry[] | undefined>(undefined);
  protected readonly loading = computed(() => this.entries() == null);
  protected readonly empty = computed(() => this.entries()?.length === 0);
  protected readonly matches = computed(() => {
    const text = this.searchText().trim().toLowerCase();
    return (this.entries() ?? []).filter(({ cipher, detail }) =>
      `${cipher.name}\n${detail}`.toLowerCase().includes(text),
    );
  });
  protected readonly shown = computed(() => this.matches().slice(0, MAX_SHOWN));

  protected readonly chosen = signal<CipherView | undefined>(undefined);
  protected readonly chosenName = computed(() => visibleText(this.chosen()?.name ?? ""));
  protected readonly fields = computed(() => {
    const cipher = this.chosen();
    return cipher ? this.toFields(cipher) : [];
  });
  protected readonly ticked = signal<PickerField[]>([]);
  protected readonly hasDuplicates = computed(() =>
    this.fields().some(({ connectable }) => !connectable),
  );
  protected readonly hint = computed(() => {
    const cipher = this.chosen();
    if (!cipher?.organizationId) {
      return "smPickerLaterHint";
    }
    return this.canConnect(cipher) ? "smPickerSharedHint" : "smPickerCopyHint";
  });

  private readonly owner = dialogOwner();

  constructor() {
    void this.load();
  }

  private async load() {
    try {
      const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
      const [ciphers, organizations] = await Promise.all([
        loadCiphers(this.accountService, this.cipherService),
        firstValueFrom(this.organizationService.organizations$(userId)),
      ]);
      const organizationNames = new Map(organizations.map(({ id, name }) => [id as string, name]));
      const compare = this.i18nService.collator?.compare;
      this.entries.set(
        ciphers
          .filter(isReadable)
          .sort((a, b) => compare?.(a.name, b.name) ?? 0)
          .map((cipher) => {
            const detail = [
              this.subtitle(cipher),
              organizationNames.get(cipher.organizationId ?? ""),
            ]
              .filter(Boolean)
              .join(" · ");
            return {
              cipher,
              detail,
              name: visibleText(cipher.name),
              shownDetail: visibleText(detail),
            };
          }),
      );
    } catch (error) {
      if (this.owner.isOpen()) {
        this.validationService.showError(error);
        await this.dialogRef.close();
      }
    }
  }

  protected async choose(cipher: CipherView) {
    if (await this.passwordRepromptService.passwordRepromptCheck(cipher)) {
      this.chosen.set(cipher);
    }
  }

  protected back() {
    this.chosen.set(undefined);
    this.ticked.set([]);
  }

  protected toggle(field: PickerField) {
    this.ticked.update((ticked) =>
      ticked.includes(field) ? ticked.filter((other) => other !== field) : [...ticked, field],
    );
  }

  protected async pick(field: PickerField) {
    if (field.tooLong) {
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("smValueTooLong"),
      });
      return;
    }
    await this.close([field]);
  }

  protected async useTicked() {
    // In the order of the list, not the one of the clicks
    await this.close(this.fields().filter((field) => this.ticked().includes(field)));
  }

  private async close(fields: PickerField[]) {
    const cipher = this.chosen()!;
    const canConnect = this.canConnect(cipher);
    await this.dialogRef.close(
      fields.map(({ field, fieldName, label, value, connectable }) => ({
        cipher,
        value,
        link: canConnect && connectable ? linkTo(cipher, { field, fieldName }) : null,
        field,
        fieldName,
        label,
      })),
    );
  }

  /** Only entries of the organization of the secret, and the user's own ones. */
  private canConnect({ organizationId }: CipherView): boolean {
    return !organizationId || organizationId === this.data.organizationId;
  }

  private subtitle(cipher: CipherView): string {
    const username = cipher.type === CipherType.Login ? cipher.login.username : undefined;
    const typeKey = TYPE_KEYS[cipher.type];
    return username || (typeKey ? this.i18nService.t(typeKey) : "");
  }

  /** Only those which have a value. */
  private toFields(cipher: CipherView): PickerField[] {
    const custom = (cipher.fields ?? []).filter(
      ({ type }) => type === FieldType.Text || type === FieldType.Hidden,
    );
    const standard = (["password", "username", "privateKey", "notes"] as const).map((field) => ({
      field,
      fieldName: null as string | null,
      label: this.i18nService.t(FIELD_KEYS[field]),
      value: getVaultValue(cipher, { field, fieldName: null }),
      connectable: true,
    }));
    const named = custom.map(({ name, value }) => ({
      field: "custom" as const,
      fieldName: name || null,
      label: name ? visibleText(name) : this.i18nService.t("smUnnamedField"),
      value: value || null,
      connectable: !!name && custom.filter((other) => other.name === name).length === 1,
    }));
    return [...standard, ...named].flatMap(({ value, ...field }) =>
      value == null ? [] : [{ ...field, value, tooLong: isTooLong(value) }],
    );
  }
}

/** Closes with the chosen values of one entry, or nothing. */
export const openVaultPickerDialog = (dialogService: DialogService, data: VaultPickerData) =>
  smDialog(
    data.organizationId,
    dialogService.open<PickedField[], VaultPickerData>(VaultPickerDialogComponent, { data }),
  );
