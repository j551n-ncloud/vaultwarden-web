import { OrganizationUserType } from "@bitwarden/common/admin-console/enums";
import { Organization } from "@bitwarden/common/admin-console/models/domain/organization";

/**
 * Each organization switches the Secrets Manager on by itself. While it is off, nothing is asked of it, and only an Owner
 * sees it, with the page which switches it on.
 */
export const isSmOffForOwner = (organization: Organization | null | undefined): boolean =>
  organization?.type === OrganizationUserType.Owner &&
  organization.enabled &&
  !organization.useSecretsManager;

/** Whether there is a page of the Secrets Manager for the user: the Secrets Manager, or the one which says it is off. */
export const hasSmPage = (organization: Organization): boolean =>
  organization.canAccessSecretsManager || isSmOffForOwner(organization);
