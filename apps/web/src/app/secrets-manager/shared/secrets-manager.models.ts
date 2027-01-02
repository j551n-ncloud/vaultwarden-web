/** Something with an encrypted name. */
export interface SmEntry {
  id: string;
  organizationId: string;
  /** For showing it: says so when the name can't be decrypted, and hidden characters are visible. */
  name: string;
  /** Exactly as it was encrypted, `null` when it can't be decrypted. */
  originalName: string | null;
  /** As the server sent it, since it compares this when something is saved. */
  revisionDate: string;
}

export interface SmProject extends SmEntry {
  /** Whether the user may create and change secrets in it. */
  write?: boolean;
}

/** Which value of a vault entry. A custom field is found by its name. */
export type SmLinkField = "password" | "username" | "privateKey" | "notes" | "custom";

export interface SmLinkTarget {
  cipherId: string;
  field: SmLinkField;
  /** Only for a custom field. `null` there when it can't be decrypted. */
  fieldName: string | null;
}

/** What to save about the connection of a secret. */
export interface SmLinkInput extends SmLinkTarget {
  /** Of the entry the value was read from. The server refuses it when there is a newer one. */
  cipherRevisionDate: Date;
  /** Somebody decided that the secret and the entry keep different values. */
  keptDifferent?: boolean;
}

/** The vault entry a secret is connected to, and which side was changed since both were the same. */
export interface SmSecretLink extends SmLinkTarget {
  /** As the server has it, so that it doesn't look like another field when it is sent back. */
  encryptedFieldName: string | null;
  state: "synced" | "vaultChanged" | "secretChanged" | "bothChanged";
  /** Something in the entry was changed, not necessarily this value. */
  entryTouched: boolean;
  /** Whether the server knows when exactly this value was changed, only for passwords which aren't in the new format. */
  passwordDateKnown: boolean;
  entryInTrash: boolean;
  keptDifferent: boolean;
  /** The last change of the secret which the entry doesn't have. */
  secretChangedDate: string | null;
  secretChangedByMachineAccountId: string | null;
  secretChangedByOrganizationUserId: string | null;
}

export interface SmSecretListItem extends SmEntry {
  creationDate: string;
  project: { id: string; name: string } | null;
  link: SmSecretLink | null;
  /** Connected to a vault entry. Members only get to know this, and nothing else of the connection. */
  connected?: boolean;
  /** What the server says about changing it, see `SmRights.mayWrite`. */
  write?: boolean;
  /** When the first certificate in the value runs out, `null` without one or when it can't be read. */
  expiryDate: Date | null;
}

export interface SmSecret extends SmSecretListItem {
  /** `null` when it can't be decrypted. */
  value: string | null;
  note: string | null;
  valueFromVault: boolean;
}

export interface SmSecretInput {
  name: string;
  value: string;
  note: string;
  projectId: string | null;
  /** `null` disconnects the secret. With a value it means that the value was copied from there. */
  link?: SmLinkInput | null;
}

export interface SmSecretVersion {
  id: string;
  /** `null` when it can't be decrypted. */
  value: string | null;
  /** When it was replaced. */
  date: string;
  editorMachineAccountId: string | null;
  editorOrganizationUserId: string | null;
  /** It was copied from the connected vault entry. */
  fromVault: boolean;
}

export interface SmMachineAccount extends SmEntry {
  /** When it changes a secret, it also changes the connected vault entry. */
  mayChangeVault: boolean;
}

export interface SmProjectAccess {
  projectId: string;
  write: boolean;
}

export interface SmProjectAccessList {
  access: SmProjectAccess[];
  mayChangeVault: boolean;
  /** Changes with the access, for noticing that somebody else changed it. */
  version: string;
}

/** A member or group with access to a project. */
export interface SmPersonAccess {
  type: "member" | "group";
  /** Of the membership or the group. */
  id: string;
  write: boolean;
  /** Only when saving: the server refuses the list when the member or group has another name by now. */
  expectedName?: string;
  /** Only from the server, for a member: the entry does nothing while the member may not use the Secrets Manager. */
  notAllowed?: true;
}

/** A member or group who loses access, with the name which was shown. */
export interface SmPersonRemoval {
  type: SmPersonAccess["type"];
  id: string;
  expectedName: string;
}

export interface SmPeopleAccessList {
  access: SmPersonAccess[];
  /** Changes with the access, for noticing that somebody else changed it. */
  version: string;
}

export interface SmAccessToken {
  id: string;
  name: string;
  expireAt: string | null;
}

/** A member of the organization, as the official path for their names gives them. */
export interface SmMember {
  id: string;
  userId: string;
  name: string;
  email: string;
}
