/**
 * Characters that must not reach a prompt, a report or a terminal as they are: the control characters (a line break among them,
 * which can end a prompt's block and start another), and the ones that reorder or hide text (direction marks, overrides and isolates,
 * zero-width and invisible formatting, line and paragraph separators, the byte-order mark, the tag characters). The same set the
 * engine removes from outside text (engine/src/ph4/imported_leads.py).
 */
const UNSAFE = "\\x00-\\x1f\\x7f-\\x9f\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff\\u{e0000}-\\u{e007f}";
const ANY = new RegExp(`[${UNSAFE}]`, "u");
const EACH = new RegExp(`[${UNSAFE}]`, "gu");

/** Whether the text holds a control, direction or invisible character. */
export const hasHiddenCharacters = (text: string): boolean => ANY.test(text);

/** The text with each such character replaced by `by` (a space unless told otherwise); the characters listed in `keep` stay (a text that keeps its tabs and line breaks). */
export const withoutHiddenCharacters = (text: string, by = " ", keep = ""): string => text.replace(EACH, character => (keep.includes(character) ? character : by));

/** The text with each such character spelled out as \u{code}: a name that held one, shown without any of it taking effect. */
export const spellHiddenCharacters = (text: string): string => text.replace(EACH, character => `\\u{${character.codePointAt(0)!.toString(16)}}`);
