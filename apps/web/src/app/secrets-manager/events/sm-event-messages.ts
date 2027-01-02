import { EventType } from "@bitwarden/common/dirt/event-logs";

const MESSAGE_KEYS: Record<number, string> = {
  [EventType.Secret_Retrieved]: "smEventSecretRead",
  [EventType.Secret_Created]: "smEventSecretCreated",
  [EventType.Secret_Edited]: "smEventSecretEdited",
  [EventType.Secret_Deleted]: "smEventSecretTrashed",
  [EventType.Secret_Permanently_Deleted]: "smEventSecretDeleted",
  [EventType.Secret_Restored]: "smEventSecretRestored",
  [EventType.Project_Created]: "smEventProjectCreated",
  [EventType.Project_Edited]: "smEventProjectEdited",
  [EventType.Project_Deleted]: "smEventProjectDeleted",
  [EventType.ServiceAccount_Created]: "smEventMachineAccountCreated",
  [EventType.ServiceAccount_Deleted]: "smEventMachineAccountDeleted",
  [EventType.ServiceAccount_TokenCreated]: "smEventTokenCreated",
  [EventType.ServiceAccount_TokenRevoked]: "smEventTokenRevoked",
  [EventType.ServiceAccount_AccessChanged]: "smEventAccessChanged",
  [EventType.ServiceAccount_Renamed]: "smEventMachineAccountRenamed",
  // ProjectAccessChanged, only the fork writes it
  [2290]: "smEventProjectAccessChanged",
  // The Secrets Manager was switched on or off, only the fork writes it
  [2291]: "smEventSwitched",
  // The check box "can access Secrets Manager" of a member was changed, only the fork writes it
  [2292]: "smEventMemberAccessChanged",
};

export const smEventMessageKey = (type: number): string => MESSAGE_KEYS[type] ?? "smEventOther";
