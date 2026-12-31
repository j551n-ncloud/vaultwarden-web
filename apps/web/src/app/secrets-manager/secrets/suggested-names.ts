import { SmLinkField } from "../shared/secrets-manager.models";

/** `vwsm run` refuses names which start like this, since such variables change what a command does. */
const REFUSED = /^(LD_|DYLD_|PYTHON|PERL|RUBY|GEM_|GIT_|SSH_|SSL_CERT_|VWSM_)/;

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
    const parts = [entryName, field === "custom" ? (fieldName ?? "") : field];
    const joined = parts.map(toVariable).filter(Boolean).join("_") || "SECRET";
    const base = REFUSED.test(joined) ? `MY_${joined}` : joined.replace(/^(?=\d)/, "_");
    let name = base;
    for (let count = 2; used.has(name); count++) {
      name = `${base}_${count}`;
    }
    used.add(name);
    return name;
  });
}
