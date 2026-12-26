import { describe, expect, test } from "bun:test";
import { placeholders } from "../web/src/i18n/translate";
import es from "../web/src/i18n/locales/es.json";

/**
 * The consent screens in Spanish: the same warnings as the English ones that tests/i18n-consent.test.ts locks in French (which also
 * checks that each sentence still goes through t() where it is shown). Each entry gives the start of a sentence and the Spanish words
 * that carry its warning, the responsibility or the "ask again every time".
 */

const dictionary = es as Record<string, string>;

const LOCKED: [start: string, spanish: string[]][] = [
  ["Are you authorized to test this?", ["autorización"]],
  ["This sends real attack traffic.", ["tráfico de ataque real", "sin el permiso", "ilegal"]],
  ["I own these systems or have written permission to test them. ", ["permiso por escrito", "único responsable"]],
  ["I own these systems or have written permission to test them, and", ["permiso por escrito", "único responsable"]],
  ["Authorized by", ["autorizado por"]],
  ["Excluded: never tested", ["nunca se prueban"]],
  ["Model providers that receive the target's data", ["reciben", "datos"]],
  ["Name who authorized this test.", ["autorizó"]],
  ["These providers receive what the tester sends", ["solo cuando", "nunca después de una negativa"]],
  ["This provider receives what the tester sends", ["recibe", "salida de comandos"]],
  ["Web search is on: the tester writes search words", ["datos de su objetivo", "busca"]],
  ["Pressing the button asks this computer's DNS resolver", ["resolutor DNS", "No se envía nada más", "no una promesa"]],
  ["This address is never opened by a test", ["nunca"]],
  ["This is an address on a private network", ["red privada"]],
  [
    "I confirm I have permission to test these targets and understand",
    ["permiso", "tráfico de ataque real", "único responsable", "daño", "pérdida de datos", "interrupción", "no se hacen responsables"],
  ],
  ["I confirm I have permission to test these targets and take", ["permiso", "responsabilidad"]],
  ["Confirm that you are authorized to test these targets.", ["autorización"]],
  ["Required. Who gave permission", ["obligatorio", "vuelve a pedir"]],
  ["Only test systems you own", ["solo", "permiso por escrito", "ilegal"]],
  ["I confirm I have permission to test this target and that", ["permiso", "único responsable"]],
  ["Only test targets you are authorized to test", ["solo", "autorizado"]],
  [
    "A pentest sends real attack traffic to every host",
    ["tráfico de ataque real", "permiso por escrito", "ilegal", "cada vez que se inicie o se reanude una ejecución"],
  ],
  [
    "A pentest sends real attack traffic to the target",
    ["tráfico de ataque real", "permiso por escrito", "ilegal", "borra la confirmación", "cada vez que se inicia o se reanuda una ejecución"],
  ],
  ["Set up from the saved scope \"{scopeName}\", ", ["no un consentimiento", "marca la casilla solo si"]],
  ["Set up from the saved scope \"{scopeName}\" for", ["no un consentimiento", "marca la casilla solo si"]],
  ["It is a record of an authorization by", ["no un consentimiento", "vuelves a confirmar"]],
  ["The Assistant prepared this from your chat.", ["solo tú"]],
  ["A pentest only runs against systems", ["solo", "permiso", "ilegal"]],
  ["I am authorized to test this target and every host in scope", ["autorización", "único responsable"]],
  ["A note is guidance for the tester.", ["no es una autorización"]],
];

/** The one sentence that starts this way (the whole key when it is one). */
function keyStarting(start: string): string {
  if (Object.hasOwn(dictionary, start)) return start;
  const found = Object.keys(dictionary).filter((key) => key.startsWith(start));
  expect(found).toHaveLength(1);
  return found[0] as string;
}

describe("the consent's words in Spanish", () => {
  for (const [start, spanish] of LOCKED) {
    test(`is translated with the same warning: ${start}`, () => {
      const key = keyStarting(start);
      const sentence = dictionary[key] as string;
      expect(sentence).not.toBe(key);
      expect(placeholders(sentence)).toEqual(placeholders(key));
      for (const word of spanish) expect(sentence.toLowerCase()).toContain(word.toLowerCase());
      if (key.length > 60) expect(sentence.length).toBeGreaterThan(key.length * 0.5);
    });
  }
});
