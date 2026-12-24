# Interface translation

The dashboard is written in English and can be shown in French. The English sentence is the key: `t("Cancel")` looks `Cancel` up in
the French dictionary (`locales/fr.json`) and shows the key itself when there is no entry, so a sentence that is not translated yet
appears in English and never breaks a screen.

## Using it

- `t("Save {count} items", { count })` in a component, a constant, a toast or any helper. A placeholder is written `{name}`.
- `tRich("Open {link} to see it", { link: <a href="#/x">the page</a> })` when a sentence has an element inside it (`i18n/rich.tsx`).
- `msg("Not looked up yet")` marks a sentence where it is written but shown somewhere else (a table of words, a constant, code that the
  server runs too). It returns the sentence unchanged. The screen that shows it writes `t(sentence)`. `msg` lives in
  `src/shared/i18n-mark.ts` so that shared code can use it.
- Write a sentence whole, with a `{placeholder}` for what changes. Never build one by joining pieces, and never put `${}` in the key:
  another language orders the words differently.
- Not translated: names of products, what is typed (hosts, commands, keys), what the server stores or sends (the levels `critical`,
  `high`, the engagement record, the run's record), and what is sent to a model.

## Adding a sentence or a language

1. Write the English sentence in `t()` or `msg()`.
2. Add its French in `locales/fr.json` (keys are kept in order: `bun scripts/i18n-check.ts --sort`).
3. Run `bun run i18n` (`bun run check` runs the same check through `tests/i18n-parity.test.ts`). It fails when a sentence has no French, when a French sentence is no longer used,
   when a translation drops or renames a placeholder, when the file is out of order, or when a sentence is built by joining.

A new language is a new `locales/<code>.json`, registered in `Locale`, `LOCALES` (`translate.ts`) and `DICTIONARIES` (`index.ts`), and
checked by the same script.

## The language

The choice is made in Settings > Workspace. It is kept in this browser (`localStorage`, key `omniwarrant-locale`), is never sent
anywhere and is not part of the server's settings. English is the default: the browser's language is not guessed. The page reloads when
the language changes, which is why `t()` can be used anywhere without hooks.

## The consent screens

The words of the consent dialog, of the red authorization notice and of the launch confirmation are locked by
`tests/i18n-consent.test.ts`: each sentence must still go through `t()` where it is shown, and its French must still say that testing
sends real attack traffic, that testing without permission is illegal, that the person alone answers for it, and that the confirmation
is asked again each time a run starts or resumes. A change to one of those sentences, or to its translation, fails the test until the
list there is looked at. The dialog's behaviour (box unticked each time, a named authorizer, the targets listed) does not depend on the
language.

## What is translated so far

The shell (menu, theme, settings), the consent dialog and everything around it, the new pentest assistant, the findings inbox and a
finding's page, triage, badges, and the Assistant's cards. Other screens (a run's pages, scans, the dashboard, onboarding) are still in
English and fall back to it: they are translated by adding `t()` to them and a line to `fr.json`.
