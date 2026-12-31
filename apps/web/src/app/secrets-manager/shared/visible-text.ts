/**
 * Characters which take up no space, change the direction of the text or are controls: `Cc` and `Cf` are controls and
 * formatting, `Zl` and `Zp` separate lines, and the others look empty although they are letters.
 */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]|\p{Variation_Selector}|\u034f|\u17b4|\u17b5/u;

/** Emoji such as a heart or a family are made of several characters, some of them hidden. */
const EMOJI = /\p{Extended_Pictographic}\ufe0f?(?:\u200d\p{Extended_Pictographic}\ufe0f?)*/u;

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

/** For names, where line breaks aren't normal either. */
export function hasHiddenCharacters(name: string): boolean {
  return visibleText(name) !== name;
}

/** Whether pasting it into a terminal could do more than insert text, or it reads differently than it is. Line breaks and tabs are normal in a value. */
export function hasControlCharacters(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(
    text,
  );
}
