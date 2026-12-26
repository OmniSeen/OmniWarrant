import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { extractKeys } from "../scripts/i18n-check";
import { placeholders } from "../web/src/i18n/translate";
import fr from "../web/src/i18n/locales/fr.json";
import { AUTHORIZER_REQUIRED } from "../src/shared/pentest-consent";
import { consentProvidersNote } from "../src/shared/fallback";
import { authorizationNotice } from "../web/src/pages/pentests/authorization-notice";
import { consentReady, openingState } from "../web/src/pages/pentests/run-consent";

/**
 * The consent screens in French. A pentest is only run with the owner's permission, and the screens that ask for it say so in plain
 * words: that it sends real attack traffic, that testing without permission is illegal, and that the person alone answers for the test.
 * These words are locked here. Translating them must not make them weaker, and a change to the English sentence, or to the place that
 * shows it, fails this file until the French is looked at again.
 *
 * Each entry names the sentence (its key), the files that must still pass it through t() or msg(), and the French words that must be in
 * its translation: the ones that carry the warning, the responsibility or the "ask again every time".
 */

const ROOT = resolve(import.meta.dir, "..");
const dictionary = fr as Record<string, string>;
const CONSENT_DIALOG = "web/src/pages/pentests/PentestConsent.tsx";
const WIZARD = "web/src/pages/pentests/NewPentest.tsx";
const TARGETS = "web/src/pages/pentests/PentestTargets.tsx";
const NOTICE = "web/src/pages/pentests/authorization-notice.ts";
const ADDRESSES = "src/shared/pentest-addresses.ts";

interface Locked {
  key: string;
  files: string[];
  /** Words that the French sentence must contain (case does not matter). */
  french: string[];
}

const LOCKED: Locked[] = [
  // The consent dialog, asked each time a run starts or resumes.
  { key: "Are you authorized to test this?", files: [CONSENT_DIALOG], french: ["autorisé"] },
  { key: "This sends real attack traffic. Testing a system without its owner's permission is illegal in most places.", files: [CONSENT_DIALOG], french: ["trafic d'attaque", "illégal", "permission"] },
  { key: "I own these systems or have written permission to test them. I am solely responsible for this test and anything it causes.", files: [CONSENT_DIALOG], french: ["autorisation écrite", "seul responsable"] },
  { key: "I own these systems or have written permission to test them, and I am solely responsible for this test", files: [CONSENT_DIALOG], french: ["autorisation écrite", "seul responsable"] },
  { key: "Authorized by", files: [CONSENT_DIALOG, WIZARD], french: ["autorisé par"] },
  { key: "Excluded: never tested, even where the targets above would cover them", files: [CONSENT_DIALOG], french: ["jamais testés"] },
  { key: "Model providers that receive the target's data", files: [CONSENT_DIALOG], french: ["reçoivent", "données"] },
  { key: "The targets could not be loaded. Close this and try again.", files: [CONSENT_DIALOG], french: ["n'ont pas pu être chargées"] },
  { key: "Name who authorized this test.", files: ["src/shared/pentest-consent.ts"], french: ["autorisé"] },
  { key: "These providers receive what the tester sends and reads: requests, responses and command output from the target. The fallback receives it only when the first provider cannot answer (a refused key, no credit, an outage), never after a refusal.", files: ["src/shared/fallback.ts"], french: ["ne les reçoit que", "jamais après un refus"] },
  { key: "This provider receives what the tester sends and reads: requests, responses and command output from the target.", files: ["src/shared/fallback.ts"], french: ["reçoit", "sortie de commandes"] },
  { key: "Web search is on: the tester writes search words, which may include data from your target, and the model provider searches the web with them on its own servers.", files: [CONSENT_DIALOG], french: ["données de votre cible", "cherche"] },
  { key: "Pressing the button asks this computer's DNS resolver for each name above, and puts each ask on the Privacy screen. Nothing else is sent. A CDN or a DNS that rotates can answer differently later, so this is information, not a promise.", files: ["web/src/pages/pentests/consent-addresses.ts"], french: ["résolveur DNS", "Rien d'autre n'est envoyé", "pas une promesse"] },
  { key: "This address is never opened by a test, whatever the scope says.", files: [ADDRESSES], french: ["jamais ouverte"] },
  { key: "This is an address on a private network or this computer, not on the internet.", files: [ADDRESSES], french: ["réseau privé"] },
  // The launch's own confirmation, in the new pentest assistant.
  { key: "I confirm I have permission to test these targets and understand that testing sends real attack traffic to them. I am solely responsible for this test and its results, including any damage, data loss or downtime it causes. OmniWarrant and its authors are not liable.", files: [WIZARD], french: ["permission", "trafic d'attaque", "seul responsable", "dommage", "perte de données", "interruption", "pas responsables"] },
  { key: "I confirm I have permission to test these targets and take full responsibility for this test", files: [WIZARD], french: ["permission", "responsabilité"] },
  { key: "Confirm that you are authorized to test these targets.", files: [WIZARD], french: ["autorisé"] },
  { key: "Required. Who gave permission to test these targets. The consent dialog asks for it again.", files: [WIZARD], french: ["obligatoire", "redemande"] },
  { key: "Only test systems you own or have written permission to test. Testing anything else is illegal in most places.", files: [WIZARD], french: ["autorisation écrite", "illégal"] },
  // Adding one target to a saved pentest.
  { key: "I confirm I have permission to test this target and that I am solely responsible for the traffic sent to it.", files: [TARGETS], french: ["permission", "seul responsable"] },
  // The red notice where targets are typed.
  { key: "Only test targets you are authorized to test", files: [NOTICE], french: ["autorisé"] },
  { key: "A pentest sends real attack traffic to every host you add here. Add only systems you own or have written permission to test. Testing anything else is illegal in most places. You will name who authorized the test and confirm it in the last step, and confirm it again each time a run starts or resumes.", files: [NOTICE], french: ["trafic d'attaque", "autorisation écrite", "illégal", "chaque fois qu'une exécution démarre ou reprend"] },
  { key: "A pentest sends real attack traffic to the target and every host in scope. Keep to systems you own or have written permission to test. Testing anything else is illegal in most places. Changing the target, the scope or the excluded hosts clears the confirmation under Authorization below, and it is asked for again each time a run starts or resumes.", files: [NOTICE], french: ["trafic d'attaque", "autorisation écrite", "illégal", "efface la confirmation", "chaque fois qu'une exécution démarre ou reprend"] },
  // A saved scope is a record, never a consent.
  { key: "Set up from the saved scope \"{scopeName}\", authorized by {authorizedBy} on {authorizedOn}. A saved scope is a record, not consent: tick the box only if that permission still holds.", files: ["web/src/pages/pentests/scope-use.ts"], french: ["pas un consentement", "ne cochez la case que"] },
  { key: "Set up from the saved scope \"{scopeName}\" for {clientName}, authorized by {authorizedBy} on {authorizedOn}. A saved scope is a record, not consent: tick the box only if that permission still holds.", files: ["web/src/pages/pentests/scope-use.ts"], french: ["pas un consentement", "ne cochez la case que"] },
  { key: "It is a record of an authorization by {authorizedBy} on {authorizedOn}, not consent: you confirm again before the pentest launches.", files: ["web/src/pages/pentests/ScopePicker.tsx"], french: ["pas un consentement", "confirmez de nouveau"] },
  // The Assistant's card opens the same dialog.
  { key: "The Assistant prepared this from your chat. Check the targets and who authorized the test: only you can confirm them.", files: ["web/src/pages/HomePage.tsx"], french: ["vous seul"] },
  // What the dialog's button says.
  { key: "Launch pentest", files: [WIZARD], french: ["lancer"] },
  { key: "Resume", files: ["web/src/pages/pentests/PentestRunPage.tsx"], french: ["reprendre"] },
  { key: "Run pentest", files: ["web/src/pages/pentests/PentestDetail.tsx"], french: ["lancer"] },
  { key: "Cancel", files: [CONSENT_DIALOG], french: ["annuler"] },
];

const keysOf = (file: string) => new Set(extractKeys(file, readFileSync(join(ROOT, file), "utf8")).keys);

describe("the consent's words are locked", () => {
  for (const locked of LOCKED) {
    const name = locked.key.length > 70 ? `${locked.key.slice(0, 67)}...` : locked.key;

    test(`still goes through t() where it is shown: ${name}`, () => {
      for (const file of locked.files) expect(keysOf(file).has(locked.key)).toBe(true);
    });

    test(`is translated with the same warning: ${name}`, () => {
      const french = dictionary[locked.key];
      expect(french).toBeString();
      expect(french).not.toBe(locked.key);
      expect(placeholders(french as string)).toEqual(placeholders(locked.key));
      for (const word of locked.french) expect((french as string).toLowerCase()).toContain(word.toLowerCase());
    });
  }

  test("a French consent warning is not shorter than half the English one: nothing was cut out of it", () => {
    for (const locked of LOCKED.filter((entry) => entry.key.length > 60)) {
      expect((dictionary[locked.key] as string).length).toBeGreaterThan(locked.key.length * 0.5);
    }
  });
});

describe("the consent dialog's behaviour does not depend on the language", () => {
  test("it opens with its box unticked, and the button waits for the box, a name and the targets", () => {
    const opening = openingState();
    expect(opening.agreed).toBe(false);
    expect(consentReady(opening, ["app.example.com"])).toBe(false);
    expect(consentReady({ agreed: true, authorizedBy: "" }, ["app.example.com"])).toBe(false);
    expect(consentReady({ agreed: true, authorizedBy: "Jeanne Martin" }, [])).toBe(false);
    expect(consentReady({ agreed: true, authorizedBy: "Jeanne Martin" }, ["app.example.com"])).toBe(true);
  });

  test("what the server checks and records stays in English: the same sentence is the server's refusal in any language", () => {
    expect(AUTHORIZER_REQUIRED).toBe("Name who authorized this test.");
    expect(consentProvidersNote(["OpenAI"])).toStartWith("This provider receives");
    expect(consentProvidersNote(["OpenAI", "Morph (fallback)"])).toStartWith("These providers receive");
  });

  test("the red notice's words in English are the ones the locked sentences came from", () => {
    expect(authorizationNotice("targets").body).toContain("each time a run starts or resumes");
    expect(authorizationNotice("settings").body).toContain("each time a run starts or resumes");
  });

  test("the dialog translates what it shows and sends nothing of it: its answer carries hosts and a name, not words", () => {
    const source = readFileSync(join(ROOT, CONSENT_DIALOG), "utf8");
    const answer = readFileSync(join(ROOT, "web/src/pages/pentests/run-consent.ts"), "utf8");
    expect(source).toContain("<Checkbox checked={state.agreed}");
    expect(source).toContain("disabled={!ready}");
    expect(answer).not.toContain("i18n");
  });
});
