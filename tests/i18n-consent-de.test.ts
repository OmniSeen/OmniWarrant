import { describe, expect, test } from "bun:test";
import { placeholders } from "../web/src/i18n/translate";
import de from "../web/src/i18n/locales/de.json";

/**
 * The consent screens and safeguard warnings in German: the same warnings as the English ones that tests/i18n-consent.test.ts locks in
 * French (which also checks that each sentence still goes through t() where it is shown). Each entry gives the start of a sentence and
 * the German words that carry its warning, the responsibility or the "ask again every time".
 */

const dictionary = de as Record<string, string>;

const LOCKED: [start: string, german: string[]][] = [
  ["Are you authorized to test this?", ["Sind Sie berechtigt"]],
  ["This sends real attack traffic.", ["echten Angriffsverkehr", "ohne die Erlaubnis", "illegal"]],
  ["I own these systems or have written permission to test them. ", ["schriftliche Erlaubnis", "Ich allein", "verantwortlich"]],
  ["I own these systems or have written permission to test them, and", ["schriftliche Erlaubnis", "ich allein", "verantwortlich"]],
  ["Authorized by", ["Autorisiert von"]],
  ["Excluded: never tested", ["wird nie getestet"]],
  ["Model providers that receive the target's data", ["erhalten", "Daten des Ziels"]],
  ["Name who authorized this test.", ["wer diesen Test autorisiert hat"]],
  ["These providers receive what the tester sends", ["nur, wenn", "nie nach einer Ablehnung"]],
  ["This provider receives what the tester sends", ["erhält", "Befehlsausgaben"]],
  ["Web search is on: the tester writes search words", ["Daten aus Ihrem Ziel", "sucht"]],
  ["Pressing the button asks this computer's DNS resolver", ["DNS-Resolver", "Sonst wird nichts gesendet", "kein Versprechen"]],
  ["This address is never opened by a test", ["von keinem Test"]],
  ["This is an address on a private network", ["privaten Netzwerk"]],
  [
    "I confirm I have permission to test these targets and understand",
    ["Erlaubnis", "echter Angriffsverkehr", "Ich allein", "verantwortlich", "Schäden", "Datenverluste", "Ausfälle", "haften nicht"],
  ],
  ["I confirm I have permission to test these targets and take", ["Erlaubnis", "volle Verantwortung"]],
  ["Confirm that you are authorized to test these targets.", ["berechtigt"]],
  ["Required. Who gave permission", ["Erforderlich", "erneut"]],
  ["Only test systems you own", ["nur", "schriftliche Erlaubnis", "illegal"]],
  ["I confirm I have permission to test this target and that", ["Erlaubnis", "ich allein", "verantwortlich"]],
  ["Only test targets you are authorized to test", ["nur", "testen dürfen"]],
  [
    "A pentest sends real attack traffic to every host",
    ["echten Angriffsverkehr", "schriftliche Erlaubnis", "illegal", "bei jedem Start oder Fortsetzen eines Laufs"],
  ],
  [
    "A pentest sends real attack traffic to the target",
    ["echten Angriffsverkehr", "schriftliche Erlaubnis", "illegal", "Bestätigung unter Autorisierung unten gelöscht", "bei jedem Start oder Fortsetzen eines Laufs"],
  ],
  ["Set up from the saved scope \"{scopeName}\", ", ["keine Einwilligung", "Häkchen nur, wenn"]],
  ["Set up from the saved scope \"{scopeName}\" for", ["keine Einwilligung", "Häkchen nur, wenn"]],
  ["It is a record of an authorization by", ["keine Einwilligung", "bestätigen erneut"]],
  ["The Assistant prepared this from your chat.", ["Nur Sie"]],
  ["A pentest only runs against systems", ["nur", "testen dürfen", "illegal"]],
  ["I am authorized to test this target and every host in scope", ["berechtigt", "ich allein", "verantwortlich"]],
  ["A note is guidance for the tester.", ["keine Autorisierung"]],
  // The safeguards: what the guard, the proxy, the marker and the consent dialog are said to do.
  ["Starting or resuming a pentest needs the consent dialog's answer.", ["Einwilligungsdialogs", "Häkchen"]],
  ["The command line cannot start or resume a run", ["keinen Lauf starten oder fortsetzen", "Einwilligungsdialog"]],
  ["Every request keeps its X-OmniWarrant-Engagement header", ["X-OmniWarrant-Engagement", "erkennen"]],
  ["Destructive tests are allowed for this pentest, so the guard", ["erlaubt", "ausgeschaltet"]],
  ["The tester may only send traffic to these hosts. Everything else is blocked by the sandbox, and so", ["nur an diese Hosts", "blockiert", "ausgeschlossene Host"]],
  ["This tab only shows what the safeguards did.", ["nichts hier kann eine Ablehnung genehmigen", "keine Einstellung schaltet eine aus", "neue Bestätigung der Autorisierung"]],
];

/** The one sentence that starts this way (the whole key when it is one). */
function keyStarting(start: string): string {
  if (Object.hasOwn(dictionary, start)) return start;
  const found = Object.keys(dictionary).filter((key) => key.startsWith(start));
  expect(found).toHaveLength(1);
  return found[0] as string;
}

describe("the consent's words in German", () => {
  for (const [start, german] of LOCKED) {
    test(`is translated with the same warning: ${start}`, () => {
      const key = keyStarting(start);
      const sentence = dictionary[key] as string;
      expect(sentence).not.toBe(key);
      expect(placeholders(sentence)).toEqual(placeholders(key));
      for (const word of german) expect(sentence.toLowerCase()).toContain(word.toLowerCase());
      if (key.length > 60) expect(sentence.length).toBeGreaterThan(key.length * 0.5);
    });
  }
});
