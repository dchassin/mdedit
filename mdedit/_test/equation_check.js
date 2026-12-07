// Renders every entry of the equation editor's palettes with MathJax in node,
// run by test_equation.py.
// Usage: node equation_check.js PATH/TO/equation.js
// Needs the mathjax package (version 3) through NODE_PATH.
// Prints one JSON object: {"version": "...", "results": [{group, snippet, tex, error}]}
"use strict";
const Eq = require(process.argv[2]);
require("mathjax").init({
  loader: { load: ["input/tex-full", "output/svg"] },
  tex: { tags: "ams", packages: { "[-]": ["require", "autoload", "html", "noerrors", "noundefined"] } },
}).then((MathJax) => {
  const adaptor = MathJax.startup.adaptor;
  const results = [];
  const check = (group, snippet, tex) => {
    MathJax.texReset();
    let error = null;
    try {
      const html = adaptor.outerHTML(MathJax.tex2svg(tex, { display: true }));
      const m = /data-mjx-error="([^"]*)"/.exec(html);
      if (m) error = m[1];
    } catch (e) { error = "THROW " + e.message; }
    results.push({ group, snippet, tex, error });
  };
  for (const group of Eq.PALETTE) {
    for (const item of group.items) {
      // what the button inserts, with places to type filled in
      check(group.name, item.s, Eq.expandSnippet(item.s, "x").text.replace(/#\d/g, "y"));
      // what the button shows
      if (!item.t) check(group.name, item.s, Eq.previewTex(item));
    }
  }
  process.stdout.write(JSON.stringify({ version: MathJax.version, results }));
}).catch((e) => { process.stderr.write(String(e && e.stack || e)); process.exit(1); });
