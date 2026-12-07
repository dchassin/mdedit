// Checks of mdedit/static/markdown.js, run by test_markdown.py with node.
// Usage: node markdown_check.js PATH/TO/markdown.js
// Prints one JSON object: {"parse": [...], "roundtrip": [...] or null}
// Round-trip checks need the jsdom package (found through NODE_PATH); without
// it "roundtrip" is null.
"use strict";
const MD = require(process.argv[2]);

const parseCases = [
  ["# Title", "<h1>Title</h1>"],
  ["Title\n=====", "<h1>Title</h1>"],
  ["**b** *i* ~~s~~ `c`", "<p><strong>b</strong> <em>i</em> <del>s</del> <code>c</code></p>"],
  ["snake_case_name", "<p>snake_case_name</p>"],
  ["[l](https://e.com \"T\")", '<p><a href="https://e.com" title="T">l</a></p>'],
  ["<script>x</script>", "<p>&lt;script&gt;x&lt;/script&gt;</p>"],
  ["[x](javascript:alert(1))", '<p><a href="#">x</a></p>'],
  ["- [ ] a\n- [x] b", '<ul><li class="task" data-checked="false">a</li>\n<li class="task checked" data-checked="true">b</li></ul>'],
  ["3. c\n4. d", '<ol start="3"><li>c</li>\n<li>d</li></ol>'],
  ["```py\nx = 1\n```", '<pre data-lang="py"><code class="language-py">x = 1</code></pre>'],
  ["| a | b |\n| :- | -: |\n| 1 | 2 |", '<table><thead><tr><th style="text-align:left">a</th><th style="text-align:right">b</th></tr></thead><tbody><tr><td style="text-align:left">1</td><td style="text-align:right">2</td></tr></tbody></table>'],
  ["> q", "<blockquote><p>q</p></blockquote>"],
  ["a  \nb", "<p>a<br>b</p>"],
  ["[r]\n\n[r]: /u", '<p><a href="/u">r</a></p>'],
  ["H<sub>2</sub>O", "<p>H<sub>2</sub>O</p>"],
  ["---", "<hr>"],
];
const parse = parseCases.map(([md, want]) => ({ md, want, got: MD.parse(md) }));

let roundtrip = null;
let JSDOM = null;
try { ({ JSDOM } = require("jsdom")); } catch (e) { /* not installed */ }
if (JSDOM) {
  const dom = new JSDOM("<!DOCTYPE html><div id=r></div>");
  global.window = dom.window; global.document = dom.window.document;
  const r = document.getElementById("r");
  const docs = [
    "# Project *Title*\n\nIntro with **bold**, *italic*, ~~strike~~, `code`, and a [link](https://example.com \"Example\").\nSecond line\\\nwith a hard break. Escaped \\*stars\\* and snake_case_name.\n",
    "- item one\n- item two\n  - nested a\n  - nested b\n- [ ] task open\n- [x] task done\n",
    "1. first\n2. second\n\n> A quote with **bold**\n>\n> - list in quote\n",
    "```python\ndef f(x):\n    return x * 2  # `tick`\n```\n\n    indented code\n",
    "| Name | Qty | Price |\n| :--- | :-: | ----: |\n| Apple | 3 | $1.00 |\n| Pipe \\| char | `a|b` | 2 |\n",
    "![Alt text](img/pic.png \"Pic\")\n\nRef [docs][d] and <https://auto.link>. H<sub>2</sub>O <u>u</u>.\n\n[d]: https://docs.example.com\n",
    "* loose item\n\n* another\n\n  second paragraph\n",
    "***both*** **bold *nested*** *it **b** it* a_b_c _em_ __strong__ 5*3*2\n",
    "Text \\_ \\* \\` \\[ \\] \\\\ escapes\n\n- 1. not a list?\n- # not heading\n",
    "<script>alert(1)</script> & < > \"q\" mail <a@b.co>\n",
  ];
  roundtrip = docs.map((md) => {
    r.innerHTML = MD.parse(md); const once = MD.serialize(r);
    r.innerHTML = MD.parse(once); const twice = MD.serialize(r);
    return { md, once, twice, sameHtml: MD.parse(md) === MD.parse(once) };
  });
}
process.stdout.write(JSON.stringify({ parse, roundtrip }));
