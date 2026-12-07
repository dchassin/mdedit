/*
 * mdedit equation support: rendering TeX with MathJax and the equation editor popup.
 *
 *   MDEquation.PALETTE                 symbol and template palettes (also used by the tests)
 *   MDEquation.whenReady(fn)           run fn once MathJax has started
 *   MDEquation.renderAll(root)         render every math element under root (numbering restarts)
 *   MDEquation.renderPending(root)     same, but only if some element is not rendered yet
 *   MDEquation.renderForExport(html)   {html, css}: HTML with equations as inline SVG
 *   MDEquation.open(options, hooks)    show the editor; resolves {action, tex, display} or null
 *
 * Math elements are created by markdown.js: <span class="math" data-tex> (inline, or
 * data-display="true" for $$...$$ inside text) and <div class="math-display" data-tex>.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MDEquation = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ---------------------------------------------------------------- palettes */
  // Each entry is {s: snippet, p: preview TeX (default: the snippet), t: text label instead of a preview}.
  // In snippets, #1, #2 ... are places to type: the caret goes to #1 (and selected text replaces it).
  const E = (s, p, t) => ({ s, p, t });
  const list = (str) => str.trim().split(/\s+/).map((c) => E(c));

  const PALETTE = [
    { name: "Templates", items: [
      E("\\frac{#1}{#2}"), E("\\dfrac{#1}{#2}"), E("\\sqrt{#1}"), E("\\sqrt[#1]{#2}"), E("{#1}^{#2}"), E("{#1}_{#2}"),
      E("{#1}_{#2}^{#3}"), E("\\sum_{#1}^{#2}"), E("\\prod_{#1}^{#2}"), E("\\int_{#1}^{#2}"), E("\\iint_{#1}"),
      E("\\oint_{#1}"), E("\\lim_{#1 \\to #2}"), E("\\binom{#1}{#2}"), E("\\left( #1 \\right)"), E("\\left[ #1 \\right]"),
      E("\\left\\{ #1 \\right\\}"), E("\\left| #1 \\right|"), E("\\left\\lVert #1 \\right\\rVert"), E("\\langle #1 \\rangle"),
      E("\\overline{#1}"), E("\\underline{#1}"), E("\\hat{#1}"), E("\\widehat{#1}"), E("\\tilde{#1}"), E("\\vec{#1}"),
      E("\\dot{#1}"), E("\\ddot{#1}"), E("\\bar{#1}"), E("\\overset{#1}{#2}"), E("\\underset{#1}{#2}"),
      E("\\overbrace{#1}^{#2}"), E("\\underbrace{#1}_{#2}"), E("\\xrightarrow[#2]{#1}"), E("\\xleftarrow[#2]{#1}"),
      E("\\boxed{#1}"), E("\\cancel{#1}"), E("\\text{#1}", "\\text{text}"), E("\\operatorname{#1}"), E("\\mathrm{#1}"),
      E("\\mathbf{#1}"), E("\\boldsymbol{#1}"), E("\\mathbb{#1}"), E("\\mathcal{#1}"), E("\\mathfrak{#1}"),
      E("\\mathscr{#1}"),
    ] },
    { name: "Greek", items: list(`
      \\alpha \\beta \\gamma \\delta \\epsilon \\varepsilon \\zeta \\eta \\theta \\vartheta \\iota \\kappa \\varkappa
      \\lambda \\mu \\nu \\xi \\pi \\varpi \\rho \\varrho \\sigma \\varsigma \\tau \\upsilon \\phi \\varphi \\chi \\psi
      \\omega \\digamma \\Gamma \\Delta \\Theta \\Lambda \\Xi \\Pi \\Sigma \\Upsilon \\Phi \\Psi \\Omega \\varGamma
      \\varDelta \\varTheta \\varLambda \\varXi \\varPi \\varSigma \\varUpsilon \\varPhi \\varPsi \\varOmega`) },
    { name: "Operators", items: list(`
      + - \\pm \\mp \\times \\div \\cdot \\ast \\star \\circ \\bullet \\cap \\cup \\sqcap \\sqcup \\vee \\wedge
      \\oplus \\ominus \\otimes \\oslash \\odot \\setminus \\wr \\dagger \\ddagger \\amalg \\sum \\prod \\coprod
      \\int \\iint \\iiint \\iiiint \\idotsint \\oint \\bigcup \\bigcap \\bigsqcup \\bigoplus \\bigotimes \\bigodot
      \\bigvee \\bigwedge \\partial \\nabla \\infty \\forall \\exists \\neg \\emptyset \\Re \\Im \\aleph \\hbar
      \\ell \\wp \\prime \\angle \\triangle \\top \\bot \\sin \\cos \\tan \\sec \\csc \\cot \\arcsin \\arccos
      \\arctan \\sinh \\cosh \\tanh \\log \\ln \\exp \\lim \\max \\min \\sup \\inf \\det \\gcd \\arg \\dim \\ker
      \\Pr \\deg \\dots \\cdots \\vdots \\ddots`) },
    { name: "Relations", items: list(`
      = \\ne < > \\le \\ge \\ll \\gg \\approx \\sim \\simeq \\cong \\equiv \\propto \\doteq \\asymp \\prec \\succ
      \\preceq \\succeq \\subset \\supset \\subseteq \\supseteq \\sqsubseteq \\sqsupseteq \\in \\notin \\ni \\mid
      \\parallel \\perp \\vdash \\dashv \\models \\smile \\frown \\bowtie \\coloneqq \\eqqcolon \\stackrel{\\text{def}}{=}`) },
    { name: "Arrows", items: list(`
      \\to \\gets \\leftarrow \\rightarrow \\leftrightarrow \\Leftarrow \\Rightarrow \\Leftrightarrow
      \\longleftarrow \\longrightarrow \\longleftrightarrow \\Longleftarrow \\Longrightarrow \\iff \\implies
      \\impliedby \\mapsto \\longmapsto \\hookleftarrow \\hookrightarrow \\uparrow \\downarrow \\updownarrow
      \\Uparrow \\Downarrow \\Updownarrow \\nearrow \\searrow \\swarrow \\nwarrow \\leftharpoonup \\rightharpoonup
      \\leftharpoondown \\rightharpoondown \\rightleftharpoons \\leftrightharpoons \\leadsto`) },
    { name: "AMS symbols", items: list(`
      \\leqslant \\geqslant \\lesssim \\gtrsim \\lessgtr \\gtrless \\lessapprox \\gtrapprox \\nless \\ngtr \\nleq
      \\ngeq \\nleqslant \\ngeqslant \\lneq \\gneq \\lneqq \\gneqq \\subsetneq \\supsetneq \\subseteqq \\supseteqq
      \\nsubseteq \\nsupseteq \\nmid \\nparallel \\ncong \\nsim \\triangleq \\circeq \\bumpeq \\Bumpeq \\thicksim
      \\thickapprox \\approxeq \\backsim \\therefore \\because \\nexists \\varnothing \\complement \\square
      \\blacksquare \\lozenge \\blacklozenge \\bigstar \\measuredangle \\sphericalangle \\checkmark \\circledast
      \\circledcirc \\circleddash \\boxplus \\boxminus \\boxtimes \\boxdot \\ltimes \\rtimes \\leftthreetimes
      \\rightthreetimes \\curlyvee \\curlywedge \\dotplus \\divideontimes \\intercal \\barwedge \\veebar
      \\twoheadrightarrow \\twoheadleftarrow \\rightrightarrows \\leftleftarrows \\rightleftarrows
      \\leftrightarrows \\rightsquigarrow \\leftrightsquigarrow \\multimap \\Rrightarrow \\Lleftarrow
      \\curvearrowright \\curvearrowleft \\circlearrowright \\circlearrowleft \\looparrowright \\upharpoonright
      \\restriction \\nrightarrow \\nleftarrow \\nRightarrow \\nLeftarrow \\nLeftrightarrow \\Bbbk \\hslash \\beth
      \\gimel \\daleth \\mho \\eth \\Finv \\Game \\diagup \\diagdown \\backprime \\vartriangle \\blacktriangle
      \\blacktriangledown \\triangledown \\vartriangleleft \\vartriangleright \\ulcorner \\urcorner \\llcorner
      \\lrcorner \\mathbb{R} \\mathbb{C} \\mathbb{N} \\mathbb{Z} \\mathbb{Q} \\mathbb{P}`) },
    { name: "Environments", items: [
      E("\\begin{equation}\n#1\n\\end{equation}", null, "equation"),
      E("\\begin{equation*}\n#1\n\\end{equation*}", null, "equation*"),
      E("\\begin{align}\n#1 &= #2 \\\\\n &= #3\n\\end{align}", null, "align"),
      E("\\begin{align*}\n#1 &= #2 \\\\\n &= #3\n\\end{align*}", null, "align*"),
      E("\\begin{alignat}{2}\n#1 &= #2 &\\quad #3 &= #4\n\\end{alignat}", null, "alignat"),
      E("\\begin{gather}\n#1 \\\\\n#2\n\\end{gather}", null, "gather"),
      E("\\begin{gather*}\n#1 \\\\\n#2\n\\end{gather*}", null, "gather*"),
      E("\\begin{multline}\n#1 \\\\\n#2\n\\end{multline}", null, "multline"),
      E("\\begin{equation}\n\\begin{split}\n#1 &= #2 \\\\\n &= #3\n\\end{split}\n\\end{equation}", null, "split"),
      E("\\begin{aligned}\n#1 &= #2 \\\\\n#3 &= #4\n\\end{aligned}", null, "aligned"),
      E("\\begin{cases}\n#1 & \\text{if } #2 \\\\\n#3 & \\text{otherwise}\n\\end{cases}", null, "cases"),
      E("\\begin{dcases}\n#1 & \\text{if } #2 \\\\\n#3 & \\text{otherwise}\n\\end{dcases}", null, "dcases"),
      E("\\begin{matrix}\n#1 & #2 \\\\\n#3 & #4\n\\end{matrix}", "\\begin{matrix}a&b\\\\c&d\\end{matrix}"),
      E("\\begin{pmatrix}\n#1 & #2 \\\\\n#3 & #4\n\\end{pmatrix}", "\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}"),
      E("\\begin{bmatrix}\n#1 & #2 \\\\\n#3 & #4\n\\end{bmatrix}", "\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}"),
      E("\\begin{Bmatrix}\n#1 & #2 \\\\\n#3 & #4\n\\end{Bmatrix}", "\\begin{Bmatrix}a&b\\\\c&d\\end{Bmatrix}"),
      E("\\begin{vmatrix}\n#1 & #2 \\\\\n#3 & #4\n\\end{vmatrix}", "\\begin{vmatrix}a&b\\\\c&d\\end{vmatrix}"),
      E("\\begin{Vmatrix}\n#1 & #2 \\\\\n#3 & #4\n\\end{Vmatrix}", "\\begin{Vmatrix}a&b\\\\c&d\\end{Vmatrix}"),
      E("\\begin{smallmatrix}\n#1 & #2 \\\\\n#3 & #4\n\\end{smallmatrix}", "\\begin{smallmatrix}a&b\\\\c&d\\end{smallmatrix}"),
      E("\\begin{array}{cc}\n#1 & #2 \\\\\n#3 & #4\n\\end{array}", null, "array"),
      E("\\substack{#1 \\\\ #2}", null, "\\substack"),
      E("\\tag{#1}", null, "\\tag"), E("\\notag", null, "\\notag"), E("\\label{#1}", null, "\\label"),
      E("\\eqref{#1}", null, "\\eqref"), E("\\ref{#1}", null, "\\ref"),
      E("\\quad"), E("\\qquad"), E("\\,", null, "\\, thin"), E("\\;", null, "\\; thick"), E("\\!", null, "\\! negative"),
    ] },
  ];

  /* Insert a palette snippet: returns {text, caret, end} for a given selected text */
  function expandSnippet(snippet, selected) {
    let text = snippet, caret = -1, end = -1;
    const first = text.indexOf("#1");
    if (first >= 0) {
      text = text.slice(0, first) + (selected || "") + text.slice(first + 2);
      caret = first; end = first + (selected || "").length;
    }
    text = text.replace(/#\d/g, "");
    if (caret < 0) { caret = end = text.length; }
    return { text, caret, end };
  }

  function previewTex(item) {
    return (item.p || item.s).replace(/#\d/g, "\\square").replace(/\n/g, " ");
  }

  /* ---------------------------------------------------------------- rendering */
  function ready() {
    return typeof window !== "undefined" && window.MathJax && typeof window.MathJax.tex2svg === "function";
  }

  function whenReady(fn) {
    if (ready()) { fn(); return; }
    document.addEventListener("mathjax-ready", function once() { document.removeEventListener("mathjax-ready", once); fn(); });
  }

  // metrics: the width of the line (for equation numbers and multline) and the font size
  function metricsOf(el) {
    const opts = {};
    if (!el || typeof getComputedStyle !== "function") return opts;
    const inner = (n) => { const cs = getComputedStyle(n); return n.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0); };
    let w = inner(el), p = el.parentElement;
    while (w <= 0 && p) { w = inner(p); p = p.parentElement; }
    const em = parseFloat(getComputedStyle(el).fontSize) || 16;
    // the SVG is sized in ex of the surrounding font, so tell MathJax that font's real ex
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;width:1ex;height:0;overflow:hidden";
    el.appendChild(probe);
    const ex = probe.getBoundingClientRect().width || em / 2;
    probe.remove();
    if (w) opts.containerWidth = w;
    opts.em = em; opts.ex = ex;
    return opts;
  }

  function texToSvg(tex, display, metrics) {
    try {
      const node = window.MathJax.tex2svg(tex, Object.assign({ display }, metrics || {}));
      const err = node.querySelector("[data-mjx-error]");
      return { node, error: err ? err.getAttribute("data-mjx-error") : null };
    } catch (e) {
      const span = document.createElement("span");
      span.textContent = tex;
      return { node: span, error: e.message || String(e) };
    }
  }

  function isDisplay(el) {
    return el.classList.contains("math-display") || el.getAttribute("data-display") === "true";
  }

  function renderElement(el) {
    const tex = el.getAttribute("data-tex") || "";
    const r = texToSvg(tex, isDisplay(el), metricsOf(el));
    el.textContent = "";
    if (r.error) el.textContent = tex; // show the source, marked as an error, instead of MathJax's error box
    else el.appendChild(r.node);
    el.setAttribute("contenteditable", "false");
    el.setAttribute("data-rendered", "1");
    el.setAttribute("role", "math");
    el.setAttribute("aria-label", tex);
    el.classList.toggle("math-error", !!r.error);
    el.title = r.error ? "TeX error: " + r.error + " (double-click to edit)" : "Double-click to edit";
  }

  function mathElements(rootEl) {
    return Array.from(rootEl.querySelectorAll(".math[data-tex], .math-display[data-tex]"));
  }

  // Render all equations in document order, so that numbering and \eqref match the document.
  function renderAll(rootEl) {
    if (!ready()) return false;
    const els = mathElements(rootEl);
    if (!els.length) return true;
    window.MathJax.texReset();
    els.forEach(renderElement);
    return true;
  }

  function renderPending(rootEl) {
    if (!ready()) return false;
    const els = mathElements(rootEl);
    if (els.some((el) => !el.hasAttribute("data-rendered") || !el.firstElementChild)) return renderAll(rootEl);
    return true;
  }

  function renderForExport(html) {
    // the copy stays out of the page (its images must not load); only the equations visit an
    // off-screen box laid out like the exported page (760px wide, 16px system font) to be measured
    const inert = document.implementation.createHTMLDocument(""); // nothing in it loads
    const div = inert.createElement("div");
    div.innerHTML = html;
    let css = "";
    const els = mathElements(div);
    if (ready() && els.length) {
      const box = document.createElement("div");
      box.style.cssText = "position:absolute;left:-10000px;top:0;width:760px;font:16px/1.65 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;visibility:hidden";
      document.body.appendChild(box);
      window.MathJax.texReset();
      els.forEach((el) => {
        const mark = document.createComment("");
        el.replaceWith(mark);
        box.appendChild(el);
        renderElement(el);
        mark.replaceWith(el);
        el.removeAttribute("contenteditable");
        el.removeAttribute("data-rendered");
        el.removeAttribute("title");
      });
      box.remove();
      try { css = window.MathJax.svgStylesheet().textContent; } catch (e) { css = ""; }
    }
    return { html: div.innerHTML, css };
  }

  /* ---------------------------------------------------------------- editor popup */
  let openWindow = null;
  const POS_KEY = "mdedit.eqwindow";

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  }

  function open(options, hooks) {
    options = options || {};
    hooks = hooks || {};
    if (openWindow) openWindow.close(null);
    return new Promise((resolve) => {
      const back = el("div", "eq-backdrop");
      const win = el("div", "eq-window");
      win.setAttribute("role", "dialog");
      win.setAttribute("aria-label", "Equation editor");
      win.innerHTML = `
        <div class="eq-titlebar"><span class="eq-title">${options.isNew ? "Insert equation" : "Edit equation"}</span>
          <button type="button" class="eq-x" title="Close (Esc)" aria-label="Close">&#10005;</button></div>
        <div class="eq-tabs" role="tablist"></div>
        <div class="eq-palette" role="toolbar" aria-label="Symbols"></div>
        <label class="eq-label" for="eq-tex">TeX (amsmath and amssymb)</label>
        <textarea id="eq-tex" class="eq-tex" spellcheck="false" autocomplete="off" rows="5"
          placeholder="e.g.  e^{i\\pi} + 1 = 0"></textarea>
        <div class="eq-label">Preview</div>
        <div class="eq-preview" aria-live="polite"></div>
        <div class="eq-error" role="alert"></div>
        <div class="eq-mode">
          <label><input type="radio" name="eq-mode" value="inline"> Inline (in the line of text)</label>
          <label><input type="radio" name="eq-mode" value="display"> Display (on its own line)</label>
        </div>
        <div class="eq-foot">
          ${options.isNew ? "" : '<button type="button" class="btn danger eq-delete">Delete equation</button>'}
          <a class="eq-help" href="https://docs.mathjax.org/en/v3.2-latest/input/tex/macros/index.html" target="_blank" rel="noopener">TeX commands</a>
          <span class="eq-spacer"></span>
          <button type="button" class="btn eq-cancel">Cancel</button>
          <button type="button" class="btn primary eq-ok">${options.isNew ? "Insert" : "Update"}</button>
        </div>`;
      back.appendChild(win);
      document.body.appendChild(back);

      const tex = win.querySelector(".eq-tex");
      const preview = win.querySelector(".eq-preview");
      const errorBox = win.querySelector(".eq-error");
      const tabs = win.querySelector(".eq-tabs");
      const palette = win.querySelector(".eq-palette");
      tex.value = options.tex || "";
      win.querySelector(`input[value="${options.display ? "display" : "inline"}"]`).checked = true;
      if (options.displayLocked) {
        win.querySelectorAll('input[name="eq-mode"]').forEach((r) => { r.disabled = true; });
        win.querySelector(".eq-mode").title = options.displayLocked;
      }
      const mode = () => win.querySelector('input[name="eq-mode"]:checked').value === "display";

      // palette tabs
      let currentTab = 0;
      try { currentTab = Math.min(PALETTE.length - 1, +localStorage.getItem(POS_KEY + ".tab") || 0); } catch (e) { /* ignore */ }
      PALETTE.forEach((group, i) => {
        const b = el("button", "eq-tab", group.name);
        b.type = "button";
        b.setAttribute("role", "tab");
        b.addEventListener("click", () => showTab(i));
        tabs.appendChild(b);
      });
      function showTab(i) {
        currentTab = i;
        try { localStorage.setItem(POS_KEY + ".tab", String(i)); } catch (e) { /* ignore */ }
        tabs.querySelectorAll(".eq-tab").forEach((b, k) => { b.classList.toggle("on", k === i); b.setAttribute("aria-selected", String(k === i)); });
        palette.textContent = "";
        PALETTE[i].items.forEach((item) => {
          const b = el("button", "eq-sym" + (item.t ? " eq-sym-text" : ""));
          b.type = "button";
          b.title = item.s.replace(/#\d/g, "□").replace(/\n/g, " ");
          if (item.t) b.textContent = item.t;
          else if (ready()) b.appendChild(texToSvg(previewTex(item), false).node);
          else b.textContent = item.s;
          b.addEventListener("click", () => insertSnippet(item.s));
          palette.appendChild(b);
        });
      }
      function insertSnippet(snippet) {
        const s0 = tex.selectionStart, s1 = tex.selectionEnd;
        const sel = tex.value.slice(s0, s1);
        const x = expandSnippet(snippet, sel);
        // keep a space between a command and following letters (\alpha b, not \alphab)
        let text = x.text;
        if (/\\[A-Za-z]+$/.test(text) && /^[A-Za-z]/.test(tex.value.slice(s1))) text += " ";
        tex.focus();
        tex.setRangeText(text, s0, s1, "end");
        tex.setSelectionRange(s0 + x.caret, s0 + x.end);
        update();
      }
      if (ready()) window.MathJax.texReset();
      showTab(currentTab);

      // live preview
      let timer = null;
      function update() {
        clearTimeout(timer);
        timer = setTimeout(renderPreview, 120);
      }
      function renderPreview() {
        preview.textContent = "";
        errorBox.textContent = "";
        const src = tex.value.trim();
        if (!src) { preview.innerHTML = '<span class="eq-empty">The preview appears here.</span>'; return; }
        if (!ready()) { preview.textContent = "Loading MathJax…"; whenReady(renderPreview); return; }
        window.MathJax.texReset();
        const r = texToSvg(src, mode(), metricsOf(preview));
        if (r.error) { preview.innerHTML = '<span class="eq-empty">Fix the error below to see the equation.</span>'; errorBox.textContent = "TeX error: " + r.error; }
        else preview.appendChild(r.node);
      }
      tex.addEventListener("input", update);
      win.querySelectorAll('input[name="eq-mode"]').forEach((r) => r.addEventListener("change", renderPreview));
      renderPreview();

      // placement and dragging
      let pos = null;
      try { pos = JSON.parse(localStorage.getItem(POS_KEY) || "null"); } catch (e) { pos = null; }
      function place(x, y) {
        const w = win.offsetWidth, h = win.offsetHeight;
        x = Math.max(8, Math.min(x, innerWidth - w - 8));
        y = Math.max(8, Math.min(y, innerHeight - Math.min(h, innerHeight - 16) - 8));
        win.style.left = x + "px"; win.style.top = y + "px";
      }
      if (pos) place(pos.x, pos.y); else place((innerWidth - win.offsetWidth) / 2, Math.max(40, (innerHeight - win.offsetHeight) / 3));
      const bar = win.querySelector(".eq-titlebar");
      bar.addEventListener("pointerdown", (e) => {
        if (e.target.closest("button")) return;
        e.preventDefault();
        const r = win.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
        bar.setPointerCapture(e.pointerId);
        const move = (ev) => place(ev.clientX - dx, ev.clientY - dy);
        const up = () => {
          bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up);
          try { localStorage.setItem(POS_KEY, JSON.stringify({ x: parseInt(win.style.left, 10), y: parseInt(win.style.top, 10) })); } catch (e2) { /* ignore */ }
        };
        bar.addEventListener("pointermove", move);
        bar.addEventListener("pointerup", up);
      });

      // closing
      function close(result) {
        clearTimeout(timer);
        document.removeEventListener("keydown", onKey, true);
        back.remove();
        openWindow = null;
        if (hooks.onClose) hooks.onClose();
        resolve(result);
      }
      function ok() {
        const src = tex.value.trim();
        if (!src) { close(options.isNew ? null : { action: "delete" }); return; }
        close({ action: "ok", tex: src, display: mode() });
      }
      function onKey(e) {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(null); return; }
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); ok(); return; }
        e.stopPropagation(); // keep the editor's shortcuts out of the popup
      }
      document.addEventListener("keydown", onKey, true);
      win.querySelector(".eq-x").addEventListener("click", () => close(null));
      win.querySelector(".eq-cancel").addEventListener("click", () => close(null));
      win.querySelector(".eq-ok").addEventListener("click", ok);
      const del = win.querySelector(".eq-delete");
      if (del) del.addEventListener("click", () => close({ action: "delete" }));
      back.addEventListener("pointerdown", (e) => { if (e.target === back) { e.preventDefault(); tex.focus(); } });

      openWindow = { close, win };
      if (hooks.onOpen) hooks.onOpen(win);
      setTimeout(() => { tex.focus(); tex.setSelectionRange(tex.value.length, tex.value.length); }, 0);
    });
  }

  return { PALETTE, expandSnippet, previewTex, whenReady, ready, renderAll, renderPending, renderElement, renderForExport, open };
});
