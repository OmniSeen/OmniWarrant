import { act, type ReactNode } from "react";

/**
 * A page just big enough for the dashboard's own components to be drawn into and for the page's theme attribute to be watched,
 * for the tests that need a component to be drawn again after the page changed (there is no browser, and no DOM library, in the
 * tests). It stands in for the globals a component reads (`document`, `window`, `MutationObserver`) and gives react-dom a
 * container to draw into; `restore()` puts the real ones back, and a test calls it when it is done.
 *
 * It is not a DOM: it has what react-dom needs to draw plain elements, their attributes and styles, and text, and nothing more.
 * A component that needs more (layout, events, react-flow) is read from its source or its markup instead.
 */

class FakeNode {
  parentNode: FakeElement | null = null;
  constructor(readonly nodeType: number, readonly nodeName: string, readonly ownerDocument: FakeDocument | null) {}
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
}

class FakeText extends FakeNode {
  constructor(document: FakeDocument, public nodeValue: string) { super(3, "#text", document); }
  get textContent(): string { return this.nodeValue; }
  set textContent(value: string) { this.nodeValue = value; }
}

export class FakeElement extends FakeNode {
  readonly childNodes: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  /** What react-dom sets on an element's style, by property. */
  readonly style: Record<string, string> = {};
  readonly namespaceURI = "http://www.w3.org/1999/xhtml";
  constructor(document: FakeDocument | null, readonly tagName: string) { super(1, tagName, document); }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null; }
  get textContent(): string { return this.childNodes.map(child => (child as FakeText).textContent).join(""); }
  set textContent(value: string) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes.length = 0;
    if (value && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(value));
  }
  appendChild<T extends FakeNode>(child: T): T { return this.insertBefore(child, null); }
  insertBefore<T extends FakeNode>(child: T, before: FakeNode | null): T {
    child.parentNode?.removeChild(child);
    const at = before ? this.childNodes.indexOf(before) : -1;
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild<T extends FakeNode>(child: T): T {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string): boolean { return this.attributes.has(name); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  addEventListener() {}
  removeEventListener() {}
  /** The elements below this one, in document order, that satisfy `test`. */
  find(test: (element: FakeElement) => boolean): FakeElement[] {
    return this.childNodes.flatMap(child => (child instanceof FakeElement ? [...(test(child) ? [child] : []), ...child.find(test)] : []));
  }
}

class FakeDocument extends FakeElement {
  readonly defaultView: { document: FakeDocument; event: undefined; HTMLIFrameElement: new () => object };
  readonly documentElement: FakeElement & { dataset: { theme?: string } };
  readonly body: FakeElement;
  activeElement: FakeElement | null = null;
  constructor() {
    super(null, "#document");
    Object.defineProperty(this, "nodeType", { value: 9 });
    this.defaultView = { document: this, event: undefined, HTMLIFrameElement: class {} };
    this.documentElement = Object.assign(new FakeElement(this, "HTML"), { dataset: {} as { theme?: string } });
    this.body = new FakeElement(this, "BODY");
  }
  createElement(tag: string): FakeElement { return new FakeElement(this, tag.toUpperCase()); }
  createTextNode(text: string): FakeText { return new FakeText(this, text); }
}

/** What a MutationObserver was asked to watch, and what became of it. */
export interface Watching { target: unknown; options: unknown; notify: () => void; disconnected: boolean }

const GLOBALS = ["document", "window", "MutationObserver", "IS_REACT_ACT_ENVIRONMENT"] as const;

/** A page with a theme attribute (`data-theme` on its root element) and an observer that records what it was asked to watch. */
export function fakePage(theme: string | undefined) {
  const real = Object.fromEntries(GLOBALS.map(name => [name, { had: name in globalThis, value: Reflect.get(globalThis, name) }]));
  const document = new FakeDocument();
  document.documentElement.dataset.theme = theme;
  const watching: Watching[] = [];
  class FakeObserver {
    entry: Watching = { target: undefined, options: undefined, notify: () => {}, disconnected: false };
    constructor(notify: () => void) { this.entry.notify = notify; watching.push(this.entry); }
    observe(target: unknown, options: unknown) { this.entry.target = target; this.entry.options = options; }
    disconnect() { this.entry.disconnected = true; }
  }
  Reflect.set(globalThis, "document", document);
  Reflect.set(globalThis, "window", document.defaultView);
  Reflect.set(globalThis, "MutationObserver", FakeObserver);
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  const unmounts: (() => void)[] = [];
  const unmountAll = () => { for (const unmount of unmounts.splice(0)) unmount(); };
  return {
    root: document.documentElement,
    watching,
    /** The page's theme changes: the attribute is set, and what watches it is told, as a browser does. */
    setTheme(next: string | undefined) {
      document.documentElement.dataset.theme = next;
      act(() => { for (const entry of watching) if (!entry.disconnected) entry.notify(); });
    },
    /** Draws a component into the page, as the dashboard does, and returns the element it was drawn into. */
    async mount(node: ReactNode): Promise<FakeElement> {
      // react-dom reads `window` when it is loaded and while it draws, so it is only loaded once there is one.
      const { createRoot } = await import("react-dom/client");
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);
      act(() => root.render(node));
      unmounts.push(() => act(() => root.unmount()));
      return container;
    },
    /** Takes everything drawn off the page, as when the dashboard leaves the screen: what watched the page stops. */
    unmount: unmountAll,
    /** Takes what is drawn off the page and puts the real globals back. */
    restore() {
      unmountAll();
      for (const name of GLOBALS) {
        const before = real[name]!;
        if (before.had) Reflect.set(globalThis, name, before.value);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}
