/**
 * Who authorized a test is a name a person can read. A name made only of blanks, or of characters that draw nothing (a zero-width
 * space, a soft hyphen, the Hangul filler, the Braille blank), would stand for nobody while passing a check that only trims, and the
 * run's record, its report and the engine's own record would name an authorizer nobody can read. A name therefore needs at least one
 * letter or digit that is not an ignorable character. The engine applies the same rule (engine/src/ph4/authorizer.py); every place that
 * asks "who authorized this" asks it through this function.
 */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Whether `value` names someone: text with at least one visible letter or digit. */
export function isNamedAuthorizer(value: unknown): value is string {
  return typeof value === "string" && LETTER_OR_DIGIT.test(value.replace(IGNORABLE, ""));
}
