import { REFUSED_NAMES, REFUSED_PREFIXES, REFUSED_SUFFIX, suggestNames } from "./suggested-names";

// A copy of `DENIED`, `DENIED_PREFIXES` and `DENIED_SUFFIX` in `vwsm/src/names.rs` of the
// repository vaultwarden-sm-tools. Change both together.
const EXPECTED_NAMES = `
  BASH_ENV ENV SHELLOPTS BASHOPTS PS0 PS1 PS2 PS4 PROMPT_COMMAND IFS PATH HOME SHELL ZDOTDIR
  NODE_OPTIONS NODE_PATH JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS CURL_CA_BUNDLE
  REQUESTS_CA_BUNDLE OPENSSL_CONF OPENSSL_MODULES EDITOR VISUAL SUDO_EDITOR PAGER MANPAGER
  SYSTEMD_PAGER LESSOPEN LESSCLOSE BROWSER SUDO_ASKPASS RSYNC_RSH CVS_RSH MAKEFLAGS MAKEFILES
  MFLAGS GNUMAKEFLAGS GOFLAGS TAR_OPTIONS GCONV_PATH GLIBC_TUNABLES FPATH MODULE_PATH
  BASH_LOADABLES_PATH LUA_INIT CLASSPATH PHPRC PHP_INI_SCAN_DIR R_PROFILE R_PROFILE_USER
  DOTNET_STARTUP_HOOKS RUSTC_WRAPPER OPENSSL_ENGINES VIMINIT GVIMINIT EXINIT ANSIBLE_CONFIG
  XDG_CONFIG_HOME CURL_HOME NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED
`
  .trim()
  .split(/\s+/);
const EXPECTED_PREFIXES =
  "LD_ DYLD_ PYTHON PERL RUBY GEM_ GIT_ SSH_ SSL_CERT_ VWSM_ NPM_CONFIG_".split(" ");

const password = { field: "password" as const, fieldName: null as string | null };
const username = { field: "username" as const, fieldName: null as string | null };
const custom = (fieldName: string | null) => ({ field: "custom" as const, fieldName });

describe("suggested names", () => {
  it("refuses the same names as `vwsm run`", () => {
    expect(REFUSED_NAMES).toEqual(EXPECTED_NAMES);
    expect(REFUSED_PREFIXES).toEqual(EXPECTED_PREFIXES);
    expect(REFUSED_SUFFIX).toBe("_PROXY");
  });

  // A name which starts with `_` is never suggested, since the `_` at the start goes away
  it.each(EXPECTED_NAMES.filter((name) => !name.startsWith("_")))("does not suggest %s", (name) => {
    expect(suggestNames("", [custom(name.toLowerCase())])).toEqual([`MY_${name}`]);
  });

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

  it("makes a name for a private key which `vwsm run` takes", () => {
    const privateKey = { field: "privateKey" as const, fieldName: null as string | null };
    expect(suggestNames("NAS", [privateKey])).toEqual(["NAS_PRIVATE_KEY"]);
    expect(suggestNames("SSH", [privateKey])).toEqual(["MY_SSH_PRIVATE_KEY"]);
  });

  it.each([
    ["Node", "options", "MY_NODE_OPTIONS"],
    ["", "Path", "MY_PATH"],
    ["npm config", "token", "MY_NPM_CONFIG_TOKEN"],
    ["NAS", "proxy", "NAS_PROXY_VALUE"],
    ["ssh", "proxy", "MY_SSH_PROXY_VALUE"],
  ])("makes a name which `vwsm run` takes of %j and %j", (entryName, fieldName, name) => {
    expect(suggestNames(entryName, [custom(fieldName)])).toEqual([name]);
  });

  it("checks a name again with the number at its end", () => {
    expect(suggestNames("密码", [custom("gem"), custom("Gem")])).toEqual(["GEM", "MY_GEM_2"]);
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
