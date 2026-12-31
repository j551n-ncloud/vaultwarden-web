import { hasControlCharacters, hasHiddenCharacters, visibleText } from "./visible-text";

describe("visibleText", () => {
  it.each(["DB_PASSWORD für den Shop", "🔑 keys", "❤️ media", "👨‍👩‍👧 family"])("keeps %s", (name) => {
    expect(visibleText(name)).toBe(name);
  });

  it.each([
    ["an escape sequence", "a\u001b[31mb"],
    ["a change of the direction", "a\u202eb"],
    ["a zero width space", "a\u200bb"],
    ["an invisible letter", "a\u3164b"],
    ["a line break", "a\nb"],
    ["the joiner of emoji between letters", "a\u200db"],
  ])("shows %s", (_, text) => {
    const shown = visibleText(text);
    expect(shown).not.toBe(text);
    expect(shown).toMatch(/^a.+b$/);
  });
});

describe("hasControlCharacters", () => {
  it("accepts line breaks and tabs", () => {
    expect(hasControlCharacters("für\n  den\r\n\tShop 🔑")).toBe(false);
  });

  it("finds an escape sequence and a change of the direction", () => {
    expect(hasControlCharacters("a\u001b[31mb")).toBe(true);
    expect(hasControlCharacters("a\u202eb")).toBe(true);
  });
});

describe("hasHiddenCharacters", () => {
  it("finds a line break in a name", () => {
    expect(hasHiddenCharacters("a\nb")).toBe(true);
    expect(hasHiddenCharacters("❤️ media")).toBe(false);
  });
});
