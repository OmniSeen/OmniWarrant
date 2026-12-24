import { Fragment, type ReactNode } from "react";
import { t } from "./index";

/**
 * A sentence with elements inside it, in the page's language: `tRich("Open {link} to see it", { link: <a href="#/x">the page</a> })`.
 * The sentence is the key, like `t`'s, and each `{name}` that has an element in `nodes` is replaced by it. The parts that are not
 * elements stay text, so the sentence can be reordered in another language without the elements being cut out of it.
 */
export function tRich(key: string, nodes: Readonly<Record<string, ReactNode>>): ReactNode {
  return splitRich(t(key), nodes).map((part, index) => <Fragment key={index}>{part}</Fragment>);
}

/** The sentence cut at its placeholders: text between, and the node named by each placeholder that has one. A placeholder with no node stays as written. */
export function splitRich(sentence: string, nodes: Readonly<Record<string, ReactNode>>): ReactNode[] {
  return sentence
    .split(/(\{\w+\})/)
    .filter((part) => part !== "")
    .map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      return name !== undefined && Object.hasOwn(nodes, name) ? nodes[name] : part;
    });
}
