import { isStartWord, pentestAction } from "../../src/shared/pentest-commands";

/**
 * What the shared EmptyState (components/EmptyState.tsx) may offer to copy.
 *
 * An empty screen tells the user what to do next, and sometimes that is a command for a terminal. The command is shown and copied,
 * never run, and it is checked here first: one line, `omniwarrant ...`, no shell syntax that could chain or redirect something, and,
 * for a pentest, only a word the command line takes. A pentest is started or resumed only from the dashboard's consent dialog, so
 * no empty screen can hand out a command that starts one, whatever a caller passes in.
 */

/** The commands the empty screens offer. Each is a real command: tests/web/empty-state.test.ts parses every one with the CLI's own parser. */
export const EMPTY_COMMANDS = {
  scan: "omniwarrant scan /path/to/project",
  findings: "omniwarrant findings --all",
  docker: "omniwarrant docker status",
} as const;

/** Longest command an empty screen shows; a long one would not fit its line. */
const LONGEST = 120;

/** A newline, a pipe, a redirection, a chain, a substitution or an escape: nothing a pasted line should be able to do beyond one command. */
const SHELL_SYNTAX = /[\r\n;&|`$<>\\(){}]/;

/**
 * The command to show and copy, or nothing when it is not one an empty screen may offer. A line that is not `omniwarrant ...`, is too
 * long, has shell syntax, or is a `pentest` command that is not one of the command line's reads and its stop, gives nothing.
 */
export function emptyCommand(command: string | undefined): string | undefined {
  const text = command?.trim();
  if (!text || text.length > LONGEST || SHELL_SYNTAX.test(text)) return undefined;
  const words = text.split(/\s+/);
  if (words[0] !== "omniwarrant") return undefined;
  // `pentest` anywhere but as the command word (after an option, say) is not a form the command line reads: refuse it.
  if (words.slice(2).some((word) => word.toLowerCase() === "pentest")) return undefined;
  if (words[1]?.toLowerCase() === "pentest" && words[1] !== "pentest") return undefined;
  if (words[1] === "pentest") {
    // A start word anywhere in it, as a word or as a flag, is refused; so is an action the command line does not have.
    if (words.some((word) => isStartWord(word.replace(/^-+/, "")))) return undefined;
    if (pentestAction(words[2]) === undefined) return undefined;
  }
  return text;
}
