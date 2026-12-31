import { SmSecret, SmSecretVersion } from "../shared/secrets-manager.models";

import { secretHistory } from "./secret-history";

const secret = {
  value: "now",
  valueFromVault: true,
  creationDate: "2026-01-01",
} as SmSecret;

const version = (id: string, date: string, editor: string, fromVault = false) =>
  ({ id, value: id, date, editorOrganizationUserId: editor, fromVault }) as SmSecretVersion;

describe("secret history", () => {
  it("takes date and editor of a value from the version it replaced", () => {
    const rows = secretHistory(secret, [
      version("second", "2026-03-01", "bea", true),
      version("first", "2026-02-01", "alex"),
    ]);

    expect(rows).toMatchObject([
      { type: "current", value: "now", since: "2026-03-01", fromVault: true },
      { versionId: "second", since: "2026-02-01", fromVault: true },
      { versionId: "first", since: "2026-01-01", fromVault: false, editor: null },
    ]);
    expect(rows[0].editor?.editorOrganizationUserId).toBe("bea");
    expect(rows[1].editor?.editorOrganizationUserId).toBe("alex");
  });

  it("has only the current value for a secret which was never changed", () => {
    expect(secretHistory(secret, [])).toMatchObject([
      { type: "current", since: "2026-01-01", editor: null },
    ]);
  });

  it("doesn't know since when the oldest value applies when older ones were dropped", () => {
    const versions = Array.from({ length: 10 }, (_, i) =>
      version(`${i}`, `2026-02-${20 - i}`, "a"),
    );

    expect(secretHistory(secret, versions).at(-1)).toMatchObject({ since: null, editor: null });
  });

  it("puts a newer value of the vault on top", () => {
    const since = new Date("2026-04-01");

    const rows = secretHistory(secret, [], { value: "vault", since });

    expect(rows.map(({ type }) => type)).toEqual(["vault", "current"]);
    expect(rows[0]).toMatchObject({ value: "vault", since });
  });
});
