import { SmLinkField } from "../shared/secrets-manager.models";

/**
 * `vwsm run` refuses these names, beginnings and this ending, since such variables change what a
 * command does. The list is `DENIED`, `DENIED_PREFIXES` and `DENIED_SUFFIX` in `vwsm/src/names.rs`
 * of the repository vaultwarden-sm-tools. Change both together, and the copy in the spec.
 */
export const REFUSED_NAMES = [
  "BASH_ENV ENV SHELLOPTS BASHOPTS PS0 PS1 PS2 PS4 PROMPT_COMMAND IFS PATH HOME SHELL ZDOTDIR",
  "NODE_OPTIONS NODE_PATH JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE OPENSSL_CONF OPENSSL_MODULES EDITOR VISUAL SUDO_EDITOR PAGER MANPAGER",
  "SYSTEMD_PAGER LESSOPEN LESSCLOSE BROWSER SUDO_ASKPASS RSYNC_RSH CVS_RSH MAKEFLAGS MAKEFILES",
  "MFLAGS GNUMAKEFLAGS GOFLAGS TAR_OPTIONS GCONV_PATH GLIBC_TUNABLES",
  // Code which a shell, an interpreter, a compiler or a TLS library loads
  "FPATH MODULE_PATH BASH_LOADABLES_PATH LUA_INIT CLASSPATH PHPRC PHP_INI_SCAN_DIR R_PROFILE",
  "R_PROFILE_USER DOTNET_STARTUP_HOOKS RUSTC_WRAPPER OPENSSL_ENGINES",
  // Commands which an editor runs at its start
  "VIMINIT GVIMINIT EXINIT",
  // Where every later command reads its configuration, or whom it trusts
  "ANSIBLE_CONFIG XDG_CONFIG_HOME CURL_HOME NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED",
].flatMap((names) => names.split(" "));
export const REFUSED_PREFIXES = [
  "LD_ DYLD_ PYTHON PERL RUBY GEM_ GIT_ SSH_ SSL_CERT_ VWSM_ NPM_CONFIG_",
].flatMap((prefixes) => prefixes.split(" "));
export const REFUSED_SUFFIX = "_PROXY";

/**
 * Changes a name which `vwsm run` would refuse. It ignores the case, which makes no difference here:
 * a suggested name is always upper case.
 */
function allowed(name: string): string {
  const refused =
    REFUSED_NAMES.includes(name) || REFUSED_PREFIXES.some((prefix) => name.startsWith(prefix));
  const start = refused ? `MY_${name}` : name;
  return start.endsWith(REFUSED_SUFFIX) ? `${start}_VALUE` : start;
}

/** Of the entry and of the value. Longer names are hard to use, and the server refuses very long ones. */
const MAX_PART = 60;

/** "Büro-NAS 2" becomes "BURO_NAS_2". Empty when nothing of it can be in the name of an environment variable. */
const toVariable = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .slice(0, MAX_PART)
    .replace(/^_|_$/g, "");

/** A name for each value of an entry, which programs can use for an environment variable. */
export function suggestNames(
  entryName: string,
  values: { field: SmLinkField; fieldName: string | null }[],
): string[] {
  const used = new Set<string>();
  return values.map(({ field, fieldName }) => {
    const value = field === "privateKey" ? "private_key" : field;
    const parts = [entryName, field === "custom" ? (fieldName ?? "") : value];
    const joined = parts.map(toVariable).filter(Boolean).join("_") || "SECRET";
    const base = joined.replace(/^(?=\d)/, "_");
    let name = allowed(base);
    // With a number at the end it can be a refused one again, like `GEM_2`
    for (let count = 2; used.has(name); count++) {
      name = allowed(`${base}_${count}`);
    }
    used.add(name);
    return name;
  });
}
