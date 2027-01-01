import {
  hasControlCharacters,
  hasHiddenCharacters,
  visibleText,
  visibleValue,
} from "./visible-text";

/** One of each family which can't be seen. */
const UNSEEN: [string, string][] = [
  ["a left-to-right mark", "\u200e"],
  ["a right-to-left mark", "\u200f"],
  ["the Arabic letter mark", "\u061c"],
  ["an embedding", "\u202a"],
  ["an override", "\u202e"],
  ["an isolate", "\u2066"],
  ["a zero width space", "\u200b"],
  ["a zero width joiner", "\u200d"],
  ["a word joiner", "\u2060"],
  ["a byte order mark", "\ufeff"],
  ["a tag character", "\u{e0041}"],
  ["an unassigned tag character", "\u{e0000}"],
  ["a blank braille pattern", "\u2800"],
  ["a no-break space", "\u00a0"],
  ["a wide space", "\u3000"],
  ["a reserved ignorable", "\u2065"],
  ["another reserved ignorable", "\ufff0"],
  ["a filler", "\u3164"],
  ["the Khitan filler", "\u{16fe4}"],
  ["an empty note head", "\u{1d159}"],
  ["a variation selector", "\ufe00"],
  ["a line separator", "\u2028"],
  ["a private use character", "\ue000"],
  ["an unassigned character", "\u0378"],
];

describe("visibleText", () => {
  it.each([
    "DB_PASSWORD für den Shop",
    " spaces  at the ends ",
    "🔑 keys",
    "❤️ media",
    "👨‍👩‍👧 family",
    "👩🏽‍💻 dev",
    "1️⃣ first",
  ])("keeps %s", (name) => {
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

describe.each(UNSEEN)("%s", (_, character) => {
  const text = `a${character}b`;
  const code = character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");

  it("is written out in names and values", () => {
    expect(visibleText(text)).toBe(`a⟨U+${code}⟩b`);
    expect(visibleValue(text)).toBe(`a⟨U+${code}⟩b`);
  });

  it("is asked about before a name or a value is copied", () => {
    expect(hasHiddenCharacters(text)).toBe(true);
    expect(hasControlCharacters(text)).toBe(true);
  });
});

describe("visibleValue", () => {
  it("keeps line breaks, tabs, spaces and emoji", () => {
    const value = " für\n  den\r\n\tShop 👩🏽‍💻 ";
    expect(visibleValue(value)).toBe(value);
    expect(hasControlCharacters(value)).toBe(false);
  });
});
