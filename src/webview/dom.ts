// The only way webview scripts build the page. Strings become text nodes, so log text (titles, actions, paths)
// can never become markup. Attributes are set one by one with setAttribute, and never one that runs code, styles
// the element inline (the CSP forbids it), loads a document or names a URL.

const BANNED = new Set(['style', 'srcdoc', 'href', 'src', 'xlink:href', 'action', 'formaction']);

/** Throws for an attribute name el and svg must never set: on*, style, srcdoc and URL attributes. */
export function assertSafeAttribute(name: string): void {
  const n = name.toLowerCase();
  if (n.startsWith('on') || BANNED.has(n)) throw new Error(`attribute ${name} is not allowed`);
}

export function el(tag: string, attrs: Record<string, string>, ...children: (Node | string)[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    assertSafeAttribute(k);
    e.setAttribute(k, v);
  }
  for (const c of children) e.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return e;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An SVG element: icons are drawn from fixed shapes in the code, never from log text. */
export function svg(tag: string, attrs: Record<string, string>, ...children: SVGElement[]): SVGElement {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    assertSafeAttribute(k);
    e.setAttribute(k, v);
  }
  for (const c of children) e.append(c);
  return e;
}
