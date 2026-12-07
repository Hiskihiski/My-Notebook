import { describe, it, expect } from "vitest";
import { renderMd, previewMd, markdownText } from "./markdown";

describe("renderMd", () => {
  it("renders basic Markdown", () => {
    const html = renderMd("**bold** and *italic*\n\n- one\n- two");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<li>one</li>");
  });

  it("keeps https pictures", () => {
    expect(renderMd("![cat](https://example.com/cat.jpg)")).toContain('<img src="https://example.com/cat.jpg" alt="cat">');
  });

  it("shows script tags as text", () => {
    const html = renderMd("hi <script>alert(1)</script>\n\n<SCRIPT src=x></SCRIPT>");
    const el = document.createElement("div");
    el.innerHTML = html;
    expect(el.querySelector("script")).toBeNull();
    expect(el.textContent).toContain("hi <script>alert(1)</script>");
  });

  it.each(["script", "style", "title", "iframe", "textarea", "template", "select", "noscript", "xmp", "plaintext"])(
    "keeps the text after a mention of <%s>", (tag) => {
      const el = document.createElement("div");
      el.innerHTML = renderMd(`Use the <${tag}> tag here.\n\n# Next\n\nimportant`);
      expect(el.textContent).toContain(`Use the <${tag}> tag here.`);
      expect(el.querySelector("h1")?.textContent).toBe("Next");
    });

  it.each([
    "Dear <Name>, hi", "Array<string>", "a<b and c>d", "if x<y then z>0", "Map<K, List<V>>", "x <!-- unclosed", "<!-- unclosed",
    "<? php", "<![CDATA[ x", "<!DOCTYPE x", "<dialog>hi", "</Name> end", "<placeholder>", "<b", "<video src=\"x\">",
  ])("shows %s as it was typed, and the text after it", (text) => {
    const el = document.createElement("div");
    el.innerHTML = renderMd(`${text}\n\n# Next\n\n- important`);
    expect(el.querySelector("p")?.textContent).toBe(text);
    expect(el.querySelector("h1")?.textContent).toBe("Next");
    expect(el.querySelector("li")?.textContent).toBe("important");
  });

  it("still formats the rest of a line or list that contains such text", () => {
    expect(renderMd("<Name>\n**bold**")).toBe("<p>&lt;Name&gt;<br><strong>bold</strong></p>\n");
    expect(renderMd("- <x>\n- two")).toContain("<li>two</li>");
    expect(renderMd("<div>a <Name> b</div>")).toContain("<div>a &lt;Name&gt; b</div>");
    expect(renderMd("<https://example.com>")).toContain('href="https://example.com"');
  });

  it.each([
    ["Use <code><script></code> tags.", "Use <script> tags."], ["Type <code>git clone <url></code> then <kbd><Enter></kbd>.", "Type git clone <url> then <Enter>."],
    ["See <code> here, dear <Name>", "See  here, dear <Name>"], ["<kbd><title></kbd> x", "<title> x"], ["<code>a < b & c</code>", "a < b & c"],
  ])("shows text in angle brackets inside code tags: %s", (md, shown) => {
    const el = document.createElement("div");
    el.innerHTML = renderMd(`${md}\n\n# Next`);
    expect(el.querySelector("p")?.textContent).toBe(shown);
    expect(el.querySelector("h1")?.textContent).toBe("Next");
    expect(el.querySelector("script,title")).toBeNull();
  });

  it("keeps formatting tags, attributes and comments working", () => {
    const html = renderMd('a <kbd>K</kbd> <sub>2</sub><br> <img src="https://x.y/z.png" width=20> <!-- hidden --> b');
    expect(html).toContain("<kbd>K</kbd> <sub>2</sub><br>");
    expect(html).toContain('width="20"');
    expect(html).not.toContain("hidden");
    expect(renderMd("<details open>\n\n**x**\n\n</details>")).toContain('<details open="">');
  });

  it("stays safe with tags hidden in others", () => {
    for (const md of ["<<script>alert(1)</script>", "<a<img src=x onerror=alert(1)>", "<div><svg onload=alert(1)></div>",
      "<b title='<img src=x onerror=alert(1)>'>x</b>", "<!--><img src=x onerror=alert(1)>-->", "<math><mi><style><img src=x onerror=alert(1)>",
      "<p>\n<iframe srcdoc='<script>alert(1)</script>'>\n</p>"]) {
      const el = document.createElement("div");
      el.innerHTML = renderMd(md);
      expect(el.querySelector("script,iframe,svg,style,math,[onerror],[onload],[srcdoc]"), md).toBeNull();
    }
  });

  it("copes quickly with hostile input", () => {
    const t = performance.now();
    for (const md of ["<", "<a ", "<b x=1", "<!--", "<b a=1 "]) {
      renderMd(md.repeat(20_000 / md.length));
      renderMd("<div>\n" + md.repeat(20_000 / md.length));
    }
    expect(performance.now() - t).toBeLessThan(4_000);
  });

  it("drops style sheets, so note content can't restyle the app", () => {
    for (const md of ["a\n\n<style>.grid{display:none}</style>\n\nb", "<div><style>.grid{display:none}</style></div>"]) {
      expect(renderMd(md)).not.toMatch(/<style/i);
    }
  });

  it("still renders harmless HTML", () => {
    expect(renderMd("<details><summary>More</summary>x</details>")).toContain("<summary>More</summary>");
  });

  it("opens links without https:// as web links, and drops ones that lead nowhere", () => {
    const href = (md: string) => {
      const el = document.createElement("div");
      el.innerHTML = renderMd(md);
      const a = el.querySelector("a")!;
      return a.getAttribute("target") === "_blank" ? a.getAttribute("href") : a.getAttribute("href") && "same tab";
    };
    expect(href("[g](google.com)")).toBe("https://google.com");
    expect(href("[w](www.x.de/a?b#c)")).toBe("https://www.x.de/a?b#c");
    expect(href("[p](//x.de/a)")).toBe("https://x.de/a");
    for (const md of ["[todo]()", "[r](page)", "[r](/page)", "[h](#top)", "[j](javascript:alert(1))"]) expect(href(md)).toBeNull();
  });

  it("removes event handler attributes", () => {
    expect(renderMd('<img src="x" onerror="alert(1)">')).not.toMatch(/onerror/i);
  });

  it("neutralizes javascript: links", () => {
    expect(renderMd("[click](javascript:alert(1))")).not.toMatch(/javascript:/i);
  });

  it("opens web links in a new tab without handing over the app window", () => {
    const html = renderMd('[docs](https://example.com) <a href="http://x.y" target="_top">t</a>');
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">docs</a>');
    expect(html).toContain('<a href="http://x.y" target="_blank" rel="noopener noreferrer">t</a>');
    expect(renderMd("[mail](mailto:a@x.com)")).toBe('<p><a href="mailto:a@x.com">mail</a></p>\n');
  });

  it("prefixes ids and names so a note can't take over the app's elements", () => {
    const html = renderMd('<div id="toast">x</div><a name="view-edit">y</a>');
    expect(html).toContain('id="user-content-toast"');
    expect(html).toContain('name="user-content-view-edit"');
  });

  it("drops forms, keeping their content, so Enter can't navigate the app away", () => {
    const html = renderMd('<form action="/x"><input name="q"></form>');
    expect(html).not.toContain("<form");
    expect(html).toContain("<input");
  });

  it("drops inline styles, so note content can't cover the app", () => {
    const html = renderMd('<div style="position:fixed;inset:0;z-index:9999">x</div>');
    expect(html).not.toContain("style");
    expect(html).toContain(">x</div>");
  });

  it("keeps task-list checkboxes", () => {
    expect(renderMd("- [x] done")).toContain('<input checked="" disabled="" type="checkbox">');
  });
});

describe("previewMd", () => {
  it("escapes HTML", () => {
    expect(previewMd('<img src=x onerror="alert(1)">')).toBe('&lt;img src=x onerror="alert(1)"&gt;');
  });

  it("shows bold and italic", () => {
    expect(previewMd("**b** and *i*")).toBe("<b>b</b> and <i>i</i>");
  });

  it("replaces pictures with their description", () => {
    expect(previewMd("![my cat](https://example.com/cat.jpg)")).toBe("&#x1F5BC;&#xFE0F; my cat");
  });

  it("escapes picture descriptions", () => {
    expect(previewMd("![<b>x</b>](https://example.com/a.png)")).toBe("&#x1F5BC;&#xFE0F; &lt;b&gt;x&lt;/b&gt;");
  });

  it("strips headings, bullets and inline code markers", () => {
    expect(previewMd("# Title\n- item\n`code`")).toBe("Title\nitem\ncode");
  });

  it("leaves out code fences and keeps code as it is", () => {
    expect(previewMd("```js\nconst x = 1;\n```\nafter")).toBe("const x = 1;\nafter");
    expect(previewMd("```npm test```\nafter")).toBe("npm test\nafter");
    expect(previewMd("~~~\nx\n~~~")).toBe("x\n");
    expect(previewMd("use `**kwargs` and `*args`")).toBe("use **kwargs and *args");
    expect(previewMd("`<b>`")).toBe("&lt;b&gt;");
    expect(previewMd("a\u00000\u0000b")).toBe("a0b");
  });

  it("only reads the start of a long note", () => {
    expect(previewMd("word ".repeat(4_000)).length).toBeLessThanOrEqual(2_000);
  });

  it("strips nested bullets", () => {
    expect(previewMd("- one\n  - two")).toBe("one\ntwo");
  });

  it("shows a link's text instead of its Markdown", () => {
    expect(previewMd("See [the docs](https://example.com/a_(b)) and [**this**](https://x.y \"T\").")).toBe(
      "See the docs and <b>this</b>.",
    );
    expect(previewMd("[click](javascript:alert(1))")).toBe("click");
  });

  it("handles parentheses in picture addresses", () => {
    expect(previewMd("![map](https://example.com/Foo_(bar).png) done")).toBe("&#x1F5BC;&#xFE0F; map done");
  });

  it("escapes link text", () => {
    expect(previewMd("[<img src=x onerror=alert(1)>](https://x.y)")).toBe("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("leaves brackets that aren't links alone", () => {
    expect(previewMd("- [ ] todo\n[] empty\n[not a link]")).toBe("[ ] todo\n[] empty\n[not a link]");
  });

  it("keeps * bullets apart from emphasis on the same line", () => {
    expect(previewMd("* one *two*\n* **three** four")).toBe("one <i>two</i>\n<b>three</b> four");
  });

  it("doesn't treat spaced asterisks as emphasis, like the full view", () => {
    expect(previewMd("2 * 3 = 6 and 4 * 5 = 20")).toBe("2 * 3 = 6 and 4 * 5 = 20");
    expect(previewMd("a ** b ** c")).toBe("a ** b ** c");
    expect(previewMd("***both***")).toBe("<i><b>both</b></i>");
    expect(renderMd("2 * 3 = 6 and 4 * 5 = 20")).not.toContain("<em>");
  });

  it("strips blockquote markers but keeps comparisons", () => {
    expect(previewMd("> quoted\n>tight\n2 > 1")).toBe("quoted\ntight\n2 &gt; 1");
  });
});

describe("markdownText", () => {
  it("returns the text a note renders to", () => {
    expect(markdownText("Some *idea* with **bold**")).toBe("Some idea with bold");
    expect(markdownText("~~old~~ and `code` and __under__")).toBe("old and code and under");
    expect(markdownText("# Title\n> quote\n- item\n2. second")).toBe("Title\nquote\nitem\nsecond");
    expect(markdownText("see [the docs](https://x.example/a_b) ![logo](l.png)")).toBe("see the docs logo");
  });
});
