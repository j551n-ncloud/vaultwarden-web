import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { SshKeyView } from "@bitwarden/common/vault/models/view/ssh-key.view";
import { import_ssh_key } from "@bitwarden/sdk-internal";

import { getVaultValue, isReadable, setVaultValue, toFieldPosition } from "./vault-value";

jest.mock("@bitwarden/sdk-internal", () => ({
  ...jest.requireActual("@bitwarden/sdk-internal"),
  import_ssh_key: jest.fn(),
}));

function field(name: string, value: string, type: FieldType = FieldType.Text) {
  return Object.assign(new FieldView(), { name, value, type });
}

function login(change: Partial<CipherView> = {}) {
  const cipher = new CipherView();
  cipher.type = CipherType.Login;
  cipher.login = Object.assign(new LoginView(), { username: "admin", password: "hunter2" });
  cipher.notes = "a note";
  cipher.fields = [field("token", "abc", FieldType.Hidden), field("host", "nas")];
  return Object.assign(cipher, change);
}

const custom = (fieldName: string | null) => ({ field: "custom" as const, fieldName });
const of = (name: "password" | "username" | "notes") => ({
  field: name,
  fieldName: null as string | null,
});

describe("vault values", () => {
  it("reads each kind of value", () => {
    const cipher = login();
    expect(getVaultValue(cipher, of("password"))).toBe("hunter2");
    expect(getVaultValue(cipher, of("username"))).toBe("admin");
    expect(getVaultValue(cipher, of("notes"))).toBe("a note");
    expect(getVaultValue(cipher, custom("token"))).toBe("abc");
    expect(getVaultValue(cipher, custom("host"))).toBe("nas");
  });

  it("has nothing for missing and empty values", () => {
    const cipher = login({ notes: "", fields: [field("empty", "")] });
    cipher.login.password = undefined;
    expect(getVaultValue(cipher, of("password"))).toBeNull();
    expect(getVaultValue(cipher, of("notes"))).toBeNull();
    expect(getVaultValue(cipher, custom("empty"))).toBeNull();
    expect(getVaultValue(cipher, custom("gone"))).toBeNull();
    expect(getVaultValue(cipher, custom(null))).toBeNull();
  });

  it("has no password or username outside of a login", () => {
    const cipher = login({ type: CipherType.SecureNote });
    expect(getVaultValue(cipher, of("password"))).toBeNull();
    expect(getVaultValue(cipher, of("username"))).toBeNull();
    expect(setVaultValue(cipher, of("password"), "new")).toBe(false);
  });

  it("doesn't guess between fields with the same name", () => {
    const cipher = login({ fields: [field("token", "1"), field("token", "2")] });
    expect(getVaultValue(cipher, custom("token"))).toBeNull();
    expect(setVaultValue(cipher, custom("token"), "new")).toBe(false);
    expect(cipher.fields.map(({ value }) => value)).toEqual(["1", "2"]);
  });

  it("ignores checkboxes and linked fields", () => {
    const cipher = login({ fields: [field("token", "true", FieldType.Boolean)] });
    expect(getVaultValue(cipher, custom("token"))).toBeNull();
  });

  it("changes only the chosen value", () => {
    const cipher = login();
    expect(setVaultValue(cipher, custom("host"), "srv")).toBe(true);
    expect(setVaultValue(cipher, of("password"), "new")).toBe(true);
    expect(cipher.fields.map(({ value }) => value)).toEqual(["abc", "srv"]);
    expect(cipher.login.password).toBe("new");
    expect(cipher.login.username).toBe("admin");
  });

  it("reads and writes the private key of an SSH key entry, with what belongs to it", () => {
    const sshKey = Object.assign(new SshKeyView(), { privateKey: "old key" });
    const cipher = login({ type: CipherType.SshKey, sshKey });
    const privateKey = { field: "privateKey" as const, fieldName: null as string | null };
    jest.mocked(import_ssh_key).mockReturnValue({
      privateKey: "new key",
      publicKey: "public",
      fingerprint: "print",
    });

    expect(getVaultValue(cipher, privateKey)).toBe("old key");
    expect(getVaultValue(login(), privateKey)).toBeNull();
    expect(setVaultValue(login(), privateKey, "key")).toBe(false);
    expect(setVaultValue(cipher, privateKey, "key")).toBe(true);
    expect(import_ssh_key).toHaveBeenCalledWith("key");
    expect(cipher.sshKey).toMatchObject({
      privateKey: "new key",
      publicKey: "public",
      keyFingerprint: "print",
    });
  });

  it("says where a custom field is among all fields", () => {
    const cipher = login({
      fields: [field("on", "true", FieldType.Boolean), field("token", "abc")],
    });
    expect(toFieldPosition(cipher, custom("token"))).toEqual({ fieldPosition: 1 });
    expect(toFieldPosition(cipher, custom("gone"))).toEqual({ fieldPosition: null });
    expect(toFieldPosition(cipher, of("notes"))).toEqual({});
  });

  it("refuses entries which are deleted or whose passwords are hidden", () => {
    expect(isReadable(login())).toBe(true);
    expect(isReadable(login({ deletedDate: new Date() }))).toBe(false);
    expect(isReadable(login({ viewPassword: false }))).toBe(false);
    expect(isReadable(login({ decryptionFailure: true }))).toBe(false);
  });
});
