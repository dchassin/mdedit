// Checks of mdedit/static/markdown.js, run by test_markdown.py with node.
// Usage: node markdown_check.js PATH/TO/markdown.js
// Prints one JSON object: {"parse": [...], "roundtrip": [...] or null, "dom": [...] or null}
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
  // TeX math
  ["$x^2$", '<p><span class="math" data-tex="x^2">x^2</span></p>'],
  ["$$\\int_0^1 f$$", '<div class="math-display" data-tex="\\int_0^1 f">\\int_0^1 f</div>'],
  ["$$\na &= b\n$$", '<div class="math-display" data-tex="a &amp;= b">a &amp;= b</div>'],
  ["```math\nE=mc^2\n```", '<div class="math-display" data-fence="math" data-tex="E=mc^2">E=mc^2</div>'],
  ["in $$a$$ text", '<p>in <span class="math" data-display="true" data-tex="a">a</span> text</p>'],
  ["$1.00 and $2.00", "<p>$1.00 and $2.00</p>"],
  ["$ x$ and $x $", "<p>$ x$ and $x $</p>"],
  ["\\$x\\$", "<p>$x$</p>"],
  ["$x$2", "<p>$x$2</p>"],
  ["*a $x*y$ b*", '<p><em>a <span class="math" data-tex="x*y">x*y</span> b</em></p>'],
  ["$a<b$", '<p><span class="math" data-tex="a&lt;b">a&lt;b</span></p>'],
  // paragraph alignment
  ['<div align="center">\n\nHi\n\n</div>', '<div data-align="center" style="text-align:center"><p>Hi</p></div>'],
  ["<div align=right>\n\n# T\n\n</div>", '<div data-align="right" style="text-align:right"><h1>T</h1></div>'],
  ['<p align="justify">Some *text*</p>', '<div data-align="justify" style="text-align:justify"><p>Some <em>text</em></p></div>'],
  ['<h2 align="center">Head</h2>', '<div data-align="center" style="text-align:center"><h2>Head</h2></div>'],
  ['<div align="center">\n\nno end', '<p>&lt;div align=&quot;center&quot;&gt;</p>\n<p>no end</p>'],
  ['<div align="middle">\n\nx\n\n</div>', '<p>&lt;div align=&quot;middle&quot;&gt;</p>\n<p>x</p>\n<p>&lt;/div&gt;</p>'],
  // text color
  ['a <span style="color: #c00">red **b**</span> c', '<p>a <span style="color:#cc0000">red <strong>b</strong></span> c</p>'],
  ['<font color="Blue">x</font>', '<p><span style="color:blue">x</span></p>'],
  ['<span style="color:rgb(0, 128, 0);">g</span>', '<p><span style="color:#008000">g</span></p>'],
  ['<span style="color: url(x)">no</span>', '<p>&lt;span style=&quot;color: url(x)&quot;&gt;no&lt;/span&gt;</p>'],
  ['<span style="color: red; font-size: 40px">no</span>', '<p>&lt;span style=&quot;color: red; font-size: 40px&quot;&gt;no&lt;/span&gt;</p>'],
  ['stray </span> stays', '<p>stray &lt;/span&gt; stays</p>'],
  // text and paragraph backgrounds
  ['<span style="background-color: #ff0">hl</span>', '<p><span style="background-color:#ffff00">hl</span></p>'],
  ['<span style="color: red; background-color: rgb(255, 243, 163)">both</span>', '<p><span style="color:red;background-color:#fff3a3">both</span></p>'],
  ['<div style="background-color: #e8f0fe">\n\nP\n\n</div>', '<div data-bg="#e8f0fe" style="background-color:#e8f0fe"><p>P</p></div>'],
  ['<div align="center" style="background-color: #fce8e6">\n\n# T\n\n</div>', '<div data-align="center" data-bg="#fce8e6" style="text-align:center;background-color:#fce8e6"><h1>T</h1></div>'],
  ['<div style="background-color: #e8f0fe; color: red">\n\nP\n\n</div>', '<p>&lt;div style=&quot;background-color: #e8f0fe; color: red&quot;&gt;</p>\n<p>P</p>\n<p>&lt;/div&gt;</p>'],
  ['<div style="background-image: url(x)">\n\nP\n\n</div>', '<p>&lt;div style=&quot;background-image: url(x)&quot;&gt;</p>\n<p>P</p>\n<p>&lt;/div&gt;</p>'],
];
const parse = parseCases.map(([md, want]) => ({ md, want, got: MD.parse(md) }));

let roundtrip = null, domResults = null, alignResults = null;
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
    "Euler: $e^{i\\pi}+1=0$, money $1.00 and $2.00, escaped \\$5 and \\$x\\$.\n",
    "$$\n\\begin{align}\na &= b \\label{e1}\\\\\nc &= d\n\\end{align}\n$$\n\nSee $\\eqref{e1}$.\n",
    "```math\nE = mc^2\n```\n\nInline display $$\\sum_{i=1}^n i$$ here.\n",
    "| a | b |\n| - | - |\n| $\\|x\\|$ | $x^2$ |\n\n- item with $\\alpha$\n- $$\\beta$$\n",
    "$$x$$ at start, and text with $ sign and $$ signs\n",
    "<div align=\"center\">\n\n# Title\n\nCentered **text**.\n\n</div>\n\nNormal.\n\n<div align=\"justify\">\n\n> quote\n\n- a\n- b\n\n</div>\n",
    "<h1 align=\"center\">Readme</h1>\n\n<p align=\"right\">right</p>\n",
    "Some <span style=\"color: #d93025\">red **bold** text</span>, <span style=\"color: blue\">blue</span>, and \\<span> text.\n",
    "A <span style=\"background-color: #f9ab00\">highlight <span style=\"color: #1a73e8\">blue</span></span> here.\n\n<div style=\"background-color: #e8f0fe\">\n\nShaded.\n\n> quote\n\n</div>\n\n<div align=\"right\" style=\"background-color: #fce8e6\">\n\nBoth.\n\n</div>\n",
  ];
  roundtrip = docs.map((md) => {
    r.innerHTML = MD.parse(md); const once = MD.serialize(r);
    r.innerHTML = MD.parse(once); const twice = MD.serialize(r);
    return { md, once, twice, sameHtml: MD.parse(md) === MD.parse(once) };
  });
  // editor DOM -> markdown: equations keep their TeX and text "$" never turns into math
  const domCases = [
    ['<p>prices $1.00 and $2.00.<span class="math" data-tex="\\frac{a}{b}">rendered</span> and <code>$x$</code> and $5</p>', ["\\frac{a}{b}"]],
    ['<p>x <span class="math" data-tex="a^2" data-rendered="1"><svg><text>junk</text></svg></span>\u200b y</p>', ["a^2"]],
    ['<div class="math-display" data-tex="\\int_0^1 f"><svg></svg></div><p>cost $ 3 and $$</p>', ["\\int_0^1 f"]],
    ['<ul><li>item <span class="math" data-display="true" data-tex="\\sum_i i">s</span></li></ul>', ["\\sum_i i"]],
  ];
  // editor DOM -> markdown: aligned blocks are grouped into <div align>
  const alignCases = [
    ['<p style="text-align: center;">a</p><h2 style="text-align:center">b</h2><p>c</p><p style="text-align:left">d</p><ul style="text-align: justify"><li>x</li></ul>',
      '<div align="center">\n\na\n\n## b\n\n</div>\n\nc\n\nd\n\n<div align="justify">\n\n- x\n\n</div>\n'],
    ['<ul><li style="text-align:center">in a list item: not kept</li></ul>', "- in a list item: not kept\n"],
    ['<p><font color="#d93025">red <b>b</b></font> <span style="color: rgb(26, 115, 232);">blue</span> <span style="color: rgba(0,0,0,0)">clear</span></p>',
      '<span style="color: #d93025">red **b**</span> <span style="color: #1a73e8">blue</span> clear\n'],
    ['<p style="background-color: rgb(232, 240, 254);">x</p><p style="background-color: rgb(232, 240, 254); text-align: center;">y</p><p>z <span style="background-color: rgb(255, 243, 163);">hl</span></p>',
      '<div style="background-color: #e8f0fe">\n\nx\n\n</div>\n\n<div align="center" style="background-color: #e8f0fe">\n\ny\n\n</div>\n\nz <span style="background-color: #fff3a3">hl</span>\n'],
    ['<div data-bg="#e8f0fe"><p>a</p><p style="background-color:#fce8e6">b</p></div>',
      '<div style="background-color: #e8f0fe">\n\na\n\n</div>\n\n<div style="background-color: #fce8e6">\n\nb\n\n</div>\n'],
    ['<div data-align="right"><p>r1</p><p style="text-align:center">c</p></div>',
      '<div align="right">\n\nr1\n\n</div>\n\n<div align="center">\n\nc\n\n</div>\n'],
  ];
  alignResults = alignCases.map(([html, want]) => {
    r.innerHTML = html; const md = MD.serialize(r);
    r.innerHTML = MD.parse(md);
    return { html, want, md, stable: MD.serialize(r) === md };
  });
  domResults = domCases.map(([html, want]) => {
    r.innerHTML = html; const md = MD.serialize(r);
    r.innerHTML = MD.parse(md);
    const got = Array.from(r.querySelectorAll("[data-tex]")).map((e) => e.getAttribute("data-tex"));
    return { html, md, want, got, stable: MD.serialize(r) === md };
  });
}
process.stdout.write(JSON.stringify({ parse, roundtrip, dom: domResults, align: alignResults }));
