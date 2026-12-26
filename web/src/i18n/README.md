# Interface translation

The dashboard is written in English and can be shown in French, Spanish, German or simplified Chinese. The English sentence is the key:
`t("Cancel")` looks `Cancel` up in the dictionary of the page's language (`locales/<code>.json`) and shows the key itself when there is
no entry, so a sentence that is not translated yet appears in English and never breaks a screen. French, Spanish and simplified Chinese are complete;
the German dictionary is empty until someone fills it. No translation service is involved: the dictionaries are files in
this folder, built into the dashboard.

## Using it

- `t("Save {count} items", { count })` in a component, a constant, a toast or any helper. A placeholder is written `{name}`.
- `tRich("Open {link} to see it", { link: <a href="#/x">the page</a> })` when a sentence has an element inside it (`i18n/rich.tsx`).
- `msg("Not looked up yet")` marks a sentence where it is written but shown somewhere else (a table of words, a constant, code that the
  server runs too). It returns the sentence unchanged. The screen that shows it writes `t(sentence)`.
- `say("{count} hosts", { count })` in `src/shared`, for a sentence shared code builds and the dashboard shows as it is. It answers in
  English in the server and the command line, and in the page's language in the dashboard, which hands it its translator when it starts
  (`install.ts`). Never for anything saved, sent to the server or to a model, compared, or written into an exported file.
- `tServer(message)` for a sentence the server wrote in English (an error, a status line). It finds the exact sentence, or a sentence
  with `{placeholders}` that the message fills (`server.ts`). Mark those sentences with `msg()`; a reworded server sentence that is not
  marked again is shown in English.
- `t("Open@@state")` when one English word needs two translations. The part from `@@` is never shown. Only in the dashboard's own code.
- `msg`, `say`, `formatNumber` and the translator they use live in `src/shared/i18n-mark.ts` so that shared code can use them.
- Write a sentence whole, with a `{placeholder}` for what changes. Never build one by joining pieces, and never put `${}` in the key:
  another language orders the words differently.
- Numbers and dates: `intlLocale` and `dateLocale` (here), `formatNumber` (shared).
- Not translated: names of products, what is typed (hosts, commands, keys), what the server stores or sends (the levels `critical`,
  `high`, the engagement record, the run's record), data from scans and runs, exported files and what is sent to a model.

## Adding a sentence or a language

1. Write the English sentence in `t()`, `msg()` or `say()`.
2. Add its French in `locales/fr.json` (keys are kept in order: `bun scripts/i18n-check.ts --sort`). The same key goes into every other
   dictionary that is not empty.
3. Run `bun run i18n` (`bun run check` runs the same check through `tests/i18n-parity.test.ts`). It fails when a sentence has no French,
   when a dictionary that has one sentence does not have them all, when a translation is no longer used, when it drops or renames a
   placeholder, when a file is out of order, or when a sentence is built by joining.

`bun scripts/i18n-hardcoded.ts` lists English written straight into the dashboard; `tests/i18n-hardcoded.test.ts` fails on any.

A new language is a new `locales/<code>.json`, registered in `Locale`, `LOCALES` (`translate.ts`), `DICTIONARIES` (`index.ts`) and
`OTHER_LANGUAGES` (`scripts/i18n-check.ts`).

## The language

The choice is made with the globe at the bottom of the sidebar, or in Settings > Workspace. It is kept in this browser (`localStorage`,
key `omniwarrant-locale`), is never sent anywhere and is not part of the server's settings. English is the default: the browser's
language is not guessed. The page reloads when the language changes, which is why `t()` can be used anywhere without hooks.

## The consent screens

The words of the consent dialog, of the red authorization notice and of the launch confirmation are locked by
`tests/i18n-consent.test.ts`: each sentence must still go through `t()` where it is shown, and its French must still say that testing
sends real attack traffic, that testing without permission is illegal, that the person alone answers for it, and that the confirmation
is asked again each time a run starts or resumes. A change to one of those sentences, or to its translation, fails the test until the
list there is looked at. `tests/i18n-consent-es.test.ts` and `tests/i18n-consent-zh.test.ts` do the same for the Spanish and Chinese words. The dialog's behaviour (box unticked each time, a named authorizer, the targets listed) does not depend on the
language. A translation into Spanish, German or Chinese must say the same, with no warning left out.
