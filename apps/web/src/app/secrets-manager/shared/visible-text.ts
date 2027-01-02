/**
 * Everything which shows nothing or only a blank, or changes the direction of the text: controls (`Cc`), formatting
 * (`Cf`), line separators, what is ignorable by default (fillers, variation selectors, tags), other spaces than the
 * plain one, characters without a picture of their own (unassigned, private use), and three blank symbols. `vwsm`
 * marks the same ones, see its `names.rs`.
 */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cn}\p{Co}\p{Default_Ignorable_Code_Point}\u2800\u{1d159}]|\u{16fe4}|(?! )\p{Zs}/u;

/** Emoji such as a heart or a family are made of several characters, some of them hidden. */
const PICTURE = /\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?/u;
const EMOJI = new RegExp(
  `${PICTURE.source}(?:\\u200d${PICTURE.source})*|[0-9#*]\\ufe0f\\u20e3`,
  "u",
);

const EMOJI_OR_HIDDEN = new RegExp(`(${EMOJI.source})|${HIDDEN.source}`, "gu");

/**
 * Shows characters which can't be seen, for example as `⟨U+200B⟩`. This is for names: a machine account can choose
 * them too, and two names must not look the same.
 */
export function visibleText(name: string): string {
  return name.replace(
    EMOJI_OR_HIDDEN,
    (character, emoji) =>
      emoji ?? `⟨U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
}

/** Like `visibleText` for a value which is only shown. Line breaks and tabs are normal there. */
export function visibleValue(value: string): string {
  return value
    .split(/([\t\n\r])/)
    .map((part) => (/^[\t\n\r]$/.test(part) ? part : visibleText(part)))
    .join("");
}

/** For names, where line breaks aren't normal either. */
export function hasHiddenCharacters(name: string): boolean {
  return visibleText(name) !== name;
}

/** Whether pasting it into a terminal could do more than insert text, or it reads differently than it is. */
export function hasControlCharacters(value: string): boolean {
  return visibleValue(value) !== value;
}
