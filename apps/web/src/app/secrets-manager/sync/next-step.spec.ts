import { SmSecretLink } from "../shared/secrets-manager.models";

import { mayDiffer, nextStep } from "./next-step";

const link = (changes: Partial<SmSecretLink> = {}): SmSecretLink => ({
  cipherId: "cipher",
  field: "password",
  fieldName: null,
  state: "synced",
  encryptedFieldName: null,
  entryTouched: false,
  passwordDateKnown: true,
  entryInTrash: false,
  keptDifferent: false,
  secretChangedDate: null,
  secretChangedByMachineAccountId: null,
  secretChangedByOrganizationUserId: null,
  ...changes,
});

describe("mayDiffer", () => {
  it("only when something was changed and the entry can be used", () => {
    expect(mayDiffer(null)).toBe(false);
    expect(mayDiffer(link())).toBe(false);
    expect(mayDiffer(link({ entryTouched: true }))).toBe(true);
    expect(mayDiffer(link({ state: "vaultChanged", entryTouched: true }))).toBe(true);
    expect(mayDiffer(link({ state: "secretChanged" }))).toBe(true);
    expect(mayDiffer(link({ state: "secretChanged", entryInTrash: true }))).toBe(false);
  });
});

describe("nextStep", () => {
  const states = ["synced", "vaultChanged", "secretChanged", "bothChanged"] as const;

  it("only settles equal values, whatever the dates say", () => {
    for (const state of states) {
      for (const keptDifferent of [false, true]) {
        expect(nextStep(link({ state, keptDifferent }), "same", "same")).toBe("settle");
      }
    }
  });

  it("copies a new value of the vault without asking", () => {
    expect(nextStep(link({ state: "vaultChanged" }), "old", "new")).toBe("copyToSecret");
    // Another program changed the password without its date
    expect(nextStep(link({ entryTouched: true }), "old", "new")).toBe("copyToSecret");
  });

  it("never decides when the secret has a new value", () => {
    for (const state of ["secretChanged", "bothChanged"] as const) {
      for (const vaultValue of ["vault", null]) {
        for (const keptDifferent of [false, true]) {
          expect(nextStep(link({ state, keptDifferent }), "secret", vaultValue)).toBe("ask");
        }
      }
    }
  });

  it("keeps what somebody left different on purpose, until the password is a new one", () => {
    const kept = { keptDifferent: true, entryTouched: true };
    expect(nextStep(link(kept), "secret", "vault")).toBe("settle");
    expect(nextStep(link({ ...kept, state: "vaultChanged" }), "secret", "new")).toBe(
      "copyToSecret",
    );
  });

  it("asks for others left different, since nobody knows whether they are new", () => {
    for (const field of ["username", "notes", "custom"] as const) {
      const kept = link({
        field,
        keptDifferent: true,
        entryTouched: true,
        passwordDateKnown: false,
        state: "vaultChanged",
      });
      expect(nextStep(kept, "secret", "vault")).toBe("ask");
    }
    // The same for the password of an entry which the server can't look into
    const blob = { keptDifferent: true, entryTouched: true, passwordDateKnown: false };
    expect(nextStep(link({ ...blob, state: "vaultChanged" }), "secret", "vault")).toBe("ask");
  });

  it("does nothing with an emptied field or a damaged secret", () => {
    expect(nextStep(link({ state: "vaultChanged" }), "secret", null)).toBe("nothing");
    for (const state of states) {
      expect(nextStep(link({ state }), null, "vault")).toBe("nothing");
      expect(nextStep(link({ state }), null, null)).toBe("nothing");
    }
  });
});
