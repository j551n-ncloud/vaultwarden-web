import { suggestNames } from "./suggested-names";

const password = { field: "password" as const, fieldName: null as string | null };
const username = { field: "username" as const, fieldName: null as string | null };
const custom = (fieldName: string | null) => ({ field: "custom" as const, fieldName });

describe("suggested names", () => {
  it("joins the entry and the value", () => {
    expect(suggestNames("Shop database", [username, password, custom("API token")])).toEqual([
      "SHOP_DATABASE_USERNAME",
      "SHOP_DATABASE_PASSWORD",
      "SHOP_DATABASE_API_TOKEN",
    ]);
  });

  it.each([
    ["  Fritz!Box (Büro) ", "FRITZ_BOX_BURO_PASSWORD"],
    ["Straße", "STRASSE_PASSWORD"],
    ["3D printer", "_3D_PRINTER_PASSWORD"],
    ["密码", "PASSWORD"],
    ["", "PASSWORD"],
    // `vwsm run` would refuse these
    ["Git", "MY_GIT_PASSWORD"],
    ["ssh nas", "MY_SSH_NAS_PASSWORD"],
    ["Python", "MY_PYTHON_PASSWORD"],
    ["GitLab", "GITLAB_PASSWORD"],
  ])("makes a variable of %j", (entryName, name) => {
    expect(suggestNames(entryName, [password])).toEqual([name]);
  });

  it("shortens very long names", () => {
    const entryName = `${"a".repeat(59)} ${"b".repeat(1000)}`;

    expect(suggestNames(entryName, [password])).toEqual([`${"A".repeat(59)}_PASSWORD`]);
  });

  it("never suggests the same name twice", () => {
    expect(suggestNames("NAS", [password, custom("Password"), custom("pass-word")])).toEqual([
      "NAS_PASSWORD",
      "NAS_PASSWORD_2",
      "NAS_PASS_WORD",
    ]);
    expect(suggestNames("密码", [custom("密码"), custom(null)])).toEqual(["SECRET", "SECRET_2"]);
  });
});
