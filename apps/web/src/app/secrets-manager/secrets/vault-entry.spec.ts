import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";

import { SmSecret, SmSecretLink } from "../shared/secrets-manager.models";

import { isTooLong, linkTo, newerVaultValue } from "./vault-entry";

const cipher = Object.assign(new CipherView(), {
  type: CipherType.Login,
  login: Object.assign(new LoginView(), { username: "admin", password: "new" }),
});

const secret = (link: Partial<SmSecretLink>, value = "old") =>
  ({
    value,
    link: {
      field: "password",
      fieldName: null,
      state: "vaultChanged",
      passwordDateKnown: (link.field ?? "password") === "password",
      ...link,
    },
  }) as SmSecret;

describe("newer value of the vault", () => {
  it("is there when the vault was changed", () => {
    expect(newerVaultValue(secret({}), cipher)).toBe("new");
    expect(newerVaultValue(secret({ state: "bothChanged" }), cipher)).toBe("new");
    expect(newerVaultValue(secret({ keptDifferent: true }), cipher)).toBe("new");
  });

  it("isn't when only the secret was changed, the values are equal or the entry is in the trash", () => {
    expect(newerVaultValue(secret({ state: "secretChanged" }), cipher)).toBeNull();
    expect(newerVaultValue(secret({ state: "synced" }), cipher)).toBeNull();
    expect(newerVaultValue(secret({}, "new"), cipher)).toBeNull();
    expect(newerVaultValue(secret({ entryInTrash: true }), cipher)).toBeNull();
  });

  it("isn't taken for a rejected value when something else in the entry was changed", () => {
    expect(newerVaultValue(secret({ field: "username", keptDifferent: true }), cipher)).toBeNull();
    expect(newerVaultValue(secret({ field: "username" }), cipher)).toBe("admin");
    const blob = { keptDifferent: true, passwordDateKnown: false };
    expect(newerVaultValue(secret(blob), cipher)).toBeNull();
  });

  it("connects a custom field with its position", () => {
    const fields = [{ name: "other" }, { name: "token", type: FieldType.Hidden }];
    const entry = Object.assign(new CipherView(), {
      id: "c1",
      fields: fields.map((field) => Object.assign(new FieldView(), field)),
    });
    expect(linkTo(entry, { field: "custom", fieldName: "token" }).fieldPosition).toBe(1);
    expect(linkTo(entry, { field: "notes", fieldName: null })).not.toHaveProperty("fieldPosition");
  });

  it("knows what the server refuses as too long", () => {
    expect(isTooLong("a".repeat(26_191))).toBe(false);
    expect(isTooLong("a".repeat(26_192))).toBe(true);
    expect(isTooLong("ü".repeat(13_096))).toBe(true);
  });
});
