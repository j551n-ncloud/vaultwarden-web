import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { import_ssh_key } from "@bitwarden/sdk-internal";

import { SmLinkField, SmLinkTarget } from "./secrets-manager.models";

type ValueName = Pick<SmLinkTarget, "field" | "fieldName">;

/** The texts for the values which have no name of their own. */
export const FIELD_KEYS: Record<Exclude<SmLinkField, "custom">, string> = {
  password: "password",
  username: "username",
  privateKey: "sshPrivateKey",
  notes: "notes",
};

/** Whether the user can open the entry and see all of its values. */
export const isReadable = (cipher: CipherView): boolean =>
  !cipher.isDeleted && !cipher.decryptionFailure && !cipher.partial && cipher.viewPassword;

/** The custom field with this name, but not when there are several: then nobody knows which one is meant. */
function customField(cipher: CipherView, name: string | null) {
  const fields = (cipher.fields ?? []).filter(
    (field) =>
      name != null &&
      field.name === name &&
      (field.type === FieldType.Text || field.type === FieldType.Hidden),
  );
  return fields.length === 1 ? fields[0] : undefined;
}

/** What to send with a connection so that the server can find a custom field, whose name it can't read. */
export function toFieldPosition(cipher: CipherView, { field, fieldName }: ValueName) {
  if (field !== "custom") {
    return {};
  }
  const custom = customField(cipher, fieldName);
  return { fieldPosition: custom ? cipher.fields.indexOf(custom) : null };
}

/** `null` when the entry doesn't have this value, or it is empty. */
export function getVaultValue(cipher: CipherView, { field, fieldName }: ValueName): string | null {
  const login = cipher.type === CipherType.Login ? cipher.login : undefined;
  switch (field) {
    case "password":
      return login?.password || null;
    case "username":
      return login?.username || null;
    case "privateKey":
      return (cipher.type === CipherType.SshKey && cipher.sshKey.privateKey) || null;
    case "notes":
      return cipher.notes || null;
    case "custom":
      return customField(cipher, fieldName)?.value || null;
  }
}

/** Whether the entry can hold this value, even if it is empty now. */
export function hasVaultPlace(cipher: CipherView, { field, fieldName }: ValueName): boolean {
  switch (field) {
    case "password":
    case "username":
      return cipher.type === CipherType.Login;
    case "privateKey":
      return cipher.type === CipherType.SshKey;
    case "notes":
      return true;
    case "custom":
      return customField(cipher, fieldName) != null;
  }
}

/**
 * Changes the entry. Returns `false` when it has no place for this value.
 *
 * A private key needs the SDK to be loaded, and throws when the value is none or has a passphrase. The entry can have
 * it in another format afterwards.
 */
export function setVaultValue(
  cipher: CipherView,
  { field, fieldName }: ValueName,
  value: string,
): boolean {
  switch (field) {
    case "password":
    case "username":
      if (cipher.type !== CipherType.Login) {
        return false;
      }
      cipher.login[field] = value;
      return true;
    case "privateKey": {
      if (cipher.type !== CipherType.SshKey) {
        return false;
      }
      // The public key and the fingerprint have to fit to it
      const { privateKey, publicKey, fingerprint } = import_ssh_key(value);
      Object.assign(cipher.sshKey, { privateKey, publicKey, keyFingerprint: fingerprint });
      return true;
    }
    case "notes":
      cipher.notes = value;
      return true;
    case "custom": {
      const custom = customField(cipher, fieldName);
      if (custom) {
        custom.value = value;
      }
      return custom != null;
    }
  }
}
