import { describe, expect, test } from "bun:test";
import { placeholders } from "../web/src/i18n/translate";
import zh from "../web/src/i18n/locales/zh.json";

/**
 * The consent screens in simplified Chinese: the same warnings as the English ones that tests/i18n-consent.test.ts locks in French (which
 * also checks that each sentence still goes through t() where it is shown). Each entry gives the start of a sentence and the Chinese words
 * that carry its warning, the responsibility or the "ask again every time".
 */

const dictionary = zh as Record<string, string>;

const LOCKED: [start: string, chinese: string[]][] = [
  ["Are you authorized to test this?", ["是否有权"]],
  ["This sends real attack traffic.", ["真实的攻击流量", "未经所有者许可", "违法"]],
  ["I own these systems or have written permission to test them. ", ["书面许可", "独自承担全部责任"]],
  ["I own these systems or have written permission to test them, and", ["书面许可", "独自承担全部责任"]],
  ["Authorized by", ["授权人"]],
  ["Excluded: never tested", ["绝不测试"]],
  ["Model providers that receive the target's data", ["接收", "数据"]],
  ["Name who authorized this test.", ["授权人"]],
  ["These providers receive what the tester sends", ["会接收", "仅在", "绝不会在拒绝之后"]],
  ["This provider receives what the tester sends", ["会接收", "命令输出"]],
  ["Web search is on: the tester writes search words", ["来自您目标的数据", "搜索"]],
  ["Pressing the button asks this computer's DNS resolver", ["DNS 解析器", "不发送其他任何内容", "并非保证"]],
  ["This address is never opened by a test", ["绝不"]],
  ["This is an address on a private network", ["私有网络"]],
  [
    "I confirm I have permission to test these targets and understand",
    ["已获许可", "真实的攻击流量", "独自承担全部责任", "损害", "数据丢失", "停机", "概不负责"],
  ],
  ["I confirm I have permission to test these targets and take", ["已获许可", "全部责任"]],
  ["Confirm that you are authorized to test these targets.", ["有权测试"]],
  ["Required. Who gave permission", ["必填", "再次要求"]],
  ["Only test systems you own", ["仅", "书面许可", "违法"]],
  ["I confirm I have permission to test this target and that", ["已获许可", "独自承担全部责任"]],
  ["Only test targets you are authorized to test", ["仅", "已获授权"]],
  ["A pentest sends real attack traffic to every host", ["真实的攻击流量", "书面许可", "违法", "每次启动或恢复运行时"]],
  ["A pentest sends real attack traffic to the target", ["真实的攻击流量", "书面许可", "违法", "清除", "每次启动或恢复运行时"]],
  ["Set up from the saved scope \"{scopeName}\", ", ["不是同意", "才勾选"]],
  ["Set up from the saved scope \"{scopeName}\" for", ["不是同意", "才勾选"]],
  ["It is a record of an authorization by", ["并非同意", "再次确认"]],
  ["The Assistant prepared this from your chat.", ["只有你"]],
  ["A pentest only runs against systems", ["只能", "有权", "违法"]],
  ["I am authorized to test this target and every host in scope", ["已获授权", "独自承担全部责任"]],
  ["A note is guidance for the tester.", ["不是授权"]],
];

/** The one sentence that starts this way (the whole key when it is one). */
function keyStarting(start: string): string {
  if (Object.hasOwn(dictionary, start)) return start;
  const found = Object.keys(dictionary).filter((key) => key.startsWith(start));
  expect(found).toHaveLength(1);
  return found[0] as string;
}

describe("the consent's words in Chinese", () => {
  for (const [start, chinese] of LOCKED) {
    test(`is translated with the same warning: ${start}`, () => {
      const key = keyStarting(start);
      const sentence = dictionary[key] as string;
      expect(sentence).not.toBe(key);
      expect(placeholders(sentence)).toEqual(placeholders(key));
      for (const word of chinese) expect(sentence).toContain(word);
      // Chinese takes far fewer characters than English: this only catches a sentence cut down to a stub.
      if (key.length > 60) expect(sentence.length).toBeGreaterThan(key.length * 0.25);
    });
  }
});
