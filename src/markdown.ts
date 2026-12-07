import { marked } from "marked";
import DOMPurify from "dompurify";

// The HTML a note can use: formatting tags and comments. Anything else in angle
// brackets is text ("Dear <Name>"), which as a tag would vanish or, like
// <script>, swallow everything after it. A word without "=" only counts as an
// attribute if HTML has it, so in "a<b and c>d" there is no <b> either.
const TAGS = "a|abbr|b|bdi|bdo|blockquote|br|caption|center|cite|code|col|colgroup|dd|del|details|dfn|div|dl|dt|em"
  + "|figcaption|figure|font|h[1-6]|hr|i|img|input|ins|kbd|label|li|mark|ol|p|pre|q|rp|rt|ruby|s|samp|small|span|strike"
  + "|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|tt|u|ul|var|wbr";
const ATTR = String.raw`[a-z][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+)|checked|disabled|open|reversed`;
const HTML = String.raw`(?:/?(?:${TAGS})(?:\s+(?:${ATTR}))*\s*/?>|!--[\s\S]*?-->)`; // after the "<"
const HTML_START = new RegExp(`^ {0,3}<${HTML}`, "i");
const TEXT_LT    = new RegExp(`<(?!${HTML})`, "gi");

// false: marked's own rule; undefined: not HTML.
const ifHtml = (src: string): false | undefined => HTML_START.test(src) ? false : undefined;

// breaks:true keeps the old behavior where a single newline becomes a <br>.
marked.use({
  breaks: true, gfm: true,
  tokenizer: {
    html: ifHtml, tag: ifHtml,
    // After a <code>, <kbd> or <pre> tag, marked no longer escapes text.
    inlineText() { this.lexer.state.inRawBlock = false; return false; },
  },
  renderer:  { html: ({ text }) => text.replace(TEXT_LT, "&lt;") },
});

// "example.com/x" without a scheme; the app has no other pages to link to.
const BARE_DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]|$)/i;

// Where a link in a note leads, or null for nowhere (a relative link would
// navigate the app itself away).
function linkTarget(href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  if (href.startsWith("//")) return `https:${href}`;
  return BARE_DOMAIN.test(href) ? `https://${href}` : null;
}

// Web links in a note open in a new tab rather than navigating the app away.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName !== "A" && node.tagName !== "AREA") return;
  const href = linkTarget(node.getAttribute("href")?.trim() ?? "");
  if (href === null) { node.removeAttribute("href"); return; }
  node.setAttribute("href", href);
  if (/^https?:/i.test(href)) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

// Full markdown rendering for the view modal. marked's output is sanitized so
// note content can never inject scripts or event handlers. The rendered note
// stays in the page after the view closes, so its ids are prefixed (an
// id="toast" would otherwise capture every later toast), forms are dropped
// (Enter in one would reload the app) and so are styles (they could hide or
// cover the app's own controls).
export function renderMd(raw: string): string {
  const html = marked.parse(raw, { async: false });
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true }, SANITIZE_NAMED_PROPS: true, FORBID_TAGS: ["form", "style"], FORBID_ATTR: ["style"],
  });
}

// A link/image destination: "(url)", allowing one level of parentheses inside
// it as in "(https://en.wikipedia.org/wiki/Foo_(bar))".
const DEST = String.raw`\((?:[^()]|\([^()]*\))*\)`;
const IMAGE = new RegExp(String.raw`!\[([^\]]*)\]` + DEST, "g");
const LINK  = new RegExp(String.raw`\[([^\]]+)\]` + DEST, "g");

const PREVIEW_MAX = 2_000; // cards show two lines

// Plain-ish single-line preview for cards: strips markdown syntax, keeps
// bold/italic so the preview hints at formatting.
export function previewMd(raw: string): string {
  const code: string[] = [];
  return raw.slice(0, PREVIEW_MAX)
    .replace(/\0/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    // Line markers first, so a "* " bullet can't pair up with an emphasis star.
    .replace(/^[ \t]*(?:```[^`\n]*|~~~.*)(?:\n|$)/gm, "")
    // Inline code is literal: set it aside from the steps below.
    .replace(/(`+)([^`\n]+)\1/g, (_m, _ticks, c: string) => `\0${code.push(c) - 1}\0`)
    .replace(/^#{1,6} /gm, "")
    .replace(/^&gt; ?/gm, "")
    .replace(/^[ \t]*[-*] /gm, "")
    .replace(IMAGE, "&#x1F5BC;&#xFE0F; $1")
    .replace(LINK, "$1")
    // As in CommonMark, emphasis can't start or end next to a space ("2 * 3").
    .replace(/\*\*([^\s*](?:.*?[^\s*])?)\*\*/g, "<b>$1</b>")
    .replace(/\*([^\s*](?:.*?[^\s*])?)\*/g, "<i>$1</i>")
    .replace(/\0(\d+)\0/g, (_m, i: string) => code[Number(i)] ?? "");
}

// The text a note shows once rendered, for search: markdown syntax removed,
// link and image targets dropped (their text kept).
export function markdownText(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm, "")
    .replace(/\*\*|__|~~|[*_`]/g, "");
}
