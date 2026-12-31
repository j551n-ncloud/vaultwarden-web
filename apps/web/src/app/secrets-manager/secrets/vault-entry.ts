import { filter, firstValueFrom, switchMap } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";

import { SmLinkInput, SmLinkTarget, SmSecret } from "../shared/secrets-manager.models";
import { getVaultValue, isReadable, toFieldPosition } from "../shared/vault-value";

/** The server takes 35,000 characters of encrypted text, which this many bytes still fit into. */
const MAX_VALUE_BYTES = 26_191;

export const isTooLong = (value: string): boolean =>
  new TextEncoder().encode(value).length > MAX_VALUE_BYTES;

/** All entries of the user, also those in the trash, once they are decrypted. */
export const loadCiphers = (
  accountService: AccountService,
  cipherService: CipherService,
): Promise<CipherView[]> =>
  firstValueFrom(
    accountService.activeAccount$.pipe(
      getUserId,
      switchMap((userId) => cipherService.cipherViews$(userId)),
      filter((ciphers) => ciphers != null),
    ),
  );

export const linkTo = (
  cipher: CipherView,
  { field, fieldName }: Pick<SmLinkTarget, "field" | "fieldName">,
): SmLinkInput => ({
  cipherId: cipher.id,
  field,
  fieldName,
  ...toFieldPosition(cipher, { field, fieldName }),
  cipherRevisionDate: cipher.revisionDate,
});

/** The value of the connected entry when it is newer than the one of the secret, otherwise `null`. */
export function newerVaultValue(secret: SmSecret, cipher: CipherView): string | null {
  const { link } = secret;
  if (
    link == null ||
    link.entryInTrash ||
    (link.state !== "vaultChanged" && link.state !== "bothChanged") ||
    // For these only the date of the whole entry is known, so this can be the value which was rejected before
    (link.keptDifferent && !link.passwordDateKnown) ||
    !isReadable(cipher)
  ) {
    return null;
  }
  const value = getVaultValue(cipher, link);
  return value === secret.value ? null : value;
}
