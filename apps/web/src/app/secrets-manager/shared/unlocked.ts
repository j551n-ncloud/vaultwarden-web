import { firstValueFrom } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { UserId } from "@bitwarden/common/types/guid";

/** Whether this user is still the active one and unlocked. Both can end at any moment when something is waited for. */
export async function isUnlocked(
  accountService: AccountService,
  authService: AuthService,
  userId: UserId,
): Promise<boolean> {
  const account = await firstValueFrom(accountService.activeAccount$);
  return (
    account?.id === userId &&
    (await firstValueFrom(authService.authStatusFor$(userId))) === AuthenticationStatus.Unlocked
  );
}
