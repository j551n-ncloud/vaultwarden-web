import { SmSecret, SmSecretVersion } from "../shared/secrets-manager.models";

/** The server drops older ones. */
const MAX_VERSIONS = 10;

type Editor = Pick<SmSecretVersion, "editorMachineAccountId" | "editorOrganizationUserId">;

export interface SecretHistoryRow {
  type: "vault" | "current" | "earlier";
  /** Only for an earlier value. */
  versionId?: string;
  value: string | null;
  /** Since when it applies, `null` when that isn't known any more. */
  since: string | Date | null;
  fromVault: boolean;
  /** Who set it, `null` when the server doesn't know. */
  editor: Editor | null;
}

/**
 * The server only says when a value was replaced and by whom. So a value was set when the one before it was replaced,
 * and the oldest one with the secret, unless there were older ones.
 */
export function secretHistory(
  secret: SmSecret,
  versions: SmSecretVersion[],
  vault?: { value: string; since: Date },
): SecretHistoryRow[] {
  const setWith = (replaced: SmSecretVersion | undefined) => ({
    since: replaced?.date ?? (versions.length < MAX_VERSIONS ? secret.creationDate : null),
    editor: replaced ?? null,
  });
  return [
    ...(vault ? [{ type: "vault" as const, ...vault, fromVault: false, editor: null }] : []),
    {
      type: "current",
      value: secret.value,
      fromVault: secret.valueFromVault,
      ...setWith(versions[0]),
    },
    ...versions.map((version, index) => ({
      type: "earlier" as const,
      versionId: version.id,
      value: version.value,
      fromVault: version.fromVault,
      ...setWith(versions[index + 1]),
    })),
  ];
}
