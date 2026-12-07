/* mdedit — browser-side editor */
(function () {
  "use strict";

  /* ================================================================== */
  /* Basics                                                              */
  /* ================================================================== */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const editor = $("#editor");
  const source = $("#source");
  const esc = MD.escapeHtml;

  const state = {
    path: null, mtime: null, savedMd: "", dirty: false, mode: "rich",
    recent: [], cwd: "", home: "", sep: "/",
    zoom: 1, theme: "light", wide: false, toolbar: true, statusbar: true, outline: false,
    customColors: [],
  };

  const PREFS_KEY = "mdedit.prefs";
  const CMD_EXTRA = {}; // commands defined next to their features, added to CMD below
  function loadPrefs() {
    try { Object.assign(state, JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")); } catch (e) { /* ignore */ }
    if (!localStorage.getItem(PREFS_KEY) && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches) state.theme = "dark";
  }
  function savePrefs() {
    const { zoom, theme, wide, toolbar, statusbar, outline, customColors } = state;
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ zoom, theme, wide, toolbar, statusbar, outline, customColors })); } catch (e) { /* ignore */ }
  }

  async function api(route, body) {
    const opts = { credentials: "same-origin" };
    if (body !== undefined) {
      opts.method = "POST";
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetch(route, opts); }
    catch (e) { throw new Error("Cannot reach the mdedit server. Is it still running?"); }
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty */ }
    data.status = res.status;
    if (!res.ok && res.status !== 409) throw new Error(data.error || res.statusText);
    return data;
  }

  let toastTimer;
  function toast(msg, isError) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("error", !!isError);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), isError ? 5000 : 2600);
  }

  function keyLabel(k) {
    if (!k) return "";
    if (isMac) return k.replace(/Mod\+/g, "⌘").replace(/Alt\+/g, "⌥").replace(/Shift\+/g, "⇧").replace(/Ctrl\+/g, "⌃");
    return k.replace(/Mod\+/g, "Ctrl+");
  }

  /* ---------------------------------------------------------- paths */
  function basename(p) { return (p || "").split(/[\\/]/).pop(); }
  function dirname(p) {
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return i <= 0 ? (i === 0 ? p.slice(0, 1) : p) : p.slice(0, i);
  }
  function isAbs(p) { return /^([\/\\~]|[A-Za-z]:[\\/])/.test(p); }
  function joinPath(a, b) { return a.replace(/[\\/]+$/, "") + state.sep + b; }
  function relativePath(from, to) {
    // from: directory, to: file. Both absolute.
    const sp = (p) => p.split(/[\\/]/).filter(Boolean);
    const a = sp(from), b = sp(to);
    if (/^[A-Za-z]:/.test(from) && a[0] && b[0] && a[0].toLowerCase() !== b[0].toLowerCase()) return to;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    const up = a.slice(i).map(() => "..");
    return up.concat(b.slice(i)).join("/") || ".";
  }
  function docDir() { return state.path ? dirname(state.path) : state.cwd; }
  // local folder for file dialogs (the working folder when the document is on GitHub)
  function localDir() { return state.path ? dirname(state.path) : state.cwd; }
  function docName() { return state.gh ? basename(state.gh.path) : state.path ? basename(state.path) : "Untitled.md"; }
  // POSIX path helpers for repository paths
  function ghDirname(p) { const i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); }
  function ghJoin(dir, rel) {
    const out = [];
    (dir ? dir.split("/") : []).concat(rel.split("/")).forEach((seg) => {
      if (!seg || seg === ".") return;
      if (seg === "..") out.pop(); else out.push(seg);
    });
    return out.join("/");
  }
  function ghRelative(fromDir, to) {
    const a = fromDir ? fromDir.split("/") : [], b = to.split("/");
    let i = 0;
    while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
    return a.slice(i).map(() => "..").concat(b.slice(i)).join("/");
  }
  function ghRawUrl(path) {
    const g = state.gh;
    return "/api/gh/raw?owner=" + encodeURIComponent(g.owner) + "&repo=" + encodeURIComponent(g.repo) +
      "&ref=" + encodeURIComponent(g.branch) + "&path=" + encodeURIComponent(path);
  }

  function resolveImage(src) {
    if (!src || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(src)) return src;
    let p;
    try { p = decodeURI(src); } catch (e) { p = src; }
    p = p.split("?")[0].split("#")[0];
    if (state.gh) return ghRawUrl(p.startsWith("/") ? ghJoin("", p) : ghJoin(ghDirname(state.gh.path), p));
    if (!isAbs(p)) p = joinPath(docDir(), p);
    return "/api/file?path=" + encodeURIComponent(p);
  }

  /* ================================================================== */
  /* Document load / read                                                */
  /* ================================================================== */
  function renderMarkdown(md) {
    return MD.parse(md, { resolveImage });
  }

  function setEditorHtml(html) {
    editor.innerHTML = html;
    normalizeEditor();
  }

  const ALIGNABLE_BLOCK = /^(P|H[1-6]|UL|OL|BLOCKQUOTE)$/;
  function normalizeEditor() {
    // <div data-align data-bg> from the parser: give its blocks the alignment and background, then drop the wrapper
    $$("div[data-align], div[data-bg]", editor).forEach((w) => {
      const a = w.getAttribute("data-align"), bgc = w.getAttribute("data-bg");
      Array.from(w.children).forEach((c) => {
        if (!ALIGNABLE_BLOCK.test(c.nodeName)) return;
        if (a && a !== "left" && !c.style.textAlign) c.style.textAlign = a;
        if (bgc && !c.style.backgroundColor) c.style.backgroundColor = bgc;
      });
      while (w.firstChild) w.parentNode.insertBefore(w.firstChild, w);
      w.remove();
    });
    // stray top-level text / inline nodes -> paragraphs
    let inlineRun = null;
    Array.from(editor.childNodes).forEach((n) => {
      const block = n.nodeType === 1 && /^(P|H[1-6]|UL|OL|PRE|BLOCKQUOTE|HR|TABLE|DIV|FIGURE)$/.test(n.nodeName);
      if (block) {
        inlineRun = null;
        if (n.nodeName === "DIV" && !n.attributes.length) {
          const p = document.createElement("p");
          while (n.firstChild) p.appendChild(n.firstChild);
          if (!p.firstChild) p.appendChild(document.createElement("br"));
          n.replaceWith(p);
        }
        return;
      }
      if (n.nodeType === 3 && !n.nodeValue.trim()) { if (!inlineRun) { n.remove(); } return; }
      if (n.nodeType === 8) { n.remove(); return; }
      if (!inlineRun) { inlineRun = document.createElement("p"); editor.insertBefore(inlineRun, n); }
      inlineRun.appendChild(n);
    });
    // a paragraph may not contain blocks (browsers sometimes nest a list in one)
    $$("p", editor).forEach((p) => {
      if (!Array.from(p.children).some((c) => /^(UL|OL|TABLE|PRE|BLOCKQUOTE|H[1-6]|HR|DIV|P)$/.test(c.nodeName))) return;
      const frag = document.createDocumentFragment();
      let run = null;
      Array.from(p.childNodes).forEach((c) => {
        if (c.nodeType === 1 && /^(UL|OL|TABLE|PRE|BLOCKQUOTE|H[1-6]|HR|DIV|P)$/.test(c.nodeName)) { run = null; frag.appendChild(c); return; }
        if (c.nodeName === "BR" && !run) return;
        if (c.nodeType === 3 && !c.nodeValue.trim() && !run) return;
        if (!run) { run = document.createElement("p"); frag.appendChild(run); }
        run.appendChild(c);
      });
      p.replaceWith(frag);
    });
    if (!editor.firstChild) editor.innerHTML = "<p><br></p>";
    const last = editor.lastElementChild;
    if (last && (/^(TABLE|PRE|HR|BLOCKQUOTE|UL|OL)$/.test(last.nodeName) || last.classList.contains("math-display"))) {
      const p = document.createElement("p"); p.innerHTML = "<br>"; editor.appendChild(p);
    }
    // keep a paragraph between consecutive tables / pre so the caret can go there
    $$("table, hr, div.math-display", editor).forEach((t) => {
      if (t.parentNode === editor && (!t.previousElementSibling)) {
        const p = document.createElement("p"); p.innerHTML = "<br>"; editor.insertBefore(p, t);
      }
    });
    $$("table", editor).forEach((t) => {
      if (!t.tHead) {
        const first = t.querySelector("tr");
        if (first) { const th = t.createTHead(); th.appendChild(first); $$("td", first).forEach((td) => retag(td, "th")); }
      }
    });
    $$(".math[data-tex], .math-display[data-tex]", editor).forEach((m) => m.setAttribute("contenteditable", "false"));
    if (window.MDEquation) MDEquation.renderPending(editor);
    updateEmptyHint();
  }

  function retag(el, tag) {
    const n = document.createElement(tag);
    for (const a of Array.from(el.attributes)) n.setAttribute(a.name, a.value);
    while (el.firstChild) n.appendChild(el.firstChild);
    el.replaceWith(n);
    return n;
  }

  function updateEmptyHint() {
    const empty = editor.textContent.replace(/​/g, "") === "" && !editor.querySelector("img,hr,table,li,pre,[data-tex]");
    editor.classList.toggle("is-empty", empty && state.mode !== "source");
  }

  function getMarkdown() {
    if (state.mode === "source") return source.value;
    return MD.serialize(editor);
  }

  function loadDocument(md, path, mtime, gh) {
    state.gh = gh || null;
    state.path = gh ? null : path || null;
    state.mtime = mtime || null;
    md = md || "";
    if (state.mode === "source") {
      source.value = md;
    } else {
      setEditorHtml(renderMarkdown(md));
      if (state.mode === "split") source.value = MD.serialize(editor);
    }
    // baseline is the normalized markdown so that opening never marks dirty
    state.savedMd = normalizedMd(md);
    history.reset();
    refreshAll();
    placeCaretAtStart();
  }

  function normalizedMd(md) {
    const tmp = document.createElement("div");
    tmp.innerHTML = renderMarkdown(md);
    return MD.serialize(tmp);
  }

  function placeCaretAtStart() {
    if (state.mode === "source") { source.focus(); source.setSelectionRange(0, 0); source.scrollTop = 0; return; }
    editor.focus();
    const r = document.createRange();
    const first = editor.firstElementChild || editor;
    r.setStart(first, 0); r.collapse(true);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    $("#rich-pane").scrollTop = 0;
  }

  /* ================================================================== */
  /* Change tracking                                                     */
  /* ================================================================== */
  let updateTimer = null;
  function scheduleUpdate(origin) {
    clearTimeout(updateTimer);
    updateTimer = setTimeout(() => refreshAll(origin), 180);
  }

  function refreshAll(origin) {
    if (state.stopped) return;
    const md = getMarkdown();
    const cmp = state.mode === "source" ? normalizedMd(md) : md;
    state.dirty = cmp !== state.savedMd;
    if (state.mode === "split") {
      if (origin !== "source") { if (document.activeElement !== source) source.value = md; }
    }
    updateEmptyHint();
    updateTitle();
    if (typeof reportDirty === "function") reportDirty();
    updateStats();
    updateOutline();
    updateToolbarState();
  }

  function updateTitle() {
    if (state.stopped) return;
    const name = docName();
    $("#doc-title").textContent = name;
    const dp = $("#doc-path");
    if (state.gh) {
      const g = state.gh, dir = ghDirname(g.path);
      dp.innerHTML = '<span class="gh-badge">GitHub</span> ';
      dp.appendChild(document.createTextNode(g.owner + "/" + g.repo + " · " + g.branch + (dir ? " · " + dir : "")));
      dp.title = "https://" + (g.htmlUrl ? g.htmlUrl.replace(/^https?:\/\//, "") : "");
    } else {
      dp.textContent = state.path ? dirname(state.path) : "not saved yet";
      dp.title = "";
    }
    $("#dirty-dot").hidden = !state.dirty;
    document.title = (state.dirty ? "• " : "") + name + " — mdedit";
  }

  function updateStats() {
    const text = state.mode === "source" ? source.value : editor.innerText.replace(/​/g, "");
    const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;
    $("#st-words").textContent = words.toLocaleString() + (words === 1 ? " word" : " words");
    $("#st-chars").textContent = text.replace(/\s/g, "").length.toLocaleString() + " characters";
    $("#st-mode").textContent = { rich: "Rich text", source: "Markdown source", split: "Split view" }[state.mode];
  }

  function updateOutline() {
    if (!state.outline) return;
    const list = $("#outline-list");
    list.innerHTML = "";
    let heads;
    if (state.mode === "source") {
      heads = [];
      let inFence = false;
      source.value.split("\n").forEach((line, i) => {
        if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
        const m = !inFence && /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
        if (m) heads.push({ level: m[1].length, text: m[2], line: i });
      });
    } else {
      heads = $$("h1,h2,h3,h4,h5,h6", editor).map((h) => ({ level: +h.nodeName[1], text: h.textContent, el: h }));
    }
    if (!heads.length) { list.innerHTML = '<li class="empty">No headings</li>'; return; }
    heads.forEach((h) => {
      const li = document.createElement("li");
      li.textContent = h.text.replace(/​/g, "") || "(empty heading)";
      li.style.paddingLeft = 8 + (h.level - 1) * 14 + "px";
      li.style.fontWeight = h.level === 1 ? "600" : "400";
      li.addEventListener("click", () => {
        if (h.el) {
          h.el.scrollIntoView({ block: "start", behavior: "smooth" });
          const r = document.createRange(); r.selectNodeContents(h.el); r.collapse(false);
          editor.focus(); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        } else {
          const lines = source.value.split("\n");
          let pos = 0; for (let i = 0; i < h.line; i++) pos += lines[i].length + 1;
          source.focus(); source.setSelectionRange(pos, pos);
          const lh = parseFloat(getComputedStyle(source).lineHeight) || 20;
          source.scrollTop = Math.max(0, h.line * lh - 40);
        }
      });
      list.appendChild(li);
    });
  }

  /* ================================================================== */
  /* Undo history (snapshot based, rich mode)                            */
  /* ================================================================== */
  function nodePath(node) {
    const path = [];
    while (node && node !== editor) {
      const p = node.parentNode;
      if (!p) return null;
      path.unshift(Array.prototype.indexOf.call(p.childNodes, node));
      node = p;
    }
    return node === editor ? path : null;
  }
  function nodeFromPath(path) {
    let n = editor;
    for (const i of path) { if (!n.childNodes[i]) return null; n = n.childNodes[i]; }
    return n;
  }
  function maxOffset(n) { return n.nodeType === 3 ? n.length : n.childNodes.length; }
  function saveSel() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0);
    if (!editor.contains(r.startContainer)) return null;
    const sp = nodePath(r.startContainer), ep = nodePath(r.endContainer);
    if (!sp || !ep) return null;
    return { sp, so: r.startOffset, ep, eo: r.endOffset };
  }
  function restoreSel(sel) {
    if (!sel) return;
    const sn = nodeFromPath(sel.sp), en = nodeFromPath(sel.ep);
    if (!sn || !en) return;
    const r = document.createRange();
    try {
      r.setStart(sn, Math.min(sel.so, maxOffset(sn)));
      r.setEnd(en, Math.min(sel.eo, maxOffset(en)));
    } catch (e) { return; }
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }

  // editor HTML for undo, without the classes that only show the selection
  function snapshotHtml() {
    return editor.innerHTML.replace(/ class="([^"]*)"/g, (all, cls) => {
      const kept = cls.split(/\s+/).filter((c) => c && c !== "in-selection" && c !== "selected").join(" ");
      return kept ? ' class="' + kept + '"' : "";
    });
  }

  const history = {
    stack: [], index: -1, timer: null,
    reset() { this.stack = [{ html: snapshotHtml(), sel: null }]; this.index = 0; clearTimeout(this.timer); this.timer = null; },
    record() {
      clearTimeout(this.timer); this.timer = null;
      const html = snapshotHtml(), sel = saveSel();
      const cur = this.stack[this.index];
      if (cur && cur.html === html) { cur.sel = sel || cur.sel; return; }
      this.stack.splice(this.index + 1);
      this.stack.push({ html, sel });
      if (this.stack.length > 300) this.stack.shift();
      this.index = this.stack.length - 1;
    },
    recordSoon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.record(), 400); },
    flush() { if (this.timer) this.record(); },
    canUndo() { return this.timer !== null || this.index > 0; },
    canRedo() { return this.index < this.stack.length - 1; },
    apply(entry) {
      editor.innerHTML = entry.html;
      if (window.MDEquation && editor.querySelector("[data-tex]")) MDEquation.renderAll(editor);
      editor.focus();
      restoreSel(entry.sel);
      if (!entry.sel) placeEnd();
      scheduleUpdate();
    },
    undo() { this.flush(); if (this.index > 0) { this.index--; this.apply(this.stack[this.index]); } },
    redo() { if (this.index < this.stack.length - 1) { this.index++; this.apply(this.stack[this.index]); } },
  };
  function placeEnd() {
    const r = document.createRange(); r.selectNodeContents(editor); r.collapse(false);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }

  /* ================================================================== */
  /* Selection helpers                                                   */
  /* ================================================================== */
  function selRange() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0);
    return editor.contains(r.commonAncestorContainer) ? r : null;
  }
  function closestEl(node, selector) {
    if (!node) return null;
    const el = node.nodeType === 1 ? node : node.parentElement;
    const found = el && el.closest(selector);
    return found && editor.contains(found) && found !== editor ? found : null;
  }
  function currentBlock(node) {
    return closestEl(node, "p,h1,h2,h3,h4,h5,h6,pre,li,td,th,blockquote,div");
  }
  function topBlock(node) {
    let n = node;
    while (n && n.parentNode !== editor) n = n.parentNode;
    return n && n.parentNode === editor ? n : null;
  }
  function setCaret(node, offset) {
    const r = document.createRange();
    r.setStart(node, offset); r.collapse(true);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }
  let savedRange = null;
  function stashSelection() { const r = selRange(); savedRange = r ? r.cloneRange() : null; return savedRange; }
  function restoreStash() {
    editor.focus();
    if (savedRange) { const s = getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
  }

  /* ================================================================== */
  /* Editing commands                                                    */
  /* ================================================================== */
  function ensureRich() {
    if (state.mode === "source") { toast("Switch to Rich text or Split view to use formatting commands."); return false; }
    return true;
  }
  function beginEdit() {
    if (document.activeElement !== editor) { editor.focus(); if (!selRange()) placeEnd(); }
    history.flush();
  }
  function endEdit() {
    normalizeEditor();
    history.record();
    scheduleUpdate();
  }
  function exec(cmd, val) {
    if (!ensureRich()) return;
    beginEdit();
    document.execCommand(cmd, false, val === undefined ? null : val);
    endEdit();
  }

  function insertHtml(html) {
    beginEdit();
    document.execCommand("insertHTML", false, html);
    endEdit();
  }

  function setBlock(tag) {
    if (!ensureRich()) return;
    beginEdit();
    const r = selRange();
    if (!r) return;
    const blk = currentBlock(r.startContainer);
    if (tag !== "p" && blk && blk.nodeName.toLowerCase() === tag) tag = "p"; // toggle
    if (blk && blk.nodeName === "PRE") { codeBlockToParagraphs(blk); }
    if (blk && /^(TD|TH)$/.test(blk.nodeName)) { toast("Headings are not available inside tables."); return; }
    document.execCommand("formatBlock", false, "<" + tag + ">");
    endEdit();
  }

  function toggleQuote() {
    if (!ensureRich()) return;
    beginEdit();
    const r = selRange(); if (!r) return;
    const q = closestEl(r.startContainer, "blockquote");
    if (q) {
      const sel = saveSel();
      const frag = document.createDocumentFragment();
      Array.from(q.childNodes).forEach((c) => {
        if (c.nodeType === 3 || (c.nodeType === 1 && !/^(P|H[1-6]|UL|OL|PRE|TABLE|HR|BLOCKQUOTE|DIV)$/.test(c.nodeName))) {
          let p = frag.lastChild && frag.lastChild.__inline ? frag.lastChild : null;
          if (!p) { p = document.createElement("p"); p.__inline = true; frag.appendChild(p); }
          p.appendChild(c);
        } else frag.appendChild(c);
      });
      const first = frag.firstChild;
      q.replaceWith(frag);
      if (first) setCaret(first, 0);
      void sel;
    } else {
      const blocks = selectedTopBlocks(r);
      if (!blocks.length) return;
      const bq = document.createElement("blockquote");
      blocks[0].before(bq);
      blocks.forEach((b) => bq.appendChild(b));
      setCaret(bq.firstChild, 0);
    }
    endEdit();
  }

  function selectedTopBlocks(r) {
    const a = topBlock(r.startContainer), b = topBlock(r.endContainer);
    if (!a) return [];
    const out = [a];
    let n = a;
    while (n !== b && n.nextSibling) { n = n.nextSibling; if (n.nodeType === 1) out.push(n); }
    return out;
  }

  function toggleCodeBlock() {
    if (!ensureRich()) return;
    beginEdit();
    const r = selRange(); if (!r) return;
    const pre = closestEl(r.startContainer, "pre");
    if (pre) { const first = codeBlockToParagraphs(pre); if (first) setCaret(first, 0); endEdit(); return; }
    let blocks;
    const li = closestEl(r.startContainer, "li,td,th");
    if (li) { toast("Code blocks cannot be placed inside lists or tables here."); return; }
    const inQuote = closestEl(r.startContainer, "blockquote");
    if (inQuote) {
      blocks = [currentBlock(r.startContainer)].filter(Boolean);
    } else blocks = selectedTopBlocks(r);
    if (!blocks.length) return;
    const text = blocks.map((b) => b.innerText.replace(/​/g, "").replace(/\n$/, "")).join("\n");
    const newPre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = text || "\u200b";
    newPre.appendChild(code);
    blocks[0].before(newPre);
    blocks.forEach((b) => b.remove());
    setCaret(code.firstChild || code, text ? text.length : 0);
    endEdit();
  }

  function codeBlockToParagraphs(pre) {
    const lines = pre.innerText.replace(/\n$/, "").split("\n");
    const frag = document.createDocumentFragment();
    let first = null;
    lines.forEach((l) => {
      const p = document.createElement("p");
      if (l) p.textContent = l; else p.innerHTML = "<br>";
      if (!first) first = p;
      frag.appendChild(p);
    });
    pre.replaceWith(frag);
    return first;
  }

  function setCodeLanguage() {
    const r = selRange() || (stashSelection(), savedRange);
    const pre = r && closestEl(r.startContainer, "pre");
    if (!pre) { toast("Place the cursor inside a code block first."); return; }
    stashSelection();
    promptDialog("Code block language", "Language (for example python, js, bash):", pre.getAttribute("data-lang") || "").then((v) => {
      if (v === null) return;
      restoreStash();
      history.flush();
      v = v.trim();
      if (v) pre.setAttribute("data-lang", v); else pre.removeAttribute("data-lang");
      const code = pre.querySelector("code");
      if (code) code.className = v ? "language-" + v : "";
      endEdit();
    });
  }

  function toggleInlineCode() {
    if (!ensureRich()) return;
    beginEdit();
    const r = selRange(); if (!r) return;
    if (closestEl(r.startContainer, "pre")) return;
    const code = closestEl(r.commonAncestorContainer, "code");
    if (code) { unwrap(code); endEdit(); return; }
    if (r.collapsed) {
      const c = document.createElement("code");
      c.textContent = "​";
      r.insertNode(c);
      setCaret(c.firstChild, 1);
    } else {
      const text = r.toString();
      document.execCommand("insertHTML", false, "<code>" + esc(text) + "</code>​");
    }
    endEdit();
  }

  function unwrap(el) {
    const parent = el.parentNode;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    el.remove();
    parent.normalize();
  }

  function clearFormatting() {
    if (!ensureRich()) return;
    beginEdit();
    const r = selRange(); if (!r) return;
    document.execCommand("removeFormat", false, null);
    $$("code, mark, kbd, sub, sup, u, s, strike, del", editor).forEach((el) => {
      if (!el.closest("pre") && r.intersectsNode(el)) unwrap(el);
    });
    document.execCommand("unlink", false, null);
    const blk = currentBlock(r.startContainer);
    if (blk && /^H[1-6]$/.test(blk.nodeName)) document.execCommand("formatBlock", false, "<p>");
    endEdit();
  }

  function toggleTaskList() {
    if (!ensureRich()) return;
    beginEdit();
    let r = selRange(); if (!r) return;
    let li = closestEl(r.startContainer, "li");
    if (!li || li.parentNode.nodeName !== "UL") {
      if (li && li.parentNode.nodeName === "OL") document.execCommand("insertOrderedList");
      document.execCommand("insertUnorderedList");
      r = selRange();
      li = r && closestEl(r.startContainer, "li");
      if (!li) { endEdit(); return; }
      selectedLis(r).forEach((x) => { x.classList.add("task"); x.setAttribute("data-checked", "false"); });
      endEdit(); return;
    }
    const lis = selectedLis(r);
    const makeTask = !lis.every((x) => x.classList.contains("task"));
    lis.forEach((x) => {
      if (makeTask) { x.classList.add("task"); if (!x.hasAttribute("data-checked")) x.setAttribute("data-checked", "false"); }
      else { x.classList.remove("task", "checked"); x.removeAttribute("data-checked"); if (!x.className) x.removeAttribute("class"); }
    });
    endEdit();
  }

  function selectedLis(r) {
    const all = $$("li", editor).filter((li) => r.intersectsNode(li));
    const start = closestEl(r.startContainer, "li");
    if (!all.length && start) return [start];
    // only the innermost items that contain the selection edges or are fully inside it
    return all.filter((li) => !all.some((o) => o !== li && li.contains(o) && !r.intersectsNode(li.firstChild)));
  }

  function toggleTaskChecked(li) {
    history.flush();
    const on = !li.classList.contains("checked");
    li.classList.toggle("checked", on);
    li.setAttribute("data-checked", String(on));
    endEdit();
  }

  function insertHr() {
    if (!ensureRich()) return;
    beginEdit();
    const r = selRange(); if (!r) return;
    if (closestEl(r.startContainer, "td,th,pre,li")) { toast("A horizontal line cannot go here."); return; }
    const blk = topBlock(r.startContainer);
    const hr = document.createElement("hr");
    const p = document.createElement("p"); p.innerHTML = "<br>";
    if (blk) {
      const empty = !blk.textContent.replace(/​/g, "").trim() && !blk.querySelector("img");
      if (empty && blk.nodeName === "P") { blk.replaceWith(hr); hr.after(p); }
      else { blk.after(hr); hr.after(p); }
    } else { editor.appendChild(hr); editor.appendChild(p); }
    setCaret(p, 0);
    endEdit();
  }

  /* ------------------------------------------------------------ links */
  function linkDialog() {
    if (!ensureRich()) return;
    const r = stashSelection();
    if (!r) { editor.focus(); placeEnd(); stashSelection(); }
    const a = savedRange && closestEl(savedRange.commonAncestorContainer, "a");
    const text = a ? a.textContent : (savedRange ? savedRange.toString() : "");
    openDialog({
      title: a ? "Edit link" : "Insert link",
      body: `
        <label class="field">Text to display<input name="text" value="${esc(text)}"></label>
        <label class="field">Address (URL or file path)<input name="href" value="${esc(a ? a.getAttribute("href") : "")}" placeholder="https://example.com"></label>
        <label class="field">Title (optional)<input name="title" value="${esc(a ? a.getAttribute("title") || "" : "")}"></label>`,
      buttons: [
        a ? { label: "Remove link", value: "remove", cls: "danger left" } : null,
        { label: "Cancel", value: null },
        { label: a ? "Update" : "Insert", value: "ok", cls: "primary", submit: true },
      ],
      focus: a || !text ? (a ? "href" : "text") : "href",
    }).then((res) => {
      if (!res) return;
      restoreStash();
      history.flush();
      if (res.value === "remove") {
        unwrap(a); endEdit(); return;
      }
      let href = res.fields.href.trim();
      if (!href) return;
      if (/^www\./i.test(href)) href = "https://" + href;
      const label = res.fields.text || href;
      const title = res.fields.title.trim();
      if (a) {
        a.setAttribute("href", href);
        if (title) a.setAttribute("title", title); else a.removeAttribute("title");
        if (a.textContent !== label) a.textContent = label;
        endEdit(); return;
      }
      document.execCommand("insertHTML", false,
        `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</a>`);
      endEdit();
    });
  }

  /* ------------------------------------------------------------ images */
  function imageDialog(existing) {
    if (!ensureRich()) return;
    stashSelection();
    if (!savedRange && !existing) { editor.focus(); placeEnd(); stashSelection(); }
    const img = existing || null;
    openDialog({
      title: img ? "Edit image" : "Insert image",
      body: `
        <div class="inline-input">
          <label class="field">Image location (URL, or path relative to the document)
            <input name="src" value="${esc(img ? img.getAttribute("data-src") || img.getAttribute("src") : "")}" placeholder="images/figure.png"></label>
          <button type="button" class="btn" data-action="browse" style="margin-bottom:12px">Browse…</button>
        </div>
        <label class="field">Alternative text<input name="alt" value="${esc(img ? img.alt : "")}"></label>
        <label class="field">Title (optional)<input name="title" value="${esc(img ? img.title : "")}"></label>`,
      buttons: [{ label: "Cancel", value: null }, { label: img ? "Update" : "Insert", value: "ok", cls: "primary", submit: true }],
      focus: "src",
      actions: {
        browse: async (dlg) => {
          let p, rel;
          if (state.gh) {
            const t = await ghFileDialog({ mode: "open", title: "Choose image from " + state.gh.owner + "/" + state.gh.repo,
              filter: "image", owner: state.gh.owner, repo: state.gh.repo, branch: state.gh.branch,
              dir: ghDirname(state.gh.path), lockRepo: true });
            if (!t) return;
            p = t.path; rel = ghRelative(ghDirname(state.gh.path), t.path);
          } else {
            p = await fileDialog({ mode: "open", title: "Choose image", filter: "image", start: docDir(), stack: true });
            if (!p) return;
            rel = state.path ? relativePath(dirname(state.path), p) : p;
          }
          dlg.querySelector('[name="src"]').value = rel.replace(/ /g, "%20");
          const alt = dlg.querySelector('[name="alt"]');
          if (!alt.value) alt.value = basename(p).replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
        },
      },
    }).then((res) => {
      if (!res) return;
      const src = res.fields.src.trim();
      if (!src) return;
      const shown = resolveImage(src);
      if (img) {
        history.flush();
        img.src = shown;
        if (shown !== src) img.setAttribute("data-src", src); else img.removeAttribute("data-src");
        img.alt = res.fields.alt;
        if (res.fields.title) img.title = res.fields.title; else img.removeAttribute("title");
        endEdit(); return;
      }
      restoreStash();
      history.flush();
      document.execCommand("insertHTML", false,
        `<img src="${esc(shown)}"${shown !== src ? ` data-src="${esc(src)}"` : ""} alt="${esc(res.fields.alt)}"${res.fields.title ? ` title="${esc(res.fields.title)}"` : ""}>`);
      endEdit();
    });
  }

  /* ------------------------------------------------------------ tables */
  function tableDialog() {
    if (!ensureRich()) return;
    stashSelection();
    let pick = { r: 3, c: 3 };
    const cells = Array.from({ length: 80 }, (_, i) => `<span data-r="${Math.floor(i / 10) + 1}" data-c="${(i % 10) + 1}"></span>`).join("");
    openDialog({
      title: "Insert table",
      body: `<div class="grid-pick">${cells}</div>
        <div class="row">
          <label class="field">Columns<input name="cols" type="number" min="1" max="30" value="3"></label>
          <label class="field">Rows (excluding header)<input name="rows" type="number" min="1" max="200" value="2"></label>
        </div>`,
      buttons: [{ label: "Cancel", value: null }, { label: "Insert", value: "ok", cls: "primary", submit: true }],
      focus: "cols",
      onOpen: (dlg) => {
        const grid = dlg.querySelector(".grid-pick");
        const paint = (r, c) => grid.querySelectorAll("span").forEach((s) => s.classList.toggle("on", +s.dataset.r <= r && +s.dataset.c <= c));
        paint(pick.r, pick.c);
        grid.addEventListener("mouseover", (e) => {
          const s = e.target.closest("span"); if (!s) return;
          pick = { r: +s.dataset.r, c: +s.dataset.c }; paint(pick.r, pick.c);
          dlg.querySelector('[name="cols"]').value = pick.c;
          dlg.querySelector('[name="rows"]').value = Math.max(1, pick.r - 1);
        });
        grid.addEventListener("click", () => dlg.querySelector("form").requestSubmit());
      },
    }).then((res) => {
      if (!res) return;
      const cols = Math.max(1, Math.min(30, parseInt(res.fields.cols, 10) || 3));
      const rows = Math.max(1, Math.min(200, parseInt(res.fields.rows, 10) || 2));
      restoreStash();
      history.flush();
      const r = selRange();
      if (r && closestEl(r.startContainer, "td,th,pre,li")) { toast("A table cannot go here."); return; }
      let html = "<table><thead><tr>";
      for (let c = 0; c < cols; c++) html += `<th>Header ${c + 1}</th>`;
      html += "</tr></thead><tbody>";
      for (let i = 0; i < rows; i++) { html += "<tr>"; for (let c = 0; c < cols; c++) html += "<td><br></td>"; html += "</tr>"; }
      html += "</tbody></table>";
      const table = document.createElement("div"); table.innerHTML = html;
      const t = table.firstChild;
      const blk = r ? topBlock(r.startContainer) : null;
      if (blk) {
        const empty = blk.nodeName === "P" && !blk.textContent.replace(/​/g, "").trim();
        if (empty) blk.replaceWith(t); else blk.after(t);
      } else editor.appendChild(t);
      if (!t.nextElementSibling) { const p = document.createElement("p"); p.innerHTML = "<br>"; t.after(p); }
      const th = t.querySelector("th");
      const sr = document.createRange(); sr.selectNodeContents(th);
      const s = getSelection(); s.removeAllRanges(); s.addRange(sr);
      endEdit();
    });
  }

  function currentCell() {
    const r = selRange();
    return r ? closestEl(r.startContainer, "td,th") : null;
  }
  function cellIndex(cell) { return Array.prototype.indexOf.call(cell.parentNode.children, cell); }
  function tableOps(op) {
    if (!ensureRich()) return;
    const cell = currentCell();
    if (!cell) { toast("Place the cursor inside a table first."); return; }
    beginEdit();
    const row = cell.parentNode, table = cell.closest("table"), col = cellIndex(cell);
    const allRows = $$("tr", table);
    const newCell = (tag) => { const c = document.createElement(tag); c.innerHTML = "<br>"; return c; };
    const focusCell = (c) => { if (!c) return; const r = document.createRange(); r.selectNodeContents(c); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); };
    const ncols = row.children.length;
    switch (op) {
      case "row-above":
      case "row-below": {
        const inHead = row.parentNode.nodeName === "THEAD";
        const tr = document.createElement("tr");
        for (let i = 0; i < ncols; i++) tr.appendChild(newCell("td"));
        if (inHead) {
          let body = table.tBodies[0]; if (!body) body = table.createTBody();
          body.insertBefore(tr, body.firstChild);
          if (op === "row-above") toast("The header row stays at the top; a row was added below it.");
        } else if (op === "row-above") row.before(tr); else row.after(tr);
        focusCell(tr.children[col]); break;
      }
      case "col-left":
      case "col-right":
        allRows.forEach((tr) => {
          const ref = tr.children[col];
          const c = newCell(tr.parentNode.nodeName === "THEAD" ? "th" : "td");
          if (ref && ref.style.textAlign) c.style.textAlign = ref.style.textAlign;
          if (!ref) tr.appendChild(c); else if (op === "col-left") ref.before(c); else ref.after(c);
        });
        focusCell(row.children[op === "col-left" ? col : col + 1]); break;
      case "del-row":
        if (row.parentNode.nodeName === "THEAD") {
          const next = table.tBodies[0] && table.tBodies[0].rows[0];
          if (!next) { table.remove(); break; }
          $$("td", next).forEach((td) => retag(td, "th"));
          row.parentNode.appendChild(next); row.remove(); focusCell(next.children[col]);
        } else {
          const target = row.nextElementSibling || row.previousElementSibling;
          row.remove();
          focusCell(target ? target.children[col] : table.tHead && table.tHead.rows[0].children[col]);
        }
        break;
      case "del-col":
        if (ncols <= 1) { table.remove(); break; }
        allRows.forEach((tr) => { if (tr.children[col]) tr.children[col].remove(); });
        focusCell(row.children[Math.min(col, row.children.length - 1)]); break;
      case "del-table": {
        const p = document.createElement("p"); p.innerHTML = "<br>";
        table.replaceWith(p); setCaret(p, 0); break;
      }
      case "align-left": case "align-center": case "align-right": case "align-none": {
        const a = op.slice(6);
        allRows.forEach((tr) => { const c = tr.children[col]; if (c) c.style.textAlign = a === "none" ? "" : a; if (c && !c.getAttribute("style")) c.removeAttribute("style"); });
        break;
      }
    }
    endEdit();
  }

  function moveCell(forward) {
    const cell = currentCell(); if (!cell) return false;
    const table = cell.closest("table");
    const cells = $$("th,td", table);
    let i = cells.indexOf(cell) + (forward ? 1 : -1);
    if (i >= cells.length) { tableOps("row-below"); return true; }
    if (i < 0) return true;
    const r = document.createRange(); r.selectNodeContents(cells[i]);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    return true;
  }

  /* ================================================================== */
  /* Clipboard                                                           */
  /* ================================================================== */
  function fragmentToMarkdown(frag) {
    const div = document.createElement("div");
    div.appendChild(frag);
    return MD.serialize(div).replace(/\n$/, "");
  }

  function looksLikeMarkdown(t) {
    return /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\|.*\|)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|`[^`]+`/.test(t);
  }

  function htmlForInsertion(md) {
    let html = renderMarkdown(md);
    // a single paragraph pastes inline
    const m = /^<p>([\s\S]*)<\/p>$/.exec(html.trim());
    if (m && m[1].indexOf("<p>") < 0) html = m[1];
    return html;
  }

  function pasteContent(html, text, plain) {
    if (!ensureRich()) return;
    beginEdit();
    const r = selRange();
    const inPre = r && closestEl(r.startContainer, "pre");
    if (plain || inPre || (!html && text && !looksLikeMarkdown(text))) {
      document.execCommand("insertText", false, text || "");
      endEdit(); return;
    }
    let md;
    if (html) {
      const doc = new DOMParser().parseFromString(html, "text/html");
      $$("script,style,meta,link,title,noscript,iframe,object", doc).forEach((e) => e.remove());
      // other apps mark ordinary text black on white; keep only real colors
      $$("[style*=color], font[color], [style*=background]", doc).forEach((e) => {
        const c = MD.hexColor((e.style && e.style.color) || e.getAttribute("color") || "");
        if (!c || c === "#000000" || c === "black") { if (e.style) e.style.color = ""; e.removeAttribute("color"); }
        const bgc = MD.hexColor((e.style && e.style.backgroundColor) || "");
        if (e.style && (!bgc || bgc === "#ffffff" || bgc === "white")) e.style.backgroundColor = "";
      });
      md = MD.serialize(doc.body);
    } else md = text;
    const inCell = r && closestEl(r.startContainer, "td,th");
    let out = htmlForInsertion(md);
    if (inCell) out = MD.parseInline(md.replace(/\n+/g, " "), { resolveImage });
    document.execCommand("insertHTML", false, out);
    endEdit();
  }

  let plainPasteNext = false;
  editor.addEventListener("paste", (e) => {
    e.preventDefault();
    const cd = e.clipboardData;
    if (!cd) return;
    if (cd.files && cd.files.length && !cd.getData("text/plain")) {
      toast("Pasting image files is not supported. Save the image next to the document and use Insert > Image.");
      return;
    }
    const plain = plainPasteNext; plainPasteNext = false;
    pasteContent(cd.getData("text/html"), cd.getData("text/plain"), plain);
  });

  function onCopy(e, cut) {
    const r = selRange();
    if (!r || r.collapsed) return;
    e.preventDefault();
    const frag = r.cloneContents();
    const holder = document.createElement("div");
    holder.appendChild(frag.cloneNode(true));
    // wrap inline-only selections within special parents to keep their meaning
    const anc = closestEl(r.commonAncestorContainer, "pre");
    let md;
    if (anc) md = r.toString();
    else md = fragmentToMarkdown(frag);
    e.clipboardData.setData("text/plain", md);
    e.clipboardData.setData("text/html", holder.innerHTML.replace(/ data-src="[^"]*"/g, ""));
    if (cut) { beginEdit(); document.execCommand("delete"); endEdit(); }
  }
  editor.addEventListener("copy", (e) => onCopy(e, false));
  editor.addEventListener("cut", (e) => onCopy(e, true));

  async function menuPaste(plain) {
    if (state.mode === "source") {
      try { const t = await navigator.clipboard.readText(); source.focus(); document.execCommand("insertText", false, t); }
      catch (e) { toast("Your browser blocked clipboard access. Use " + keyLabel("Mod+V") + " instead.", true); }
      return;
    }
    restoreStash();
    try {
      if (!plain && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const it of items) {
          if (it.types.includes("text/html")) {
            const html = await (await it.getType("text/html")).text();
            const text = it.types.includes("text/plain") ? await (await it.getType("text/plain")).text() : "";
            pasteContent(html, text, false); return;
          }
          if (it.types.includes("text/plain")) {
            pasteContent("", await (await it.getType("text/plain")).text(), false); return;
          }
        }
        return;
      }
      pasteContent("", await navigator.clipboard.readText(), plain);
    } catch (e) {
      toast("Your browser blocked clipboard access. Use " + keyLabel(plain ? "Mod+Shift+V" : "Mod+V") + " instead.", true);
    }
  }

  function clipboardExec(cmd) {
    if (state.mode !== "source") restoreStash(); else source.focus();
    if (!document.execCommand(cmd)) toast("Use " + keyLabel(cmd === "copy" ? "Mod+C" : "Mod+X") + " to " + cmd + ".");
  }

  async function copyAsMarkdown() {
    const md = getMarkdown();
    try { await navigator.clipboard.writeText(md); toast("Markdown for the whole document copied to the clipboard."); }
    catch (e) { toast("Clipboard access was blocked by the browser.", true); }
  }

  async function copyAsHtml() {
    const html = window.MDEquation ? MDEquation.renderForExport(MD.parse(getMarkdown())).html : MD.parse(getMarkdown());
    try {
      if (window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([html], { type: "text/plain" }) })]);
      } else await navigator.clipboard.writeText(html);
      toast("HTML for the whole document copied to the clipboard.");
    } catch (e) { toast("Clipboard access was blocked by the browser.", true); }
  }

  /* ================================================================== */
  /* Typing behaviour: markdown shortcuts, Enter, Tab, Backspace         */
  /* ================================================================== */
  function textBeforeCaretInBlock(block) {
    const s = getSelection();
    const r = document.createRange();
    r.setStart(block, 0);
    r.setEnd(s.anchorNode, s.anchorOffset);
    return r.toString().replace(/ /g, " ").replace(/​/g, "");
  }

  function deleteBlockPrefix(block) {
    const s = getSelection();
    const r = document.createRange();
    r.setStart(block, 0);
    r.setEnd(s.anchorNode, s.anchorOffset);
    r.deleteContents();
    if (!block.textContent && !block.querySelector("br,img")) block.appendChild(document.createElement("br"));
    setCaret(block, 0);
  }

  // Turn a paragraph into a list item, joining a list of the same kind right before it
  function blockToList(block, tag) {
    const li = document.createElement("li");
    while (block.firstChild) li.appendChild(block.firstChild);
    if (!li.textContent.replace(/\u200b/g, "") && !li.querySelector("img,br")) li.appendChild(document.createElement("br"));
    let list;
    const prev = block.previousElementSibling;
    if (prev && prev.nodeName === tag.toUpperCase()) { list = prev; list.appendChild(li); block.remove(); }
    else { list = document.createElement(tag); list.appendChild(li); block.replaceWith(list); }
    setCaret(li, 0);
    return { list, li };
  }

  function handleBlockShortcut() {
    const s = getSelection();
    if (!s.isCollapsed || !s.anchorNode) return false;
    const block = currentBlock(s.anchorNode);
    if (!block || closestEl(s.anchorNode, "pre,code,td,th")) return false;
    const before = textBeforeCaretInBlock(block);
    let m;
    if (block.nodeName === "LI") {
      if ((m = /^\[( |x|X)?\] $/.exec(before)) && block.parentNode.nodeName === "UL") {
        deleteBlockPrefix(block);
        block.classList.add("task");
        const on = !!m[1] && m[1] !== " ";
        block.classList.toggle("checked", on);
        block.setAttribute("data-checked", String(on));
        return true;
      }
      return false;
    }
    if (!/^(P|DIV)$/.test(block.nodeName)) return false;
    if ((m = /^(#{1,6}) $/.exec(before))) {
      deleteBlockPrefix(block); document.execCommand("formatBlock", false, "<h" + m[1].length + ">"); return true;
    }
    if ((m = /^[-*+] (\[( |x|X)?\] )?$/.exec(before))) {
      deleteBlockPrefix(block);
      const { li } = blockToList(block, "ul");
      if (m[1]) { li.classList.add("task"); const on = !!m[2] && m[2] !== " "; li.classList.toggle("checked", on); li.setAttribute("data-checked", String(on)); }
      return true;
    }
    if ((m = /^(\d{1,9})[.)] $/.exec(before))) {
      deleteBlockPrefix(block);
      const { list } = blockToList(block, "ol");
      if (m[1] !== "1" && list.children.length === 1) list.setAttribute("start", String(parseInt(m[1], 10)));
      return true;
    }
    if (/^> $/.test(before) && !closestEl(block, "blockquote")) {
      deleteBlockPrefix(block);
      const bq = document.createElement("blockquote");
      block.before(bq); bq.appendChild(block); setCaret(block, 0);
      return true;
    }
    return false;
  }

  function handleInlineShortcut(ch) {
    const s = getSelection();
    if (!s.isCollapsed) return false;
    const node = s.anchorNode;
    if (!node || node.nodeType !== 3 || closestEl(node, "pre,code")) return false;
    const off = s.anchorOffset;
    const before = node.data.slice(0, off);
    if (ch === "$") {
      const mm = /(^|[^\\$])\$([^\s$](?:[^$]*?[^\s\\$])?)\$$/.exec(before.replace(/\u00a0/g, " "));
      if (!mm || !mm[2].replace(/\u200b/g, "").trim()) return false;
      const startAt = mm.index + mm[1].length;
      const r = document.createRange();
      r.setStart(node, startAt); r.setEnd(node, off);
      r.deleteContents();
      placeInlineMath(r, mm[2].replace(/\u200b/g, ""), false);
      return true;
    }
    let m, tag, inner, start;
    const tryRe = (re, t, group) => {
      const mm = re.exec(before);
      if (!mm) return false;
      tag = t; inner = mm[group]; start = mm.index + (mm[1] && group > 1 && !/^[*_~`]/.test(mm[1]) ? mm[1].length : 0);
      return true;
    };
    if (ch === "`") { if (!tryRe(/`([^`​]+)`$/, "code", 1)) return false; start = before.lastIndexOf("`", before.length - 2); }
    else if (ch === "~") { if (!tryRe(/~~(?=\S)([^~]*?\S)~~$/, "del", 1)) return false; m = /~~(?=\S)([^~]*?\S)~~$/.exec(before); start = m.index; }
    else if (ch === "*" || ch === "_") {
      const d = ch === "*" ? "\\*" : "_";
      const strong = new RegExp("(" + d + d + ")(?=[^\\s" + d + "])([^" + d + "]*?[^\\s" + d + "])" + d + d + "$");
      const em = new RegExp("(^|[^" + d + "\\w])" + d + "(?=[^\\s" + d + "])([^" + d + "]*?[^\\s" + d + "])" + d + "$");
      if ((m = strong.exec(before))) { tag = "strong"; inner = m[2]; start = m.index; }
      else if ((m = em.exec(before))) {
        if (ch === "_" && /\w$/.test(before.slice(0, -1)) && /\w/.test(m[2].slice(-1)) && /\w/.test(before[m.index] || "")) return false;
        tag = "em"; inner = m[2]; start = m.index + m[1].length;
      } else return false;
    } else return false;
    const r = document.createRange();
    r.setStart(node, start); r.setEnd(node, off);
    r.deleteContents();
    const el = document.createElement(tag);
    el.textContent = inner;
    r.insertNode(el);
    const zw = document.createTextNode("​");
    el.after(zw);
    setCaret(zw, 1);
    return true;
  }

  editor.addEventListener("beforeinput", (e) => {
    if (e.inputType === "historyUndo") { e.preventDefault(); history.undo(); }
    else if (e.inputType === "historyRedo") { e.preventDefault(); history.redo(); }
  });

  editor.addEventListener("input", (e) => {
    let changed = false;
    if (e.inputType === "insertText" && e.data) {
      const ch = e.data.slice(-1);
      if (ch === " ") changed = handleBlockShortcut();
      else if ("`*_~$".indexOf(ch) >= 0) changed = handleInlineShortcut(ch);
    }
    if (changed) { history.record(); }
    else history.recordSoon();
    if (!editor.firstChild) editor.innerHTML = "<p><br></p>";
    scheduleUpdate();
  });

  // Text of a node or fragment, counting <br> as a newline
  function textWithBr(n) {
    let out = "";
    (function walk(x) {
      for (let c = x.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) out += c.nodeValue;
        else if (c.nodeName === "BR") out += "\n";
        else if (c.nodeType === 1) walk(c);
      }
    })(n);
    return out.replace(/\u200b/g, "");
  }

  // Enter inside a code block: insert a newline, or leave the block on an empty last line
  function preNewline(pre, allowExit) {
    const s = getSelection();
    const r = s.getRangeAt(0);
    if (!r.collapsed) r.deleteContents();
    const before = document.createRange();
    before.setStart(pre, 0); before.setEnd(r.startContainer, r.startOffset);
    const head = textWithBr(before.cloneContents());
    const full = textWithBr(pre);
    const tail = full.slice(head.length);
    let code = pre.querySelector("code");
    if (!code) { code = document.createElement("code"); pre.textContent = ""; pre.appendChild(code); }
    if (allowExit && /^\n?$/.test(tail) && (head === "" || /\n$/.test(head))) {
      code.textContent = head.replace(/\n+$/, "");
      if (!code.textContent) { const p = document.createElement("p"); p.innerHTML = "<br>"; pre.replaceWith(p); setCaret(p, 0); return; }
      insertParagraphAfter(pre);
      return;
    }
    let text = head + "\n" + tail;
    // a trailing newline is not rendered, so keep a sentinel newline after the caret
    if (!tail) text += "\n";
    code.textContent = text;
    setCaret(code.firstChild, head.length + 1);
  }

  function insertParagraphAfter(el) {
    const p = document.createElement("p"); p.innerHTML = "<br>";
    el.after(p); setCaret(p, 0); return p;
  }

  editor.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const s = getSelection();
    const node = s.anchorNode;
    const mod = isMac ? e.metaKey : e.ctrlKey;

    if (e.key === "Enter" && !e.shiftKey && !mod && !e.altKey && selectedMath()) {
      e.preventDefault();
      equationDialog(selectedMath());
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !mod && !e.altKey) {
      const pre = closestEl(node, "pre");
      if (pre) {
        e.preventDefault();
        history.flush();
        preNewline(pre, true);
        endEdit();
        return;
      }
      const blk = currentBlock(node);
      if (blk && /^(P|DIV)$/.test(blk.nodeName) && s.isCollapsed) {
        const txt = blk.textContent.replace(/​/g, "").replace(/ /g, " ").trim();
        let m;
        if (txt === "$$" && !closestEl(blk, "td,th")) {
          e.preventDefault(); history.flush();
          blk.innerHTML = "<br>"; setCaret(blk, 0);
          stashSelection();
          equationDialog(null, true);
          return;
        }
        if ((m = /^(```|~~~)\s*([^`\s]*)$/.exec(txt)) && !closestEl(blk, "li,td,th")) {
          e.preventDefault(); history.flush();
          const pre2 = document.createElement("pre"); const code = document.createElement("code");
          code.textContent = "\u200b";
          if (m[2]) { pre2.setAttribute("data-lang", m[2]); code.className = "language-" + m[2]; }
          pre2.appendChild(code); blk.replaceWith(pre2); setCaret(code.firstChild, 1);
          endEdit(); return;
        }
        if (/^(-{3,}|\*{3,}|_{3,})$/.test(txt) && blk.parentNode === editor) {
          e.preventDefault(); history.flush();
          const hr = document.createElement("hr"); blk.replaceWith(hr); insertParagraphAfter(hr);
          endEdit(); return;
        }
      }
      // Enter in an empty blockquote paragraph leaves the quote
      const bq = closestEl(node, "blockquote");
      if (bq && blk && blk !== bq && !blk.textContent.replace(/​/g, "").trim() && !closestEl(node, "li") && blk === bq.lastElementChild) {
        e.preventDefault(); history.flush();
        blk.remove(); insertParagraphAfter(bq);
        endEdit(); return;
      }
      // Enter in table cell: new line within cell is not valid markdown; move to next row instead
      const cell = closestEl(node, "td,th");
      if (cell) {
        e.preventDefault();
        const row = cell.parentNode;
        const col = cellIndex(cell);
        let next = row.nextElementSibling;
        if (!next && row.parentNode.nodeName === "THEAD") next = cell.closest("table").tBodies[0] && cell.closest("table").tBodies[0].rows[0];
        if (!next) { tableOps("row-below"); return; }
        const r = document.createRange(); r.selectNodeContents(next.children[col]); r.collapse(false);
        s.removeAllRanges(); s.addRange(r);
        return;
      }
      history.flush();
      setTimeout(() => history.record(), 0);
    }

    if (e.key === "Enter" && e.shiftKey && !mod) {
      if (closestEl(node, "td,th")) { e.preventDefault(); return; }
      const preS = closestEl(node, "pre");
      if (preS) { e.preventDefault(); history.flush(); preNewline(preS, false); endEdit(); return; }
    }

    if (e.key === "Enter" && mod) {
      // Ctrl/Cmd+Enter: escape the current block (code, quote, table) to a new paragraph below
      const blk = closestEl(node, "pre,table,blockquote");
      if (blk) {
        e.preventDefault(); history.flush();
        let top = blk; while (top.parentNode !== editor && top.parentNode) top = top.parentNode;
        insertParagraphAfter(top); endEdit(); return;
      }
    }

    if (e.key === "Tab" && !mod && !e.altKey) {
      if (closestEl(node, "td,th")) { e.preventDefault(); moveCell(!e.shiftKey); return; }
      if (closestEl(node, "pre")) {
        e.preventDefault();
        if (!e.shiftKey) { history.flush(); document.execCommand("insertText", false, "    "); history.record(); }
        return;
      }
      if (closestEl(node, "li")) { e.preventDefault(); exec(e.shiftKey ? "outdent" : "indent"); return; }
      e.preventDefault();
      return;
    }

    if (e.key === "Backspace" && s.isCollapsed && !mod) {
      const blk = currentBlock(node);
      if (blk && /^(H[1-6]|PRE)$/.test(blk.nodeName)) {
        const r = document.createRange(); r.setStart(blk, 0); r.setEnd(s.anchorNode, s.anchorOffset);
        if (r.toString().replace(/​/g, "") === "") {
          e.preventDefault(); history.flush();
          if (blk.nodeName === "PRE") { const f = codeBlockToParagraphs(blk); if (f) setCaret(f, 0); }
          else document.execCommand("formatBlock", false, "<p>");
          endEdit(); return;
        }
      }
      const li = closestEl(node, "li.task");
      if (li) {
        const r = document.createRange(); r.setStart(li, 0); r.setEnd(s.anchorNode, s.anchorOffset);
        if (r.toString().replace(/​/g, "") === "") {
          e.preventDefault(); history.flush();
          li.classList.remove("task", "checked"); li.removeAttribute("data-checked");
          endEdit(); return;
        }
      }
      const bq = closestEl(node, "blockquote");
      if (bq && blk && blk.parentNode === bq && blk === bq.firstElementChild) {
        const r = document.createRange(); r.setStart(blk, 0); r.setEnd(s.anchorNode, s.anchorOffset);
        if (r.toString().replace(/​/g, "") === "") { e.preventDefault(); toggleQuote(); return; }
      }
    }

    if (e.key === "ArrowRight" && s.isCollapsed && node && node.nodeType === 3) {
      // allow the caret to leave an inline code span at the end of a line
      const code = closestEl(node, "code");
      if (code && !closestEl(code, "pre") && s.anchorOffset === node.length && !code.nextSibling && node === code.lastChild) {
        e.preventDefault();
        const zw = document.createTextNode("​"); code.after(zw); setCaret(zw, 1);
      }
    }
  });

  editor.addEventListener("click", (e) => {
    const li = e.target.closest && e.target.closest("li.task");
    if (li && editor.contains(li) && e.target === li) {
      const rect = li.getBoundingClientRect();
      if (e.clientX < rect.left + 2) { e.preventDefault(); toggleTaskChecked(li); return; }
    }
    const a = e.target.closest && e.target.closest("a");
    if (a && editor.contains(a) && (isMac ? e.metaKey : e.ctrlKey)) {
      e.preventDefault();
      const href = a.getAttribute("href") || "";
      const ghm = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/blob\/.+\.(md|markdown)(#.*)?$/i.exec(href);
      if (ghm && e.shiftKey) openGitHubUrl(href);
      else if (/^(https?|mailto|ftp):/i.test(href)) window.open(href, "_blank", "noopener");
      else if (href.startsWith("#")) {
        const id = href.slice(1).toLowerCase();
        const h = $$("h1,h2,h3,h4,h5,h6", editor).find((x) => slug(x.textContent) === id);
        if (h) h.scrollIntoView({ behavior: "smooth" });
      } else if (/\.(md|markdown|txt)$/i.test(href.split("#")[0])) {
        let p = decodeURI(href.split("#")[0]);
        if (state.gh) {
          const g = state.gh;
          openGitHub({ owner: g.owner, repo: g.repo, branch: g.branch, path: p.startsWith("/") ? ghJoin("", p) : ghJoin(ghDirname(g.path), p) });
          return;
        }
        if (!isAbs(p)) p = joinPath(docDir(), p);
        openPath(p);
      }
    }
    $$("img.selected", editor).forEach((i) => i.classList.remove("selected"));
    if (e.target.nodeName === "IMG") e.target.classList.add("selected");
    const math = e.target.closest && e.target.closest(".math[data-tex], .math-display[data-tex]");
    if (math && editor.contains(math)) selectMath(math);
  });
  editor.addEventListener("dblclick", (e) => {
    if (e.target.nodeName === "IMG") { imageDialog(e.target); return; }
    const math = e.target.closest && e.target.closest(".math[data-tex], .math-display[data-tex]");
    if (math && editor.contains(math)) { e.preventDefault(); equationDialog(math); }
  });
  editor.addEventListener("mouseover", (e) => {
    const a = e.target.closest && e.target.closest("a");
    if (a) a.title = a.getAttribute("title") || ((a.getAttribute("href") || "") + "  (" + keyLabel("Mod+") + "click to open)");
  });
  editor.addEventListener("drop", (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      toast("Dropping files is not supported. Use File > Open or Insert > Image.");
    }
  });

  function slug(t) { return t.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-"); }

  document.addEventListener("selectionchange", () => {
    if (document.activeElement === editor) { updateToolbarState(); }
  });

  /* ================================================================== */
  /* Source pane                                                         */
  /* ================================================================== */
  let sourceTimer;
  source.addEventListener("input", () => {
    if (state.mode === "split") {
      clearTimeout(sourceTimer);
      sourceTimer = setTimeout(() => {
        const scroll = $("#rich-pane").scrollTop;
        setEditorHtml(renderMarkdown(source.value));
        $("#rich-pane").scrollTop = scroll;
        history.record();
        refreshAll("source");
      }, 250);
    } else scheduleUpdate("source");
  });
  source.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const start = source.selectionStart, end = source.selectionEnd, v = source.value;
      if (start === end && !e.shiftKey) { document.execCommand("insertText", false, "    "); return; }
      const ls = v.lastIndexOf("\n", start - 1) + 1;
      const block = v.slice(ls, end);
      const changed = e.shiftKey ? block.replace(/^( {1,4}|\t)/gm, "") : block.replace(/^/gm, "    ");
      source.setSelectionRange(ls, end);
      document.execCommand("insertText", false, changed);
      source.setSelectionRange(ls, ls + changed.length);
    }
  });

  function setMode(mode) {
    if (mode === state.mode) return;
    const prev = state.mode;
    if (prev === "source") {
      setEditorHtml(renderMarkdown(source.value));
      history.reset();
    } else {
      history.flush();
      source.value = MD.serialize(editor);
    }
    state.mode = mode;
    document.body.classList.remove("mode-rich", "mode-source", "mode-split");
    document.body.classList.add("mode-" + mode);
    $("#rich-pane").hidden = mode === "source";
    $("#source-pane").hidden = mode === "rich";
    $("#toolbar").classList.toggle("source-mode", mode === "source");
    refreshAll();
    if (mode === "source") source.focus(); else editor.focus();
  }

  /* ================================================================== */
  /* Find & replace                                                      */
  /* ================================================================== */
  const find = { matches: [], index: -1 };
  const hasHighlight = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight !== "undefined";

  function openFind(replace) {
    $("#findbar").hidden = false;
    $("#replace-row").hidden = !replace;
    const input = $("#find-input");
    let sel = "";
    if (state.mode === "source") sel = source.value.slice(source.selectionStart, source.selectionEnd);
    else { const r = selRange(); if (r) sel = r.toString(); }
    if (sel && sel.indexOf("\n") < 0 && sel.length < 200) input.value = sel;
    stashSelection();
    input.focus(); input.select();
    runFind(false);
  }
  function closeFind() {
    $("#findbar").hidden = true;
    clearHighlights();
    find.matches = []; find.index = -1;
    if (state.mode === "source") source.focus(); else { restoreStash(); }
  }
  function clearHighlights() { if (hasHighlight) { CSS.highlights.delete("find-all"); CSS.highlights.delete("find-current"); } }

  function findRegex() {
    const q = $("#find-input").value;
    if (!q) return null;
    let pat = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if ($("#find-word").checked) pat = "(?<![\\p{L}\\p{N}_])" + pat + "(?![\\p{L}\\p{N}_])";
    return new RegExp(pat, "gu" + ($("#find-case").checked ? "" : "i"));
  }

  function textIndex() {
    const nodes = [], walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let text = "", n;
    while ((n = walker.nextNode())) {
      if (n.parentElement && n.parentElement.closest("[data-tex]")) continue; // TeX is edited in the equation editor
      nodes.push({ node: n, start: text.length }); text += n.data;
    }
    return { nodes, text };
  }
  function posToPoint(idx, pos) {
    const nodes = idx.nodes;
    let lo = 0, hi = nodes.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (nodes[mid].start <= pos) lo = mid; else hi = mid - 1; }
    const e = nodes[lo];
    return { node: e.node, offset: Math.min(pos - e.start, e.node.length) };
  }

  function runFind(keepIndex) {
    const re = findRegex();
    find.matches = [];
    if (!re) { $("#find-count").textContent = ""; clearHighlights(); return; }
    if (state.mode === "source") {
      let m; const v = source.value;
      while ((m = re.exec(v))) { if (!m[0].length) { re.lastIndex++; continue; } find.matches.push({ start: m.index, end: m.index + m[0].length }); }
    } else {
      const idx = textIndex(); let m;
      while ((m = re.exec(idx.text))) {
        if (!m[0].length) { re.lastIndex++; continue; }
        const a = posToPoint(idx, m.index), b = posToPoint(idx, m.index + m[0].length);
        const r = document.createRange(); r.setStart(a.node, a.offset); r.setEnd(b.node, b.offset);
        find.matches.push({ range: r });
      }
      if (hasHighlight) CSS.highlights.set("find-all", new Highlight(...find.matches.map((x) => x.range)));
    }
    if (!keepIndex) {
      // first match after the stashed caret
      find.index = find.matches.length ? 0 : -1;
      if (state.mode !== "source" && savedRange) {
        const i = find.matches.findIndex((x) => x.range.compareBoundaryPoints(Range.START_TO_START, savedRange) >= 0);
        if (i >= 0) find.index = i;
      }
    } else if (find.index >= find.matches.length) find.index = find.matches.length - 1;
    showMatch(false);
  }

  function showMatch(select) {
    const n = find.matches.length;
    $("#find-count").textContent = n ? `${find.index + 1} of ${n}` : ($("#find-input").value ? "No results" : "");
    if (!n || find.index < 0) { if (hasHighlight) CSS.highlights.delete("find-current"); return; }
    const m = find.matches[find.index];
    if (state.mode === "source") {
      if (select) {
        source.focus(); source.setSelectionRange(m.start, m.end);
        const before = source.value.slice(0, m.start).split("\n").length;
        const lh = parseFloat(getComputedStyle(source).lineHeight) || 20;
        source.scrollTop = Math.max(0, before * lh - source.clientHeight / 2);
      }
      return;
    }
    if (hasHighlight) CSS.highlights.set("find-current", new Highlight(m.range));
    const rect = m.range.getBoundingClientRect();
    const pane = $("#rich-pane"), pr = pane.getBoundingClientRect();
    if (rect.top < pr.top + 40 || rect.bottom > pr.bottom - 40) pane.scrollTop += rect.top - pr.top - pr.height / 2;
    savedRange = m.range.cloneRange();
    if (select || !hasHighlight) { const s = getSelection(); s.removeAllRanges(); s.addRange(m.range); }
  }

  function findStep(dir) {
    if ($("#findbar").hidden) { openFind(false); return; }
    if (!find.matches.length) runFind(false);
    if (!find.matches.length) return;
    find.index = (find.index + dir + find.matches.length) % find.matches.length;
    showMatch(state.mode === "source");
  }

  function replaceOne() {
    if (!find.matches.length || find.index < 0) { runFind(false); if (!find.matches.length) return; }
    const rep = $("#replace-input").value;
    const m = find.matches[find.index];
    if (state.mode === "source") {
      source.focus(); source.setSelectionRange(m.start, m.end);
      document.execCommand("insertText", false, rep);
    } else {
      history.flush();
      m.range.deleteContents();
      if (rep) m.range.insertNode(document.createTextNode(rep));
      editor.normalize();
      endEdit();
    }
    const keep = find.index;
    runFind(true);
    find.index = Math.min(keep, find.matches.length - 1);
    showMatch(state.mode === "source");
    if (state.mode === "source") $("#replace-input").focus();
  }

  function replaceAll() {
    runFind(false);
    const n = find.matches.length;
    if (!n) return;
    const rep = $("#replace-input").value;
    if (state.mode === "source") {
      const re = findRegex();
      source.focus(); source.select();
      document.execCommand("insertText", false, source.value.replace(re, () => rep));
    } else {
      history.flush();
      for (let i = n - 1; i >= 0; i--) {
        const r = find.matches[i].range;
        r.deleteContents();
        if (rep) r.insertNode(document.createTextNode(rep));
      }
      editor.normalize();
      endEdit();
    }
    runFind(false);
    toast(`Replaced ${n} occurrence${n === 1 ? "" : "s"}.`);
  }

  $("#find-input").addEventListener("input", () => runFind(false));
  $("#find-case").addEventListener("change", () => runFind(false));
  $("#find-word").addEventListener("change", () => runFind(false));
  $("#find-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
    if (e.key === "Escape") { e.preventDefault(); closeFind(); }
  });
  $("#replace-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); if (mod(e)) replaceAll(); else replaceOne(); }
    if (e.key === "Escape") { e.preventDefault(); closeFind(); }
  });
  $("#findbar").addEventListener("click", (e) => {
    const b = e.target.closest("[data-find]"); if (!b) return;
    ({ prev: () => findStep(-1), next: () => findStep(1), close: closeFind, replace: replaceOne, "replace-all": replaceAll })[b.dataset.find]();
  });
  function mod(e) { return isMac ? e.metaKey : e.ctrlKey; }

  /* ================================================================== */
  /* Dialogs                                                             */
  /* ================================================================== */
  const dialogStack = [];
  function openDialog(opts) {
    return new Promise((resolve) => {
      const back = document.createElement("div");
      back.className = "modal-backdrop";
      const btns = (opts.buttons || [{ label: "OK", value: "ok", cls: "primary", submit: true }]).filter(Boolean);
      back.innerHTML = `<form class="modal ${opts.wide ? "wide" : ""}" novalidate>
          <h2>${esc(opts.title || "")}</h2>
          <div class="body">${opts.body || ""}</div>
          <div class="foot">${btns.map((b, i) => `<button type="${b.submit ? "submit" : "button"}" class="btn ${b.cls || ""}" data-i="${i}">${esc(b.label)}</button>`).join("")}</div>
        </form>`;
      $("#modal-root").appendChild(back);
      const form = back.querySelector("form");
      const finish = (val) => {
        back.remove();
        dialogStack.pop();
        document.removeEventListener("keydown", onKey, true);
        resolve(val);
      };
      const collect = (value) => {
        const fields = {};
        $$("input,select,textarea", form).forEach((i) => {
          if (!i.name) return;
          if (i.type === "radio") { if (i.checked) fields[i.name] = i.value; return; }
          fields[i.name] = i.type === "checkbox" ? i.checked : i.value;
        });
        return { value, fields };
      };
      const onKey = (e) => {
        if (dialogStack[dialogStack.length - 1] !== back) return;
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); }
        e.stopPropagation();
      };
      dialogStack.push(back);
      document.addEventListener("keydown", onKey, true);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const b = btns.find((x) => x.submit);
        if (opts.validate) { const err = opts.validate(form); if (err === false) return; }
        finish(b && b.value === null ? null : collect(b ? b.value : "ok"));
      });
      form.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-i]");
        if (b && b.type !== "submit") {
          const def = btns[+b.dataset.i];
          finish(def.value === null ? null : collect(def.value));
          return;
        }
        const act = e.target.closest("[data-action]");
        if (act && opts.actions && opts.actions[act.dataset.action]) { e.preventDefault(); opts.actions[act.dataset.action](form, finish, collect); }
      });
      back.addEventListener("mousedown", (e) => { if (e.target === back && !opts.modal) finish(null); });
      if (opts.onOpen) opts.onOpen(form, finish, collect);
      const f = opts.focus ? form.querySelector(`[name="${opts.focus}"]`) : form.querySelector("input,select,textarea") || form.querySelector(".btn.primary");
      setTimeout(() => { if (f) { f.focus(); if (f.select && f.value) f.select(); } }, 0);
    });
  }

  function confirmDialog(title, message, buttons) {
    return openDialog({ title, body: `<p>${message}</p>`, buttons, modal: true }).then((r) => (r ? r.value : null));
  }

  function promptDialog(title, label, value) {
    return openDialog({
      title, body: `<label class="field">${esc(label)}<input name="v" value="${esc(value || "")}"></label>`,
      buttons: [{ label: "Cancel", value: null }, { label: "OK", value: "ok", cls: "primary", submit: true }], focus: "v",
    }).then((r) => (r ? r.fields.v : null));
  }

  function fmtSize(n) {
    if (n == null) return "";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }

  const MD_EXT = [".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".txt"];
  const IMG_EXT = [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp", ".avif", ".ico"];
  const HTML_EXT = [".html", ".htm"];

  function fileDialog(opts) {
    // opts: { mode: 'open'|'save', title, filter: 'md'|'image'|'html', start, name }
    let cwd = opts.start || state.cwd;
    let showAll = false, hidden = false, selected = null, current = null;
    const exts = opts.filter === "image" ? IMG_EXT : opts.filter === "html" ? HTML_EXT : MD_EXT;
    const filterLabel = opts.filter === "image" ? "Images" : opts.filter === "html" ? "HTML files" : "Markdown files";
    return openDialog({
      title: opts.title || (opts.mode === "save" ? "Save as" : "Open"),
      wide: true,
      body: `
        <div class="fd-bar">
          <button type="button" class="btn" data-action="up" title="Parent folder">&#8593;</button>
          <button type="button" class="btn" data-action="home" title="Home folder">&#8962;</button>
          <input name="dir" spellcheck="false" aria-label="Folder">
          <button type="button" class="btn" data-action="go">Go</button>
        </div>
        <div class="fd-list" tabindex="0"></div>
        <div class="fd-opts">
          <label><input type="checkbox" name="all"> Show all files (not only ${filterLabel.toLowerCase()})</label>
          <label><input type="checkbox" name="hidden"> Show hidden</label>
          <span class="fd-roots"></span>
        </div>
        ${opts.mode === "save" ? `<label class="field fd-name">File name<input name="name" value="${esc(opts.name || "")}" spellcheck="false"></label>` : ""}`,
      buttons: [{ label: "Cancel", value: null }, { label: opts.mode === "save" ? "Save" : "Open", value: "ok", cls: "primary", submit: true }],
      focus: opts.mode === "save" ? "name" : null,
      modal: true,
      validate: (form) => {
        if (opts.mode === "save") {
          const name = form.querySelector('[name="name"]').value.trim();
          if (!name) return false;
          return true;
        }
        if (!selected) return false;
        if (selected.dir) { load(joinPath(current, selected.name)); return false; }
        return true;
      },
      onOpen: (form, finish) => {
        const list = form.querySelector(".fd-list");
        const dirInput = form.querySelector('[name="dir"]');
        const nameInput = form.querySelector('[name="name"]');
        form.__finish = finish;
        form.__load = load;
        form.querySelector('[name="all"]').addEventListener("change", (e) => { showAll = e.target.checked; load(current); });
        form.querySelector('[name="hidden"]').addEventListener("change", (e) => { hidden = e.target.checked; load(current); });
        dirInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); load(dirInput.value); } });
        list.addEventListener("click", (e) => {
          const row = e.target.closest(".fd-entry"); if (!row) return;
          $$(".fd-entry", list).forEach((x) => x.classList.remove("sel"));
          row.classList.add("sel");
          selected = row.__entry;
          if (nameInput && !selected.dir) nameInput.value = selected.name;
        });
        list.addEventListener("dblclick", (e) => {
          const row = e.target.closest(".fd-entry"); if (!row) return;
          const en = row.__entry;
          if (en.dir) load(joinPath(current, en.name));
          else form.requestSubmit();
        });
        list.addEventListener("keydown", (e) => {
          const rows = $$(".fd-entry", list); if (!rows.length) return;
          let i = rows.findIndex((r) => r.classList.contains("sel"));
          if (e.key === "ArrowDown") i = Math.min(rows.length - 1, i + 1);
          else if (e.key === "ArrowUp") i = Math.max(0, i - 1);
          else if (e.key === "Enter") { e.preventDefault(); if (selected) { if (selected.dir) load(joinPath(current, selected.name)); else form.requestSubmit(); } return; }
          else if (e.key === "Backspace") { e.preventDefault(); form.querySelector('[data-action="up"]').click(); return; }
          else return;
          e.preventDefault(); rows[i].click(); rows[i].scrollIntoView({ block: "nearest" });
        });
        form.__parent = null;
        load(cwd);
      },
      actions: {
        up: (form) => { if (form.__parent) load(form.__parent); },
        home: () => load(state.home),
        go: (form) => load(form.querySelector('[name="dir"]').value),
      },
    }).then((res) => {
      if (!res) return null;
      if (opts.mode === "save") {
        let name = res.fields.name.trim();
        if (!/\.[A-Za-z0-9]+$/.test(name)) name += opts.filter === "html" ? ".html" : ".md";
        return isAbs(name) ? name : joinPath(current, name);
      }
      return selected ? joinPath(current, selected.name) : null;
    });

    async function load(dir) {
      const form = $("#modal-root .modal-backdrop:last-child form");
      if (!form) return;
      const list = form.querySelector(".fd-list");
      try {
        const data = await api("/api/list", { path: dir, hidden });
        current = data.path; selected = null;
        form.__parent = data.parent;
        form.querySelector('[name="dir"]').value = data.path;
        list.innerHTML = "";
        const roots = form.querySelector(".fd-roots");
        roots.innerHTML = (data.roots || []).map((r) => `<button type="button" class="btn" data-root="${esc(r)}">${esc(r)}</button>`).join(" ");
        roots.onclick = (e) => { const b = e.target.closest("[data-root]"); if (b) load(b.dataset.root); };
        const entries = data.entries.filter((en) => en.dir || showAll || exts.includes(en.ext));
        if (!entries.length) list.innerHTML = `<div class="fd-error" style="color:var(--muted)">This folder has no ${showAll ? "files" : filterLabel.toLowerCase()}.</div>`;
        entries.forEach((en) => {
          const row = document.createElement("div");
          row.className = "fd-entry" + (!en.dir && !exts.includes(en.ext) ? " dim" : "");
          row.innerHTML = `<span class="ic">${en.dir ? "📁" : exts === IMG_EXT ? "🖼" : "📄"}</span><span class="nm"></span><span class="sz">${en.dir ? "" : fmtSize(en.size)}</span>`;
          row.querySelector(".nm").textContent = en.name;
          row.__entry = en;
          list.appendChild(row);
        });
      } catch (err) {
        list.innerHTML = `<div class="fd-error">${esc(err.message)}</div>`;
      }
    }
  }

  async function confirmDiscard(action) {
    if (!state.dirty) return true;
    const name = docName();
    const choice = await confirmDialog("Unsaved changes",
      `Do you want to save the changes you made to <b>${esc(name)}</b> before ${action}?`,
      [{ label: "Don't save", value: "discard", cls: "danger left" }, { label: "Cancel", value: null },
        { label: "Save", value: "save", cls: "primary", submit: true }]);
    if (choice === "save") return await save();
    return choice === "discard";
  }

  /* ================================================================== */
  /* File operations                                                     */
  /* ================================================================== */
  async function newDocument() {
    if (!(await confirmDiscard("creating a new document"))) return;
    loadDocument("", null, null);
  }

  async function openFile() {
    if (!(await confirmDiscard("opening another file"))) return;
    const p = await fileDialog({ mode: "open", title: "Open Markdown file", filter: "md", start: localDir() });
    if (p) await openPath(p, true);
  }

  async function openPath(p, skipConfirm) {
    if (p.startsWith("gh:")) { let t; try { t = JSON.parse(p.slice(3)); } catch (e) { return; } return openGitHub(t, skipConfirm); }
    if (!skipConfirm && !(await confirmDiscard("opening another file"))) return;
    try {
      const data = await api("/api/open", { path: p });
      state.recent = data.recent || state.recent;
      loadDocument(data.content, data.path, data.mtime);
      toast("Opened " + basename(data.path));
    } catch (err) { toast(err.message, true); }
  }

  async function save(force) {
    if (state.gh) return commitToGitHub(state.gh, false);
    if (!state.path) return saveAs();
    const md = getMarkdown();
    try {
      const res = await api("/api/save", { path: state.path, content: md, mtime: state.mtime, force: !!force });
      if (res.status === 409 && res.conflict) {
        const c = await confirmDialog("File changed on disk",
          `<b>${esc(basename(state.path))}</b> was modified by another program after it was opened here. Overwrite it with your version?`,
          [{ label: "Cancel", value: null }, { label: "Overwrite", value: "ok", cls: "primary", submit: true }]);
        if (c !== "ok") return false;
        return save(true);
      }
      state.mtime = res.mtime;
      state.recent = res.recent || state.recent;
      state.savedMd = state.mode === "source" ? normalizedMd(md) : md;
      refreshAll();
      $("#st-msg").textContent = "Saved " + new Date().toLocaleTimeString();
      setTimeout(() => { const m = $("#st-msg"); if (m) m.textContent = ""; }, 4000);
      return true;
    } catch (err) { toast("Could not save: " + err.message, true); return false; }
  }

  async function saveAs() {
    const p = await fileDialog({ mode: "save", title: state.gh ? "Save a copy on this computer" : "Save as", filter: "md", start: localDir(), name: docName() });
    if (!p) return false;
    const st = await api("/api/stat", { path: p }).catch(() => ({ missing: true }));
    if (!st.missing) {
      const c = await confirmDialog("Replace file?", `<b>${esc(basename(p))}</b> already exists. Do you want to replace it?`,
        [{ label: "Cancel", value: null }, { label: "Replace", value: "ok", cls: "primary", submit: true }]);
      if (c !== "ok") return false;
    }
    const oldDir = docDir();
    const md = getMarkdown();
    try {
      const res = await api("/api/save", { path: p, content: md, force: true });
      const wasGh = !!state.gh;
      state.gh = null;
      state.path = res.path; state.mtime = res.mtime; state.recent = res.recent || state.recent;
      state.savedMd = state.mode === "source" ? normalizedMd(md) : md;
      if ((wasGh || oldDir !== docDir()) && state.mode !== "source") {
        // re-resolve relative image paths against the new location
        const sel = saveSel(); setEditorHtml(renderMarkdown(md)); restoreSel(sel); history.reset();
      }
      refreshAll();
      toast("Saved as " + basename(res.path));
      return true;
    } catch (err) { toast("Could not save: " + err.message, true); return false; }
  }

  async function reloadFromDisk() {
    if (state.gh) {
      if (!(await confirmDiscard("reloading"))) return;
      return openGitHub(state.gh, true);
    }
    if (!state.path) { toast("This document has not been saved yet."); return; }
    if (!(await confirmDiscard("reloading"))) return;
    await openPath(state.path, true);
  }

  function exportHtmlString() {
    const md = getMarkdown();
    const rendered = window.MDEquation ? MDEquation.renderForExport(MD.parse(md)) : { html: MD.parse(md), css: "" };
    const body = rendered.html;
    const title = docName().replace(/\.[^.]+$/, "");
    const css = `body{max-width:800px;margin:40px auto;padding:0 20px;font:16px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1f2328}
h1,h2{border-bottom:1px solid #e5e7eb;padding-bottom:.25em}h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.4em 0 .6em}
a{color:#2f6fde}code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.875em;background:#f3f4f6;padding:.15em .35em;border-radius:4px}
pre{background:#f3f4f6;padding:14px 16px;border-radius:6px;overflow:auto}pre code{background:none;padding:0}
blockquote{margin:0 0 1em;padding:0 1em;color:#667085;border-left:.25em solid #d0d7de}
table{border-collapse:collapse}th,td{border:1px solid #d0d7de;padding:6px 12px}th{background:#f3f4f6}
img{max-width:100%}hr{border:0;height:2px;background:#e5e7eb}li.task{list-style:none}
li.task::before{content:"☐ ";margin-left:-1.3em}li.task.checked::before{content:"☑ "}
.math-display{display:block;margin:0 0 1em;overflow-x:auto;text-align:center}
${rendered.css}`;
    return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(title)}</title>\n<style>\n${css}\n</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
  }

  async function exportHtml() {
    const base = docName().replace(/\.[^.]+$/, "");
    const p = await fileDialog({ mode: "save", title: "Export as HTML", filter: "html", start: localDir(), name: base + ".html" });
    if (!p) return;
    try {
      const st = await api("/api/stat", { path: p });
      if (!st.missing) {
        const c = await confirmDialog("Replace file?", `<b>${esc(basename(p))}</b> already exists. Replace it?`,
          [{ label: "Cancel", value: null }, { label: "Replace", value: "ok", cls: "primary", submit: true }]);
        if (c !== "ok") return;
      }
      await api("/api/export", { path: p, content: exportHtmlString() });
      toast("Exported " + basename(p));
    } catch (err) { toast("Export failed: " + err.message, true); }
  }

  function downloadCopy() {
    const md = getMarkdown();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    a.download = docName();
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function printDoc() {
    if (state.mode === "source") setEditorHtml(renderMarkdown(source.value));
    window.print();
  }

  /* Tabs of the same mdedit session talk over a BroadcastChannel so that Quit can
     check them for unsaved changes and close them all. */
  const tabId = Math.random().toString(36).slice(2);
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("mdedit-" + location.port) : null;
  if (channel) {
    channel.onmessage = (e) => {
      const m = e.data || {};
      if (m.from === tabId) return;
      if (m.type === "dirty?") channel.postMessage({ type: "dirty!", from: tabId, id: m.id, dirty: state.dirty && !state.stopped, name: docName() });
      else if (m.type === "quit") { state.dirty = false; stopTab(); }
    };
  }

  /* Tell the server which tabs are open, so it can ask whether to stop when the last one closes. */
  function tabSignal(event, beacon) {
    if (state.stopped && event !== "bye") return;
    const body = JSON.stringify({ event, id: tabId, dirty: !!state.dirty });
    if (beacon && navigator.sendBeacon && navigator.sendBeacon("/api/tab", new Blob([body], { type: "application/json" }))) return;
    fetch("/api/tab", { method: "POST", headers: { "Content-Type": "application/json" }, body, credentials: "same-origin", keepalive: true }).catch(() => {});
  }
  let lastSentDirty = null;
  function startTabSignals() {
    tabSignal("hello");
    setInterval(() => tabSignal("ping"), 20000);
    window.addEventListener("pagehide", (e) => { if (!state.stopped) tabSignal(e.persisted ? "freeze" : "bye", true); });
    window.addEventListener("pageshow", (e) => { if (e.persisted) tabSignal("hello"); });
    document.addEventListener("freeze", () => tabSignal("freeze", true));
    document.addEventListener("resume", () => tabSignal("hello"));
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") tabSignal("ping"); });
  }
  function reportDirty() {
    if (lastSentDirty !== state.dirty) { lastSentDirty = state.dirty; tabSignal("ping"); }
  }

  function otherDirtyTabs() {
    return new Promise((resolve) => {
      if (!channel) return resolve([]);
      const id = Math.random().toString(36).slice(2), names = [];
      const onMsg = (e) => { const m = e.data || {}; if (m.type === "dirty!" && m.id === id && m.dirty) names.push(m.name); };
      channel.addEventListener("message", onMsg);
      channel.postMessage({ type: "dirty?", from: tabId, id });
      setTimeout(() => { channel.removeEventListener("message", onMsg); resolve(names); }, 350);
    });
  }

  function stopTab() {
    state.stopped = true;
    clearTimeout(updateTimer);
    closeMenus(true);
    // Browsers let a page close its own tab when the tab was opened by mdedit or a script
    // and has no other pages in its history; otherwise window.close() does nothing.
    try { window.close(); } catch (e) { /* ignore */ }
    setTimeout(() => {
      if (window.closed) return;
      document.title = "mdedit (stopped)";
      document.body.innerHTML = '<div class="stopped"><h1>mdedit has stopped</h1>' +
        "<p>Your browser did not let mdedit close this tab, so close it with " + esc(keyLabel(isMac ? "Mod+W" : "Ctrl+W")) + ".</p>" +
        "<p>Run <code>mdedit</code> again to start a new session.</p></div>";
    }, 150);
  }

  async function quitApp() {
    if (!(await confirmDiscard("quitting"))) return;
    const others = await otherDirtyTabs();
    if (others.length) {
      const c = await confirmDialog("Unsaved changes in other tabs",
        `Other mdedit tabs have unsaved changes: <b>${others.map(esc).join("</b>, <b>")}</b>. Quitting closes them and discards those changes.`,
        [{ label: "Cancel", value: null }, { label: "Quit anyway", value: "ok", cls: "danger", submit: true }]);
      if (c !== "ok") return;
    }
    state.dirty = false;
    if (channel) channel.postMessage({ type: "quit", from: tabId });
    try { await api("/api/quit", {}); } catch (e) { /* already gone */ }
    stopTab();
  }

  async function checkExternalChange() {
    if (state.gh || !state.path || !state.mtime || dialogStack.length) return;
    try {
      const st = await api("/api/stat", { path: state.path });
      if (st.missing || Math.abs(st.mtime - state.mtime) < 1e-3) return;
      if (!state.dirty) {
        const data = await api("/api/open", { path: state.path });
        const sel = state.mode !== "source" ? saveSel() : null;
        loadDocument(data.content, data.path, data.mtime);
        restoreSel(sel);
        toast(basename(state.path) + " changed on disk and was reloaded.");
      } else {
        if (state.warnedMtime === st.mtime) return; // warn once per change
        state.warnedMtime = st.mtime;
        toast(basename(state.path) + " changed on disk. Saving will ask before overwriting it.", true);
      }
    } catch (e) { /* ignore */ }
  }
  window.addEventListener("focus", checkExternalChange);

  /* ================================================================== */
  /* View                                                                */
  /* ================================================================== */
  function applyView() {
    document.documentElement.setAttribute("data-theme", state.theme);
    document.documentElement.style.setProperty("--zoom", String(state.zoom));
    document.body.classList.toggle("wide", state.wide);
    $("#toolbar").hidden = !state.toolbar;
    $("#statusbar").hidden = !state.statusbar;
    $("#outline").hidden = !state.outline;
    updateOutline();
    savePrefs();
    if (typeof rerenderMathSoon === "function") rerenderMathSoon();
  }
  // equation numbers are placed for the width of the page: redraw after it changes
  let mathResizeTimer = null;
  function rerenderMathSoon() {
    clearTimeout(mathResizeTimer);
    mathResizeTimer = setTimeout(() => { if (window.MDEquation && editor.querySelector("[data-tex]")) MDEquation.renderAll(editor); }, 250);
  }
  window.addEventListener("resize", rerenderMathSoon);

  function zoom(delta) {
    state.zoom = delta === 0 ? 1 : Math.max(0.6, Math.min(2.2, Math.round((state.zoom + delta) * 10) / 10));
    applyView();
    $("#st-msg").textContent = "Zoom " + Math.round(state.zoom * 100) + "%";
    setTimeout(() => { const m = $("#st-msg"); if (m) m.textContent = ""; }, 1500);
  }
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => toast("Full screen is not available."));
  }

  /* ================================================================== */
  /* Help                                                                */
  /* ================================================================== */
  function showShortcuts() {
    const groups = {};
    MENUS.forEach((m) => walkItems(m.items, (it) => { if (it.key) (groups[m.label] = groups[m.label] || []).push(it); }));
    const extra = [
      ["Leave code block / quote / table", "Mod+Enter"], ["Next / previous table cell", "Tab / Shift+Tab"],
      ["Indent / outdent list item", "Tab / Shift+Tab"], ["Open link", "Mod+Click"],
    ];
    let html = '<table class="shortcuts">';
    Object.keys(groups).forEach((g) => {
      html += `<tr><th colspan="2">${esc(g)}</th></tr>`;
      groups[g].forEach((it) => { html += `<tr><td>${esc(it.label.replace("…", ""))}</td><td>${esc(keyLabel(it.key))}</td></tr>`; });
    });
    html += '<tr><th colspan="2">Editing</th></tr>';
    extra.forEach(([a, b]) => { html += `<tr><td>${esc(a)}</td><td>${esc(keyLabel(b))}</td></tr>`; });
    html += "</table>";
    openDialog({ title: "Keyboard shortcuts", body: html, wide: true, buttons: [{ label: "Close", value: null, cls: "primary", submit: true }] });
  }

  function showCheatSheet() {
    const rows = [
      ["Heading 1 … 6", "# Heading … ###### Heading"], ["Bold", "**bold**"], ["Italic", "*italic*"],
      ["Strikethrough", "~~deleted~~"], ["Inline code", "`code`"], ["Link", "[text](https://example.com)"],
      ["Image", "![alt text](image.png)"], ["Bulleted list", "- item"], ["Numbered list", "1. item"],
      ["Task list", "- [ ] to do\n- [x] done"], ["Block quote", "> quoted text"], ["Code block", "```python\ncode\n```"],
      ["Horizontal line", "---"], ["Centered text (also right, justify)", "<div align=\"center\">\n\ntext\n\n</div>"],
      ["Colored text", "<span style=\"color: #d93025\">text</span>"],
      ["Text background", "<span style=\"background-color: #f9ab00\">text</span>"],
      ["Paragraph background", "<div style=\"background-color: #e8f0fe\">\n\ntext\n\n</div>"], ["Table", "| A | B |\n| - | - |\n| 1 | 2 |"], ["Line break", "end a line with \\"],
      ["Inline equation", "$e^{i\\pi} + 1 = 0$"], ["Display equation", "$$\n\\int_0^1 x^2\\,dx = \\tfrac13\n$$"],
    ];
    const html = '<p>While typing in rich text mode, the markers for headings, lists, quotes, code blocks, horizontal lines and inline styles convert automatically.</p><table class="shortcuts">' +
      rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td><span class="cheat">${esc(b)}</span></td></tr>`).join("") + "</table>";
    openDialog({ title: "Markdown cheat sheet", body: html, wide: true, buttons: [{ label: "Close", value: null, cls: "primary", submit: true }] });
  }

  function showAbout() {
    openDialog({
      title: "About mdedit",
      body: `<p><b>mdedit ${esc(state.version || "")}</b><br>A WYSIWYG Markdown editor that runs on your computer and opens in your web browser.</p>
        <p>Files are read and written by a local server that listens on 127.0.0.1 only and requires a per-session access token.</p>
        <p style="color:var(--muted)">Markdown flavor: CommonMark core plus GitHub tables, task lists and strikethrough.</p>`,
      buttons: [{ label: "Close", value: null, cls: "primary", submit: true }],
    });
  }

  /* ================================================================== */
  /* GitHub                                                              */
  /* ================================================================== */
  const SOURCE_LABEL = { saved: "a token saved on this computer", session: "a token entered for this session",
    GITHUB_TOKEN: "the GITHUB_TOKEN environment variable", GH_TOKEN: "the GH_TOKEN environment variable", gh: "the GitHub CLI (gh)" };

  async function ghStatus() {
    try { const st = await api("/api/gh/status", {}); state.ghWeb = st.web; return st; }
    catch (e) { return { authenticated: false, error: e.message }; }
  }

  function ghAuthHtml(st) {
    if (st.authenticated) return `Signed in to GitHub as <b>${esc(st.user)}</b> <span class="muted">(using ${esc(SOURCE_LABEL[st.source] || st.source)})</span>`;
    return `Not signed in to GitHub. Public repositories can be opened; saving needs a token.` + (st.error ? ` <span class="muted">${esc(st.error)}</span>` : "");
  }

  async function githubSignIn() {
    const st = await ghStatus();
    const web = st.web || "https://github.com";
    const res = await openDialog({
      title: "GitHub account",
      body: `<p>${ghAuthHtml(st)}</p>
        <label class="field">Personal access token
          <input name="token" type="password" autocomplete="off" spellcheck="false" placeholder="ghp_… or github_pat_…"></label>
        <label class="check-field"><input type="checkbox" name="remember" checked> Remember on this computer (saved in your mdedit settings folder, readable only by you)</label>
        <p class="muted small">The token needs read and write access to the contents of the repositories you edit:
          a fine-grained token with the <i>Contents: Read and write</i> permission, or a classic token with the <i>repo</i> scope.
          <a href="${esc(web)}/settings/personal-access-tokens/new" target="_blank" rel="noopener">Create a fine-grained token</a> ·
          <a href="${esc(web)}/settings/tokens/new?scopes=repo&amp;description=mdedit" target="_blank" rel="noopener">Create a classic token</a></p>
        <p class="muted small">mdedit also uses the <code>GITHUB_TOKEN</code> or <code>GH_TOKEN</code> environment variable, or your GitHub CLI sign-in, when no token is entered here.
          The token stays in the mdedit program on your computer and is never sent to the browser page.</p>`,
      buttons: [
        st.authenticated && (st.source === "saved" || st.source === "session") ? { label: "Sign out", value: "signout", cls: "danger left" } : null,
        { label: "Cancel", value: null },
        { label: "Sign in", value: "ok", cls: "primary", submit: true },
      ],
      focus: "token",
    });
    if (!res) return st;
    try {
      if (res.value === "signout") {
        await api("/api/gh/token", { token: "" });
        toast("Signed out of GitHub.");
        return ghStatus();
      }
      if (!res.fields.token.trim()) return st;
      const out = await api("/api/gh/token", { token: res.fields.token, remember: res.fields.remember });
      toast("Signed in to GitHub as " + out.user + ".");
      return out;
    } catch (err) { toast(err.message, true); return st; }
  }

  // Repository file browser. Resolves to {owner, repo, branch, path, sha?, htmlUrl, repoUrl, push, defaultBranch} or null.
  function ghFileDialog(opts) {
    const exts = opts.filter === "image" ? IMG_EXT : MD_EXT;
    const kind = opts.filter === "image" ? "images" : "Markdown files";
    let repo = null, dir = opts.dir || "", selected = null, showAll = false, formEl = null, pendingSelect = null;
    const initialRepo = opts.owner ? opts.owner + "/" + opts.repo : (state.ghLastRepo || "");
    return openDialog({
      title: opts.title || (opts.mode === "save" ? "Save to GitHub" : "Open from GitHub"),
      wide: true, modal: true,
      body: `
        <div class="gh-auth muted small"><span class="gh-auth-text">Checking GitHub sign-in…</span>
          <button type="button" class="linklike" data-action="signin">Sign in…</button></div>
        <div class="gh-repo-row">
          <label class="field">Repository (owner/name) or GitHub URL
            <input name="repo" list="gh-repo-list" spellcheck="false" autocomplete="off" value="${esc(initialRepo)}"
              placeholder="octocat/hello-world  or  https://github.com/owner/repo/blob/main/README.md" ${opts.lockRepo ? "readonly" : ""}></label>
          <label class="field gh-branch">Branch<select name="branch"></select></label>
          <button type="button" class="btn" data-action="load" ${opts.lockRepo ? "hidden" : ""}>Load</button>
        </div>
        <datalist id="gh-repo-list"></datalist>
        <div class="fd-bar">
          <button type="button" class="btn" data-action="up" title="Parent folder">&#8593;</button>
          <div class="gh-crumbs"></div>
        </div>
        <div class="fd-list" tabindex="0"><div class="fd-error muted">Enter a repository and choose Load.</div></div>
        <div class="fd-opts"><label><input type="checkbox" name="all"> Show all files (not only ${kind})</label>
          <span class="gh-perm"></span></div>
        ${opts.mode === "save" ? `<label class="field fd-name">File name<input name="name" value="${esc(opts.name || "")}" spellcheck="false"></label>` : ""}`,
      buttons: [{ label: "Cancel", value: null }, { label: opts.mode === "save" ? "Next…" : "Open", value: "ok", cls: "primary", submit: true }],
      focus: opts.mode === "save" && opts.owner ? "name" : (opts.lockRepo ? null : "repo"),
      validate: (form) => {
        if (!repo) { loadRepo(); return false; }
        if (opts.mode === "save") {
          const nm = form.querySelector('[name="name"]').value.trim();
          if (!nm) { form.querySelector('[name="name"]').focus(); return false; }
          if (/[\\:*?"<>|]/.test(nm)) { toast("The file name contains characters GitHub does not allow.", true); return false; }
          return true;
        }
        if (!selected) return false;
        if (selected.dir) { listDir(selected.path); return false; }
        return true;
      },
      onOpen: (form) => {
        formEl = form;
        const repoInput = form.querySelector('[name="repo"]');
        const list = form.querySelector(".fd-list");
        const nameInput = form.querySelector('[name="name"]');
        ghStatus().then((st) => {
          form.querySelector(".gh-auth-text").innerHTML = ghAuthHtml(st);
          form.querySelector('[data-action="signin"]').textContent = st.authenticated ? "Change…" : "Sign in…";
          if (st.authenticated && !opts.lockRepo) {
            api("/api/gh/repos", {}).then((r) => {
              form.querySelector("#gh-repo-list").innerHTML = r.repos.map((x) => `<option value="${esc(x.full_name)}">${x.private ? "private" : "public"}${x.push ? "" : ", read only"}</option>`).join("");
            }).catch(() => {});
          }
        });
        repoInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); loadRepo(); } });
        repoInput.addEventListener("change", () => { if (repoInput.value.trim() && (!repo || repoInput.value.trim() !== repo.full_name)) loadRepo(); });
        form.querySelector('[name="branch"]').addEventListener("change", (e) => { if (repo) { repo.branch = e.target.value; listDir(dir, true); } });
        form.querySelector('[name="all"]').addEventListener("change", (e) => { showAll = e.target.checked; listDir(dir); });
        list.addEventListener("click", (e) => {
          const row = e.target.closest(".fd-entry"); if (!row) return;
          $$(".fd-entry", list).forEach((x) => x.classList.remove("sel"));
          row.classList.add("sel"); selected = row.__entry;
          if (nameInput && !selected.dir) nameInput.value = selected.name;
        });
        list.addEventListener("dblclick", (e) => {
          const row = e.target.closest(".fd-entry"); if (!row) return;
          if (row.__entry.dir) listDir(row.__entry.path); else form.requestSubmit();
        });
        list.addEventListener("keydown", (e) => {
          const rows = $$(".fd-entry", list); if (!rows.length) return;
          let i = rows.findIndex((r) => r.classList.contains("sel"));
          if (e.key === "ArrowDown") i = Math.min(rows.length - 1, i + 1);
          else if (e.key === "ArrowUp") i = Math.max(0, i - 1);
          else if (e.key === "Enter") { e.preventDefault(); if (selected) { if (selected.dir) listDir(selected.path); else form.requestSubmit(); } return; }
          else if (e.key === "Backspace") { e.preventDefault(); if (dir) listDir(ghDirname(dir)); return; }
          else return;
          e.preventDefault(); rows[i].click(); rows[i].scrollIntoView({ block: "nearest" });
        });
        if (initialRepo) loadRepo(opts.branch);
      },
      actions: {
        load: () => loadRepo(),
        up: () => { if (repo && dir) listDir(ghDirname(dir)); },
        signin: async (form) => {
          const st = await githubSignIn();
          form.querySelector(".gh-auth-text").innerHTML = ghAuthHtml(st);
          form.querySelector('[data-action="signin"]').textContent = st.authenticated ? "Change…" : "Sign in…";
          if (form.querySelector('[name="repo"]').value.trim()) loadRepo(repo && repo.branch);
        },
      },
    }).then((res) => {
      if (!res || !repo) return null;
      state.ghLastRepo = repo.full_name;
      const base = { owner: repo.owner, repo: repo.repo, branch: repo.branch, push: repo.push,
        defaultBranch: repo.default_branch, repoUrl: repo.html_url };
      if (opts.mode === "save") {
        let nm = res.fields.name.trim().replace(/^\/+/, "");
        if (!/\.[A-Za-z0-9]+$/.test(nm)) nm += ".md";
        const path = ghJoin(dir, nm);
        return { ...base, path, htmlUrl: repo.html_url + "/blob/" + encodeURIComponent(repo.branch).replace(/%2F/g, "/") + "/" + path };
      }
      return { ...base, path: selected.path };
    });

    function setListMessage(msg, isErr) {
      formEl.querySelector(".fd-list").innerHTML = `<div class="fd-error ${isErr ? "" : "muted"}">${esc(msg)}</div>`;
    }

    async function loadRepo(preferBranch) {
      const input = formEl.querySelector('[name="repo"]').value.trim();
      if (!input) return;
      setListMessage("Loading " + input + "…");
      try {
        const info = await api("/api/gh/resolve", { url: input });
        repo = info;
        let target = info.path || "";
        if (preferBranch && info.branches.includes(preferBranch) && !/^https?:/.test(input)) repo.branch = preferBranch;
        if (/^https?:/.test(input) || input.split("/").length > 2) formEl.querySelector('[name="repo"]').value = info.full_name;
        const sel = formEl.querySelector('[name="branch"]');
        const names = info.branches.includes(repo.branch) ? info.branches : [repo.branch].concat(info.branches);
        sel.innerHTML = names.map((b) => `<option${b === repo.branch ? " selected" : ""}>${esc(b)}</option>`).join("");
        formEl.querySelector(".gh-perm").textContent = info.push ? "" : (opts.mode === "save" ? "You do not have write access to this repository; committing will fail." : "Read-only access");
        if (target && /\.[A-Za-z0-9]+$/.test(target)) { pendingSelect = target; target = ghDirname(target); }
        else if (!target && opts.dir !== undefined && opts.owner === info.owner && opts.repo === info.repo) target = opts.dir;
        await listDir(target, true);
      } catch (err) { repo = null; setListMessage(err.message, true); }
    }

    async function listDir(path, fallbackToRoot) {
      if (!repo) return;
      const list = formEl.querySelector(".fd-list");
      try {
        const data = await api("/api/gh/list", { owner: repo.owner, repo: repo.repo, branch: repo.branch, path });
        dir = path; selected = null;
        renderCrumbs();
        list.innerHTML = "";
        const entries = data.entries.filter((en) => en.dir || showAll || exts.includes(en.ext));
        if (!entries.length) setListMessage(`This folder has no ${showAll ? "files" : kind}.`);
        entries.forEach((en) => {
          const row = document.createElement("div");
          row.className = "fd-entry" + (!en.dir && !exts.includes(en.ext) ? " dim" : "");
          row.innerHTML = `<span class="ic">${en.dir ? "📁" : opts.filter === "image" ? "🖼" : "📄"}</span><span class="nm"></span><span class="sz">${en.dir ? "" : fmtSize(en.size)}</span>`;
          row.querySelector(".nm").textContent = en.name;
          row.__entry = en;
          list.appendChild(row);
          if (pendingSelect && en.path === pendingSelect) { pendingSelect = null; setTimeout(() => { row.click(); row.scrollIntoView({ block: "nearest" }); }, 0); }
        });
      } catch (err) {
        if (fallbackToRoot && path) return listDir("", false);
        setListMessage(err.message, true);
      }
    }

    function renderCrumbs() {
      const c = formEl.querySelector(".gh-crumbs");
      c.innerHTML = "";
      const parts = dir ? dir.split("/") : [];
      const add = (label, p) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "crumb"; b.textContent = label;
        b.addEventListener("click", () => listDir(p));
        c.appendChild(b);
      };
      add(repo.full_name + " (" + repo.branch + ")", "");
      parts.forEach((seg, i) => { c.appendChild(document.createTextNode(" / ")); add(seg, parts.slice(0, i + 1).join("/")); });
    }
  }

  async function openFromGitHub() {
    if (!(await confirmDiscard("opening another file"))) return;
    const t = await ghFileDialog({ mode: "open", title: "Open from GitHub", filter: "md",
      owner: state.gh && state.gh.owner, repo: state.gh && state.gh.repo, branch: state.gh && state.gh.branch,
      dir: state.gh ? ghDirname(state.gh.path) : undefined });
    if (t) await openGitHub(t, true);
  }

  async function openGitHub(t, skipConfirm) {
    if (!skipConfirm && !(await confirmDiscard("opening another file"))) return;
    $("#st-msg").textContent = "Opening " + t.path + " from GitHub…";
    try {
      const data = await api("/api/gh/open", { owner: t.owner, repo: t.repo, branch: t.branch, path: t.path });
      state.recent = data.recent || state.recent;
      const htmlUrl = data.html_url || t.htmlUrl || null;
      const repoUrl = t.repoUrl || (htmlUrl ? htmlUrl.split("/blob/")[0] : null);
      loadDocument(data.content, null, null, { owner: t.owner, repo: t.repo, branch: t.branch, path: data.path || t.path,
        sha: data.sha, htmlUrl, repoUrl, push: t.push, defaultBranch: t.defaultBranch });
      $("#st-msg").textContent = "";
      toast("Opened " + basename(t.path) + " from " + t.owner + "/" + t.repo + " (" + t.branch + ")");
    } catch (err) { $("#st-msg").textContent = ""; toast(err.message, true); }
  }

  async function openGitHubUrl(url, skipConfirm) {
    try {
      const info = await api("/api/gh/resolve", { url });
      if (!info.path || !/\.[A-Za-z0-9]+$/.test(info.path)) {
        // a repository or folder: let the person pick a file there
        if (!skipConfirm && !(await confirmDiscard("opening another file"))) return;
        const t = await ghFileDialog({ mode: "open", filter: "md", owner: info.owner, repo: info.repo, branch: info.branch, dir: info.path || "" });
        if (t) await openGitHub(t, true);
        return;
      }
      await openGitHub({ owner: info.owner, repo: info.repo, branch: info.branch, path: info.path, push: info.push,
        defaultBranch: info.default_branch, repoUrl: info.html_url }, skipConfirm);
    } catch (err) { toast(err.message, true); }
  }

  async function saveToGitHub() {
    const g = state.gh;
    const t = await ghFileDialog({ mode: "save", title: "Save to GitHub", filter: "md",
      owner: g && g.owner, repo: g && g.repo, branch: g && g.branch, dir: g ? ghDirname(g.path) : undefined, name: docName() });
    if (!t) return false;
    let sha = null;
    try {
      const st = await api("/api/gh/stat", { owner: t.owner, repo: t.repo, branch: t.branch, path: t.path });
      if (!st.missing) {
        const c = await confirmDialog("Replace file on GitHub?",
          `<b>${esc(t.path)}</b> already exists on branch <b>${esc(t.branch)}</b> of ${esc(t.owner + "/" + t.repo)}. Commit your version over it?`,
          [{ label: "Cancel", value: null }, { label: "Replace", value: "ok", cls: "primary", submit: true }]);
        if (c !== "ok") return false;
        sha = st.sha;
      }
    } catch (err) { toast(err.message, true); return false; }
    return commitToGitHub({ ...t, sha }, !sha);
  }

  function slugBranch(s) {
    return s.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "edit";
  }

  function buildCommitMessage(summary, description, path) {
    let msg = summary.trim();
    const d = description.replace(/\s+$/, "");
    if (d.trim()) msg += "\n\n" + d;
    msg += "\n\nFile: " + path;
    return msg;
  }

  // Ask for a commit summary and description, then commit the document to GitHub.
  async function commitToGitHub(target, isNew) {
    const md = getMarkdown();
    const name = basename(target.path);
    const today = new Date().toISOString().slice(0, 10);
    const defaultNew = "mdedit/" + slugBranch(name) + "-" + today;
    const res = await openDialog({
      title: "Commit to GitHub",
      wide: true,
      body: `
        <div class="gh-target">
          <div class="gh-target-file">📄 <b class="mono">${esc(target.path)}</b></div>
          <div class="muted small">${esc(target.owner + "/" + target.repo)} · branch <b>${esc(target.branch)}</b> · ${isNew ? "new file" : "existing file"}</div>
        </div>
        <label class="field">Summary (required)
          <input name="summary" maxlength="200" value="${esc((isNew ? "Create " : "Update ") + name)}"></label>
        <label class="field">Description
          <textarea name="description" rows="5" placeholder="Optional: what changed and why"></textarea></label>
        <div class="gh-where">
          <label class="check-field"><input type="radio" name="where" value="direct" checked> Commit directly to the <b>${esc(target.branch)}</b> branch</label>
          <label class="check-field"><input type="radio" name="where" value="new"> Create a new branch for this commit and start a pull request:</label>
          <input name="newBranch" class="gh-newbranch mono" value="${esc(defaultNew)}" spellcheck="false" disabled>
        </div>
        <div class="field-label">Commit message</div>
        <pre class="gh-preview"></pre>
        ${target.push === false ? '<p class="warn small">Your account may not have write access to this repository, so the commit can fail.</p>' : ""}`,
      buttons: [{ label: "Cancel", value: null }, { label: "Commit changes", value: "ok", cls: "primary", submit: true }],
      focus: "summary",
      modal: true,
      validate: (form) => {
        const s = form.querySelector('[name="summary"]');
        if (!s.value.trim()) { s.focus(); toast("Enter a commit summary.", true); return false; }
        if (form.querySelector('[name="where"]:checked').value === "new") {
          const b = form.querySelector('[name="newBranch"]').value.trim();
          if (!b || /[\s~^:?*\[\\]|\.\.|\/\/|^\/|\/$|\.lock$|@\{/.test(b)) { toast("Enter a valid branch name.", true); return false; }
        }
        return true;
      },
      onOpen: (form) => {
        const upd = () => {
          form.querySelector(".gh-preview").textContent = buildCommitMessage(
            form.querySelector('[name="summary"]').value || "(summary)", form.querySelector('[name="description"]').value, target.path);
          form.querySelector('[name="newBranch"]').disabled = form.querySelector('[name="where"]:checked').value !== "new";
        };
        form.addEventListener("input", upd);
        form.addEventListener("change", upd);
        // Enter in the description adds a line; Ctrl/Cmd+Enter commits
        form.querySelector('[name="description"]').addEventListener("keydown", (e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); }
        });
        upd();
      },
    });
    if (!res) return false;
    const message = buildCommitMessage(res.fields.summary, res.fields.description, target.path);
    const newBranch = res.fields.where === "new" ? res.fields.newBranch.trim() : "";
    return sendCommit(target, md, message, newBranch, target.sha);
  }

  async function sendCommit(target, md, message, newBranch, sha) {
    $("#st-msg").textContent = "Committing to GitHub…";
    try {
      const res = await api("/api/gh/save", { owner: target.owner, repo: target.repo, branch: target.branch, path: target.path,
        content: md, sha: sha || null, message, newBranch: newBranch || null });
      if (res.status === 409) {
        $("#st-msg").textContent = "";
        const c = await confirmDialog("File changed on GitHub",
          `Someone committed a change to <b>${esc(target.path)}</b> on <b>${esc(target.branch)}</b> after you opened it.
           Overwrite it with your version? (Their change stays in the history, but your commit replaces the file content.)`,
          [{ label: "Cancel", value: null }, { label: "Overwrite", value: "ok", cls: "primary", submit: true }]);
        if (c !== "ok") return false;
        const st = await api("/api/gh/stat", { owner: target.owner, repo: target.repo, branch: newBranch || target.branch, path: target.path });
        return sendCommit(newBranch ? { ...target, branch: newBranch } : target, md, message, "", st.missing ? null : st.sha);
      }
      const repoUrl = target.repoUrl || (res.html_url ? res.html_url.split("/blob/")[0] : null);
      state.gh = { owner: target.owner, repo: target.repo, branch: res.branch, path: target.path, sha: res.sha,
        htmlUrl: res.html_url, repoUrl, push: true, defaultBranch: target.defaultBranch };
      state.path = null; state.mtime = null;
      state.recent = res.recent || state.recent;
      state.savedMd = state.mode === "source" ? normalizedMd(md) : md;
      refreshAll();
      const msg = $("#st-msg");
      msg.innerHTML = "";
      msg.appendChild(document.createTextNode("Committed " + (res.commit.sha || "").slice(0, 7) + " "));
      if (res.commit.html_url) msg.appendChild(linkEl("view commit", res.commit.html_url));
      if (newBranch && repoUrl) {
        msg.appendChild(document.createTextNode(" · "));
        const base = target.defaultBranch && target.defaultBranch !== newBranch ? target.defaultBranch : target.branch;
        msg.appendChild(linkEl("open a pull request", repoUrl + "/compare/" + encodeURIComponent(base) + "..." + encodeURIComponent(newBranch) + "?expand=1"));
      }
      toast(newBranch ? `Committed to the new branch ${newBranch}.` : `Committed ${basename(target.path)} to ${res.branch}.`);
      return true;
    } catch (err) {
      $("#st-msg").textContent = "";
      toast("Commit failed: " + err.message, true);
      return false;
    }
  }

  function linkEl(text, href) {
    const a = document.createElement("a");
    a.textContent = text; a.href = href; a.target = "_blank"; a.rel = "noopener";
    return a;
  }

  /* ================================================================== */
  /* Equations                                                           */
  /* ================================================================== */
  let selectedMathEl = null;
  function selectMath(m) {
    $$(".math.selected, .math-display.selected", editor).forEach((x) => x.classList.remove("selected"));
    selectedMathEl = m;
    if (!m) return;
    m.classList.add("selected");
    const r = document.createRange(); r.selectNode(m);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    updateToolbarState();
  }
  function selectedMath() {
    if (selectedMathEl && !editor.contains(selectedMathEl)) selectedMathEl = null;
    const r = selRange() || savedRange;
    if (selectedMathEl && r) {
      // still selected only if the selection is the equation itself
      const c = r.cloneContents();
      if (c.childNodes.length === 1 && c.firstChild.nodeType === 1 && c.firstChild.hasAttribute("data-tex")) return selectedMathEl;
      if (r.collapsed && closestEl(r.startContainer, "[data-tex]") === selectedMathEl) return selectedMathEl;
    }
    if (r && !r.collapsed) {
      const c = r.cloneContents();
      if (c.childNodes.length === 1 && c.firstChild.nodeType === 1 && c.firstChild.hasAttribute("data-tex")) {
        const inside = closestEl(r.startContainer.childNodes[r.startOffset] || r.startContainer, ".math[data-tex], .math-display[data-tex]");
        if (inside) return inside;
      }
    }
    return null;
  }
  // Browsers do not paint the text selection on equations (SVG in non-editable elements), so
  // equations inside the selection get the "in-selection" class, styled with the selection colours.
  function markSelectedMath() {
    const r = selRange();
    const active = r && !r.collapsed;
    $$("[data-tex]", editor).forEach((m) => {
      const on = !!active && m !== selectedMathEl && r.intersectsNode(m);
      if (m.classList.contains("in-selection") !== on) m.classList.toggle("in-selection", on);
    });
  }
  document.addEventListener("selectionchange", () => {
    if (selectedMathEl) {
      const r = selRange();
      if (!r || !r.intersectsNode(selectedMathEl)) { selectedMathEl.classList.remove("selected"); selectedMathEl = null; }
    }
    markSelectedMath();
  });
  editor.addEventListener("blur", () => editor.classList.add("unfocused"));
  editor.addEventListener("focus", () => editor.classList.remove("unfocused"));

  function makeMath(tex, display, block) {
    const m = document.createElement(block ? "div" : "span");
    m.className = block ? "math-display" : "math";
    if (display && !block) m.setAttribute("data-display", "true");
    m.setAttribute("data-tex", tex);
    m.setAttribute("contenteditable", "false");
    m.textContent = tex;
    return m;
  }

  // Inline equation at a range; a zero-width space after it gives the caret a place to go
  function placeInlineMath(range, tex, display) {
    const m = makeMath(tex, display, false);
    range.deleteContents();
    range.insertNode(m);
    const zw = document.createTextNode("\u200b");
    m.after(zw);
    setCaret(zw, 1);
    if (window.MDEquation) MDEquation.renderPending(editor);
    return m;
  }

  // Display equation at a range: on its own line, splitting the paragraph if needed
  function placeDisplayMath(range, tex) {
    const node = range.startContainer;
    if (closestEl(node, "td,th,h1,h2,h3,h4,h5,h6")) return placeInlineMath(range, tex, true); // tables and headings: inline, display style
    const m = makeMath(tex, true, true);
    const blk = closestEl(node, "p,li,blockquote,div.math-display,pre") || null;
    range.deleteContents();
    if (!blk) { editor.appendChild(m); }
    else if (blk.nodeName === "P") {
      const tail = document.createRange();
      tail.setStart(range.endContainer, range.endOffset); tail.setEnd(blk, blk.childNodes.length);
      const after = tail.extractContents();
      const empty = (n) => !n.textContent.replace(/[\u200b\s]/g, "") && !(n.querySelector && n.querySelector("img,[data-tex]"));
      if (empty(blk)) blk.replaceWith(m); else blk.after(m);
      if (!empty(after)) { const p2 = document.createElement("p"); p2.appendChild(after); m.after(p2); }
    } else if (blk.nodeName === "LI") { blk.appendChild(m); }
    else { blk.after(m); }
    let next = m.nextElementSibling;
    if (!next) { next = document.createElement("p"); next.innerHTML = "<br>"; m.after(next); }
    if (next.nodeName === "P") setCaret(next, 0);
    return m;
  }

  function equationDialog(existing, wantDisplay) {
    if (!ensureRich()) return;
    if (!window.MDEquation) { toast("The equation editor did not load.", true); return; }
    if (!existing) stashSelection();
    if (!savedRange && !existing) { editor.focus(); placeEnd(); stashSelection(); }
    const r0 = existing ? null : savedRange;
    if (r0 && closestEl(r0.startContainer, "pre,code")) { toast("Equations cannot go inside code."); return; }
    const isBlockEl = existing && existing.classList.contains("math-display");
    const display = existing ? (isBlockEl || existing.getAttribute("data-display") === "true") : !!wantDisplay;
    const selectedText = r0 && !r0.collapsed ? r0.toString().replace(/\u200b/g, "") : "";
    const inCell = (existing || r0) && closestEl(existing || r0.startContainer, "td,th,h1,h2,h3,h4,h5,h6");
    MDEquation.open({
      tex: existing ? existing.getAttribute("data-tex") : selectedText.trim(),
      display, isNew: !existing,
      displayLocked: inCell ? "Equations in tables and headings stay in the line of text." : "",
    }, { onOpen: (win) => dialogStack.push(win), onClose: () => { dialogStack.pop(); } }).then((res) => {
      if (!res) { if (existing) selectMath(existing); else restoreStash(); return; }
      history.flush();
      if (res.action === "delete") {
        if (existing) {
          const next = existing.nextSibling;
          if (next && next.nodeType === 3 && next.data === "\u200b") next.remove();
          const parent = existing.parentNode;
          existing.remove();
          if (parent && parent !== editor && !parent.textContent.trim() && !parent.querySelector("img,[data-tex],br")) parent.appendChild(document.createElement("br"));
          editor.focus();
          endEdit();
        }
        return;
      }
      let m;
      if (existing) {
        const wasBlock = existing.classList.contains("math-display");
        const asBlock = res.display && !inCell;
        if (wasBlock === asBlock) {
          existing.setAttribute("data-tex", res.tex);
          if (!asBlock) { if (res.display) existing.setAttribute("data-display", "true"); else existing.removeAttribute("data-display"); }
          existing.removeAttribute("data-rendered");
          m = existing;
        } else if (asBlock) {
          // inline -> display: put the equation on its own line where it was
          const r = document.createRange(); r.selectNode(existing);
          m = placeDisplayMath(r, res.tex);
        } else {
          // display -> inline: a paragraph holding the equation
          const p = document.createElement("p");
          m = makeMath(res.tex, false, false);
          p.appendChild(m); p.appendChild(document.createTextNode("\u200b"));
          existing.replaceWith(p);
        }
      } else {
        restoreStash();
        const r = selRange() || (() => { placeEnd(); return selRange(); })();
        m = res.display && !inCell ? placeDisplayMath(r, res.tex) : placeInlineMath(r, res.tex, res.display);
      }
      editor.focus();
      endEdit();
      if (m && editor.contains(m)) {
        // caret after the equation
        const after = m.nextSibling;
        if (m.nodeName === "SPAN" && after && after.nodeType === 3) setCaret(after, Math.min(1, after.length));
      }
      if (window.MDEquation) MDEquation.renderAll(editor);
      history.record();
    });
  }

  /* ================================================================== */
  /* Paragraph alignment                                                 */
  /* ================================================================== */
  // Markdown has no alignment: blocks get style="text-align", saved as <div align="..."> (see markdown.js)
  function blockAlign(el) {
    const a = ((el && el.style && el.style.textAlign) || "").replace(/^-webkit-/, "");
    return a === "center" || a === "right" || a === "justify" ? a : "left";
  }
  function currentAlign() {
    if (state.mode === "source") return "";
    const r = selRange() || savedRange;
    if (!r) return "";
    const cell = closestEl(r.startContainer, "td,th");
    if (cell) return blockAlign(cell);
    const top = topBlock(r.startContainer);
    return top ? blockAlign(top) : "left";
  }
  function setAlignment(a) {
    if (!ensureRich()) return;
    const r = selRange() || (restoreStash(), selRange());
    if (!r) return;
    if (closestEl(r.startContainer, "td,th")) {
      // in a table the alignment belongs to the column (GFM tables)
      if (a === "justify") { toast("Table columns can be aligned left, center or right."); return; }
      tableOps("align-" + a);
      return;
    }
    beginEdit();
    const blocks = selectedTopBlocks(r).filter((b) => ALIGNABLE_BLOCK.test(b.nodeName));
    if (!blocks.length) { toast("Code blocks, tables, lines and display equations keep their own alignment."); return; }
    blocks.forEach((b) => {
      if (a === "left") { b.style.textAlign = ""; if (!b.getAttribute("style")) b.removeAttribute("style"); }
      else b.style.textAlign = a;
    });
    endEdit();
  }

  /* ================================================================== */
  /* Text color, text background and paragraph background                */
  /* ================================================================== */
  // Markdown has none of these: text color and background are saved as
  // <span style="color: ...; background-color: ...">, paragraph backgrounds as
  // <div style="background-color: ..."> around the blocks (see markdown.js).
  const TEXT_COLORS = [
    ["Black", "#000000"], ["Dark gray", "#444444"], ["Gray", "#888888"], ["Red", "#d93025"], ["Orange", "#e8710a"],
    ["Yellow", "#f9ab00"], ["Green", "#188038"], ["Teal", "#12857a"], ["Blue", "#1a73e8"], ["Dark blue", "#174ea6"],
    ["Purple", "#8430ce"], ["Pink", "#d01884"], ["Brown", "#8d5524"],
  ];
  const COLOR_MARK = "#010203"; // applied, then removed, to take a color off a selection
  // the three kinds of color: command prefix, menu and dialog titles, and the CSS property
  const COLOR_KINDS = {
    text: { prefix: "color", title: "Text color", prop: "color" },
    highlight: { prefix: "hl", title: "Text background", prop: "background-color" },
    paragraph: { prefix: "pbg", title: "Paragraph background", prop: "background-color" },
  };

  function colorCommand(kind, hex) {
    return { run: () => applyColor(kind, hex), enabled: () => state.mode !== "source", checked: () => currentColor(kind) === hex };
  }
  Object.keys(COLOR_KINDS).forEach((kind) => {
    const k = COLOR_KINDS[kind];
    TEXT_COLORS.forEach(([, hex]) => { CMD_EXTRA[k.prefix + "-" + hex.slice(1)] = colorCommand(kind, hex); });
    CMD_EXTRA[k.prefix + "-default"] = { run: () => removeColor(kind), enabled: () => state.mode !== "source", checked: () => currentColor(kind) === "" };
    CMD_EXTRA[k.prefix + "-custom"] = { run: () => customColorDialog(kind), enabled: () => state.mode !== "source" };
  });

  function colorMenuItems(kind) {
    const k = COLOR_KINDS[kind];
    const items = [{ id: k.prefix + "-default", label: kind === "text" ? "Default" : "None", swatch: "default", radio: true }, SEP];
    TEXT_COLORS.forEach(([name, hex]) => items.push({ id: k.prefix + "-" + hex.slice(1), label: name, swatch: hex, radio: true }));
    const recent = (state.customColors || []).filter((c) => !TEXT_COLORS.some(([, h]) => h === c));
    if (recent.length) {
      items.push(SEP);
      recent.slice(0, 6).forEach((hex) => {
        const id = k.prefix + "-" + hex.slice(1);
        if (!CMD[id]) CMD[id] = colorCommand(kind, hex);
        items.push({ id, label: hex, swatch: hex, radio: true });
      });
    }
    items.push(SEP, { id: k.prefix + "-custom", label: "Custom color…" });
    return items;
  }

  // inline elements that carry a text color or a text background
  const COLORED = { text: "font[color], span[style*=color]", highlight: "span[style*=background], font[style*=background]" };

  function colorValue(el, kind) {
    const v = kind === "text" ? (el.style.color || el.getAttribute("color")) : el.style.backgroundColor;
    const c = MD.hexColor(v || "");
    return c === COLOR_MARK ? "" : c;
  }

  // color at the selection: "#rrggbb", a name, "" for none, or null when it does not apply
  function currentColor(kind) {
    if (state.mode === "source") return null;
    const r = selRange() || savedRange;
    if (!r) return null;
    if (kind === "paragraph") {
      const top = topBlock(r.startContainer);
      return top && ALIGNABLE_BLOCK.test(top.nodeName) ? MD.hexColor(top.style.backgroundColor || "") : "";
    }
    let el = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    while (el && el !== editor) {
      if (el.matches && el.matches(COLORED[kind]) && colorValue(el, kind)) return colorValue(el, kind);
      el = el.parentElement;
    }
    return "";
  }
  function currentTextColor() { return currentColor("text"); }

  function applyColor(kind, hex) {
    if (!ensureRich()) return;
    restoreStash();
    beginEdit();
    const r = selRange();
    if (!r) return;
    if (kind === "paragraph") {
      if (closestEl(r.startContainer, "td,th")) { toast("Table cells cannot have a background in Markdown tables."); return; }
      const blocks = selectedTopBlocks(r).filter((b) => ALIGNABLE_BLOCK.test(b.nodeName));
      if (!blocks.length) { toast("Code blocks, tables, lines and display equations keep their own background."); return; }
      blocks.forEach((b) => { b.style.backgroundColor = hex; });
      endEdit();
      return;
    }
    if (closestEl(r.startContainer, "pre") || (r.collapsed && closestEl(r.startContainer, "code"))) { toast("Code keeps its own colors."); return; }
    document.execCommand("styleWithCSS", false, false);
    document.execCommand(kind === "text" ? "foreColor" : "hiliteColor", false, hex);
    endEdit();
  }
  function applyTextColor(hex) { applyColor("text", hex); }

  function removeColor(kind) {
    if (!ensureRich()) return;
    restoreStash();
    beginEdit();
    const r = selRange();
    if (!r) return;
    if (kind === "paragraph") {
      selectedTopBlocks(r).forEach((b) => {
        if (!b.style) return;
        b.style.backgroundColor = "";
        if (!b.getAttribute("style")) b.removeAttribute("style");
      });
      endEdit();
      return;
    }
    if (r.collapsed) {
      // caret only: take the color off the whole colored run around it
      let el = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
      while (el && el !== editor && !(el.matches && el.matches(COLORED[kind]) && colorValue(el, kind))) el = el.parentElement;
      if (el && el !== editor) stripColor(el, kind);
      endEdit();
      return;
    }
    document.execCommand(kind === "text" ? "foreColor" : "hiliteColor", false, COLOR_MARK); // the browser splits runs around the selection
    $$(COLORED[kind], editor).forEach((el) => {
      const v = kind === "text" ? (el.style.color || el.getAttribute("color")) : el.style.backgroundColor;
      if (MD.hexColor(v || "") === COLOR_MARK) stripColor(el, kind);
    });
    endEdit();
  }
  function removeTextColor() { removeColor("text"); }

  function stripColor(el, kind) {
    if (kind === "text") { el.removeAttribute("color"); el.style.color = ""; }
    else el.style.backgroundColor = "";
    if (!el.getAttribute("style")) el.removeAttribute("style");
    if ((el.nodeName === "FONT" || el.nodeName === "SPAN") && !el.attributes.length) unwrap(el);
  }

  function customColorDialog(kind) {
    kind = COLOR_KINDS[kind] ? kind : "text";
    if (!ensureRich()) return;
    stashSelection();
    const cur = currentColor(kind);
    const start = cur && /^#/.test(cur) ? cur : (state.lastCustomColor || "#1a73e8");
    // palette: a row of grays, then ten hues from light to dark
    const hues = [0, 25, 45, 60, 120, 170, 200, 220, 270, 320];
    const rows = [["#000000", "#333333", "#555555", "#777777", "#999999", "#bbbbbb", "#d0d0d0", "#e2e2e2", "#f0f0f0", "#ffffff"]];
    [88, 76, 62, 50, 38, 26].forEach((l) => rows.push(hues.map((h) => hslHex(h, h === 60 ? 90 : 72, l))));
    const recent = state.customColors || [];
    const cell = (c) => `<button type="button" class="cc-cell" data-color="${c}" title="${c}" style="background:${c}"></button>`;
    openDialog({
      title: COLOR_KINDS[kind].title,
      body: `
        <div class="cc-grid">${rows.map((row) => row.map(cell).join("")).join("")}</div>
        ${recent.length ? `<div class="field-label">Recent custom colors</div><div class="cc-recent">${recent.map(cell).join("")}</div>` : ""}
        <div class="cc-pick">
          <label class="field">Color<input type="color" name="picker" value="${esc(start)}"></label>
          <label class="field">Hex<input name="hex" value="${esc(start)}" maxlength="7" spellcheck="false" class="mono"></label>
          <div class="cc-preview">Sample <b>text</b> ${kind === "text" ? "in this color" : "on this background"}</div>
        </div>`,
      buttons: [{ label: "Cancel", value: null }, { label: "Apply", value: "ok", cls: "primary", submit: true }],
      focus: "hex",
      validate: (form) => {
        if (!MD.hexColor(form.querySelector('[name="hex"]').value)) { toast("Enter a color as #rrggbb.", true); return false; }
        return true;
      },
      onOpen: (form) => {
        const hex = form.querySelector('[name="hex"]'), picker = form.querySelector('[name="picker"]'), preview = form.querySelector(".cc-preview");
        const set = (c, from) => {
          const h = MD.hexColor(c);
          if (!h) return;
          if (from !== "hex") hex.value = h;
          if (from !== "picker" && /^#[0-9a-f]{6}$/.test(h)) picker.value = h;
          if (kind === "text") preview.style.color = h; else preview.style.backgroundColor = h;
          form.querySelectorAll(".cc-cell").forEach((b) => b.classList.toggle("on", b.dataset.color === h));
        };
        set(start);
        picker.addEventListener("input", () => set(picker.value, "picker"));
        hex.addEventListener("input", () => set(hex.value.startsWith("#") ? hex.value : "#" + hex.value, "hex"));
        form.addEventListener("click", (e) => { const b = e.target.closest(".cc-cell"); if (b) set(b.dataset.color); });
        form.addEventListener("dblclick", (e) => { if (e.target.closest(".cc-cell")) form.requestSubmit(); });
      },
    }).then((res) => {
      if (!res) { restoreStash(); return; }
      const h = MD.hexColor(res.fields.hex.startsWith("#") ? res.fields.hex : "#" + res.fields.hex);
      state.lastCustomColor = h;
      state.customColors = [h].concat((state.customColors || []).filter((c) => c !== h)).slice(0, 10);
      savePrefs();
      applyColor(kind, h);
    });
  }

  function hslHex(h, sPct, lPct) {
    const s2 = sPct / 100, l2 = lPct / 100;
    const k = (n) => (n + h / 30) % 12, a = s2 * Math.min(l2, 1 - l2);
    const f = (n) => l2 - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return "#" + [f(0), f(8), f(4)].map((v) => ("0" + Math.round(v * 255).toString(16)).slice(-2)).join("");
  }

  /* ================================================================== */
  /* Command table                                                       */
  /* ================================================================== */
  const inTable = () => state.mode !== "source" && !!currentCellFromStash();
  function currentCellFromStash() {
    const r = savedRange || selRange();
    return r ? closestEl(r.startContainer, "td,th") : null;
  }
  const rich = () => state.mode !== "source";

  const CMD = {
    "new": { run: newDocument },
    "new-window": { run: () => window.open("/?blank=1", "_blank") },
    "open": { run: openFile },
    "save": { run: () => save() },
    "save-as": { run: saveAs },
    "reload": { run: reloadFromDisk, enabled: () => !!(state.path || state.gh) },
    "gh-open": { run: openFromGitHub },
    "gh-save": { run: saveToGitHub },
    "gh-account": { run: githubSignIn },
    "gh-view": { run: () => { if (state.gh && state.gh.htmlUrl) window.open(state.gh.htmlUrl, "_blank", "noopener"); }, enabled: () => !!(state.gh && state.gh.htmlUrl) },
    "export-html": { run: exportHtml },
    "download": { run: downloadCopy },
    "print": { run: printDoc },
    "quit": { run: quitApp },

    "undo": { run: () => (state.mode === "source" ? (source.focus(), document.execCommand("undo")) : history.undo()), enabled: () => state.mode === "source" || history.canUndo() },
    "redo": { run: () => (state.mode === "source" ? (source.focus(), document.execCommand("redo")) : history.redo()), enabled: () => state.mode === "source" || history.canRedo() },
    "cut": { run: () => clipboardExec("cut") },
    "copy": { run: () => clipboardExec("copy") },
    "paste": { run: () => menuPaste(false) },
    "paste-plain": { run: () => menuPaste(true) },
    "copy-md": { run: copyAsMarkdown },
    "copy-html": { run: copyAsHtml },
    "select-all": { run: () => { if (state.mode === "source") { source.focus(); source.select(); } else { editor.focus(); const r = document.createRange(); r.selectNodeContents(editor); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } } },
    "find": { run: () => openFind(false) },
    "replace": { run: () => openFind(true) },
    "find-next": { run: () => findStep(1) },
    "find-prev": { run: () => findStep(-1) },

    "bold": { run: () => exec("bold"), enabled: rich, active: () => qs("bold") },
    "italic": { run: () => exec("italic"), enabled: rich, active: () => qs("italic") },
    "underline": { run: () => exec("underline"), enabled: rich, active: () => qs("underline") },
    "strike": { run: () => exec("strikeThrough"), enabled: rich, active: () => qs("strikeThrough") },
    "code": { run: toggleInlineCode, enabled: rich, active: () => inSel("code:not(pre code)") },
    "superscript": { run: () => exec("superscript"), enabled: rich },
    "subscript": { run: () => exec("subscript"), enabled: rich },
    "p": { run: () => setBlock("p"), enabled: rich, checked: () => blockType() === "p" },
    "h1": { run: () => setBlock("h1"), enabled: rich, checked: () => blockType() === "h1" },
    "h2": { run: () => setBlock("h2"), enabled: rich, checked: () => blockType() === "h2" },
    "h3": { run: () => setBlock("h3"), enabled: rich, checked: () => blockType() === "h3" },
    "h4": { run: () => setBlock("h4"), enabled: rich, checked: () => blockType() === "h4" },
    "h5": { run: () => setBlock("h5"), enabled: rich, checked: () => blockType() === "h5" },
    "h6": { run: () => setBlock("h6"), enabled: rich, checked: () => blockType() === "h6" },
    "quote": { run: toggleQuote, enabled: rich, active: () => inSel("blockquote") },
    "codeblock": { run: toggleCodeBlock, enabled: rich, active: () => inSel("pre") },
    "code-lang": { run: setCodeLanguage, enabled: () => rich() && inSel("pre") },
    "ul": { run: () => exec("insertUnorderedList"), enabled: rich, active: () => listType() === "ul" },
    "ol": { run: () => exec("insertOrderedList"), enabled: rich, active: () => listType() === "ol" },
    "task": { run: toggleTaskList, enabled: rich, active: () => inSel("li.task") },
    "indent": { run: () => exec("indent"), enabled: rich },
    "outdent": { run: () => exec("outdent"), enabled: rich },
    "clear": { run: clearFormatting, enabled: rich },
    "para-left": { run: () => setAlignment("left"), enabled: rich, checked: () => currentAlign() === "left", active: () => currentAlign() === "left" },
    "para-center": { run: () => setAlignment("center"), enabled: rich, checked: () => currentAlign() === "center", active: () => currentAlign() === "center" },
    "para-right": { run: () => setAlignment("right"), enabled: rich, checked: () => currentAlign() === "right", active: () => currentAlign() === "right" },
    "para-justify": { run: () => setAlignment("justify"), enabled: rich, checked: () => currentAlign() === "justify", active: () => currentAlign() === "justify" },

    "link": { run: linkDialog, enabled: rich, active: () => inSel("a") },
    "image": { run: () => imageDialog(), enabled: rich },
    "table": { run: tableDialog, enabled: rich },
    "hr": { run: insertHr, enabled: rich },
    "insert-codeblock": { run: toggleCodeBlock, enabled: rich },
    "insert-task": { run: toggleTaskList, enabled: rich },
    "eq-inline": { run: () => equationDialog(selectedMath() || null, false), enabled: rich },
    "eq-display": { run: () => { const m = selectedMath(); if (m) equationDialog(m); else equationDialog(null, true); }, enabled: rich },
    "eq-edit": { run: () => { const m = selectedMath(); if (m) equationDialog(m); }, enabled: () => rich() && !!selectedMath() },
    "insert-date": { run: () => { if (ensureRich()) { restoreStash(); insertHtml(esc(new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }))); } }, enabled: rich },
    "insert-br": { run: () => { if (ensureRich()) { restoreStash(); insertHtml("<br>"); } }, enabled: rich },

    "row-above": { run: () => tableOps("row-above"), enabled: inTable },
    "row-below": { run: () => tableOps("row-below"), enabled: inTable },
    "col-left": { run: () => tableOps("col-left"), enabled: inTable },
    "col-right": { run: () => tableOps("col-right"), enabled: inTable },
    "del-row": { run: () => tableOps("del-row"), enabled: inTable },
    "del-col": { run: () => tableOps("del-col"), enabled: inTable },
    "del-table": { run: () => tableOps("del-table"), enabled: inTable },
    "align-left": { run: () => tableOps("align-left"), enabled: inTable },
    "align-center": { run: () => tableOps("align-center"), enabled: inTable },
    "align-right": { run: () => tableOps("align-right"), enabled: inTable },
    "align-none": { run: () => tableOps("align-none"), enabled: inTable },

    "mode-rich": { run: () => setMode("rich"), checked: () => state.mode === "rich" },
    "mode-source": { run: () => setMode(state.mode === "source" ? "rich" : "source"), checked: () => state.mode === "source" },
    "mode-split": { run: () => setMode(state.mode === "split" ? "rich" : "split"), checked: () => state.mode === "split" },
    "toggle-source": { run: () => setMode(state.mode === "source" ? "rich" : "source") },
    "show-toolbar": { run: () => { state.toolbar = !state.toolbar; applyView(); }, checked: () => state.toolbar },
    "show-status": { run: () => { state.statusbar = !state.statusbar; applyView(); }, checked: () => state.statusbar },
    "show-outline": { run: () => { state.outline = !state.outline; applyView(); }, checked: () => state.outline },
    "dark": { run: () => { state.theme = state.theme === "dark" ? "light" : "dark"; applyView(); }, checked: () => state.theme === "dark" },
    "wide": { run: () => { state.wide = !state.wide; applyView(); }, checked: () => state.wide },
    "zoom-in": { run: () => zoom(0.1) },
    "zoom-out": { run: () => zoom(-0.1) },
    "zoom-reset": { run: () => zoom(0) },
    "fullscreen": { run: toggleFullscreen, checked: () => !!document.fullscreenElement },

    "shortcuts": { run: showShortcuts },
    "cheatsheet": { run: showCheatSheet },
    "about": { run: showAbout },
  };

  Object.assign(CMD, CMD_EXTRA);

  function qs(cmd) { try { return rich() && document.queryCommandState(cmd); } catch (e) { return false; } }
  function inSel(selector) {
    const r = savedRange && !selRange() ? savedRange : selRange();
    return !!(r && closestEl(r.startContainer, selector));
  }
  function blockType() {
    const r = savedRange && !selRange() ? savedRange : selRange();
    const b = r && closestEl(r.startContainer, "p,h1,h2,h3,h4,h5,h6,pre");
    return b ? b.nodeName.toLowerCase() : (r ? "p" : "");
  }
  function listType() {
    const r = selRange() || savedRange;
    const l = r && closestEl(r.startContainer, "ul,ol");
    return l ? l.nodeName.toLowerCase() : "";
  }

  function run(id) {
    const c = CMD[id];
    if (!c) return;
    if (c.enabled && !c.enabled()) return;
    try {
      const out = c.run();
      if (out && out.catch) out.catch((err) => toast(err.message, true));
    } catch (err) { console.error(err); toast(err.message, true); }
    setTimeout(updateToolbarState, 0);
  }

  /* ================================================================== */
  /* Menus                                                               */
  /* ================================================================== */
  const SEP = { sep: true };
  const MENUS = [
    { label: "File", mn: "F", items: [
      { id: "new", label: "New", key: "Mod+Alt+N" },
      { id: "new-window", label: "New window" },
      { id: "open", label: "Open…", key: "Mod+O" },
      { id: "gh-open", label: "Open from GitHub…", key: "Mod+Alt+O" },
      { label: "Open recent", sub: () => recentItems() },
      SEP,
      { id: "save", label: "Save", key: "Mod+S" },
      { id: "save-as", label: "Save as…", key: "Mod+Shift+S" },
      { id: "gh-save", label: "Save to GitHub…", key: "Mod+Alt+S" },
      { id: "reload", label: "Reload" },
      SEP,
      { label: "GitHub", sub: [
        { id: "gh-open", label: "Open from GitHub…" },
        { id: "gh-save", label: "Save to GitHub…" },
        { id: "gh-view", label: "View file on GitHub" },
        SEP,
        { id: "gh-account", label: "GitHub account…" },
      ] },
      SEP,
      { label: "Export", sub: [
        { id: "export-html", label: "HTML file…" },
        { id: "download", label: "Download a copy (.md)" },
        { id: "copy-md", label: "Copy document as Markdown" },
        { id: "copy-html", label: "Copy document as HTML" },
      ] },
      { id: "print", label: "Print…", key: "Mod+P" },
      SEP,
      { id: "quit", label: "Quit mdedit" },
    ] },
    { label: "Edit", mn: "E", items: [
      { id: "undo", label: "Undo", key: "Mod+Z" },
      { id: "redo", label: "Redo", key: isMac ? "Mod+Shift+Z" : "Mod+Y" },
      SEP,
      { id: "cut", label: "Cut", key: "Mod+X" },
      { id: "copy", label: "Copy", key: "Mod+C" },
      { id: "paste", label: "Paste", key: "Mod+V" },
      { id: "paste-plain", label: "Paste as plain text", key: "Mod+Shift+V" },
      SEP,
      { id: "select-all", label: "Select all", key: "Mod+A" },
      SEP,
      { id: "find", label: "Find…", key: "Mod+F" },
      { id: "replace", label: "Find and replace…", key: "Mod+H" },
      { id: "find-next", label: "Find next", key: "F3" },
      { id: "find-prev", label: "Find previous", key: "Shift+F3" },
    ] },
    { label: "View", mn: "V", items: [
      { id: "mode-rich", label: "Rich text", radio: true },
      { id: "mode-source", label: "Markdown source", radio: true, key: "Mod+/" },
      { id: "mode-split", label: "Split view", radio: true, key: "Mod+\\" },
      SEP,
      { id: "show-toolbar", label: "Toolbar" },
      { id: "show-status", label: "Status bar" },
      { id: "show-outline", label: "Outline", key: "Mod+Shift+O" },
      SEP,
      { id: "dark", label: "Dark theme" },
      { id: "wide", label: "Wide page" },
      SEP,
      { id: "zoom-in", label: "Zoom in", key: "Mod+Alt+=" },
      { id: "zoom-out", label: "Zoom out", key: "Mod+Alt+-" },
      { id: "zoom-reset", label: "Actual size" },
      SEP,
      { id: "fullscreen", label: "Full screen" },
    ] },
    { label: "Insert", mn: "I", items: [
      { id: "link", label: "Link…", key: "Mod+K" },
      { id: "image", label: "Image…" },
      { id: "table", label: "Table…" },
      SEP,
      { id: "insert-codeblock", label: "Code block", key: "Mod+Alt+C" },
      { id: "insert-task", label: "Task list" },
      { id: "hr", label: "Horizontal line" },
      SEP,
      { id: "eq-inline", label: "Inline equation…", key: "Mod+M" },
      { id: "eq-display", label: "Display equation…", key: "Mod+Shift+M" },
      { id: "eq-edit", label: "Edit equation…", key: "Enter", hideKey: false },
      { id: "insert-br", label: "Line break", key: "Shift+Enter" },
      SEP,
      { id: "insert-date", label: "Today's date" },
    ] },
    { label: "Format", mn: "o", items: [
      { id: "bold", label: "Bold", key: "Mod+B" },
      { id: "italic", label: "Italic", key: "Mod+I" },
      { id: "underline", label: "Underline", key: "Mod+U" },
      { id: "strike", label: "Strikethrough", key: "Mod+Shift+X" },
      { id: "code", label: "Inline code", key: "Mod+E" },
      { label: "More text styles", sub: [
        { id: "superscript", label: "Superscript" },
        { id: "subscript", label: "Subscript" },
      ] },
      { label: "Text color", sub: () => colorMenuItems("text") },
      { label: "Text background", sub: () => colorMenuItems("highlight") },
      { label: "Paragraph background", sub: () => colorMenuItems("paragraph") },
      SEP,
      { label: "Paragraph styles", sub: [
        { id: "p", label: "Normal text", key: "Mod+Alt+0", radio: true },
        { id: "h1", label: "Heading 1", key: "Mod+Alt+1", radio: true },
        { id: "h2", label: "Heading 2", key: "Mod+Alt+2", radio: true },
        { id: "h3", label: "Heading 3", key: "Mod+Alt+3", radio: true },
        { id: "h4", label: "Heading 4", key: "Mod+Alt+4", radio: true },
        { id: "h5", label: "Heading 5", key: "Mod+Alt+5", radio: true },
        { id: "h6", label: "Heading 6", key: "Mod+Alt+6", radio: true },
      ] },
      { label: "Align", sub: [
        { id: "para-left", label: "Left", key: "Mod+Shift+L", radio: true },
        { id: "para-center", label: "Center", key: "Mod+Shift+E", radio: true },
        { id: "para-right", label: "Right", key: "Mod+Shift+R", radio: true },
        { id: "para-justify", label: "Justified", key: "Mod+Shift+J", radio: true },
      ] },
      { id: "quote", label: "Block quote", key: "Mod+Shift+B" },
      { id: "codeblock", label: "Code block", key: "Mod+Alt+C" },
      { id: "code-lang", label: "Code block language…" },
      SEP,
      { id: "ul", label: "Bulleted list", key: "Mod+Shift+8" },
      { id: "ol", label: "Numbered list", key: "Mod+Shift+7" },
      { id: "task", label: "Task list", key: "Mod+Shift+9" },
      { id: "indent", label: "Increase indent", key: "Mod+]" },
      { id: "outdent", label: "Decrease indent", key: "Mod+[" },
      SEP,
      { id: "clear", label: "Clear formatting", key: "Mod+Space" },
    ] },
    { label: "Table", mn: "T", items: [
      { id: "table", label: "Insert table…" },
      SEP,
      { id: "row-above", label: "Insert row above" },
      { id: "row-below", label: "Insert row below" },
      { id: "col-left", label: "Insert column left" },
      { id: "col-right", label: "Insert column right" },
      SEP,
      { label: "Align column", sub: [
        { id: "align-left", label: "Left" },
        { id: "align-center", label: "Center" },
        { id: "align-right", label: "Right" },
        { id: "align-none", label: "Default" },
      ] },
      SEP,
      { id: "del-row", label: "Delete row" },
      { id: "del-col", label: "Delete column" },
      { id: "del-table", label: "Delete table" },
    ] },
    { label: "Help", mn: "H", items: [
      { id: "shortcuts", label: "Keyboard shortcuts" },
      { id: "cheatsheet", label: "Markdown cheat sheet" },
      SEP,
      { id: "about", label: "About mdedit" },
    ] },
  ];

  function walkItems(items, fn) {
    (typeof items === "function" ? items() : items).forEach((it) => { if (it.sep) return; if (it.sub) walkItems(it.sub, fn); else fn(it); });
  }

  function recentItems() {
    const cur = state.gh ? "gh:" + JSON.stringify({ owner: state.gh.owner, repo: state.gh.repo, branch: state.gh.branch, path: state.gh.path }) : state.path;
    const list = (state.recent || []).filter((p) => p !== cur).slice(0, 10);
    if (!list.length) return [{ empty: true, label: "No recent files" }];
    return list.map((p) => {
      if (p.startsWith("gh:")) {
        try {
          const t = JSON.parse(p.slice(3));
          return { label: basename(t.path) + "  —  " + t.owner + "/" + t.repo + " (" + t.branch + ")", hint: "GitHub: " + t.path, action: () => openPath(p) };
        } catch (e) { return { empty: true, label: "?" }; }
      }
      return { label: basename(p), hint: dirname(p), action: () => openPath(p) };
    });
  }

  const menubar = $("#menubar");
  let openMenu = null; // { index, el, title, subEl }

  MENUS.forEach((m, i) => {
    const b = document.createElement("button");
    b.className = "menu-title";
    b.setAttribute("role", "menuitem");
    b.setAttribute("aria-haspopup", "true");
    const k = m.label.indexOf(m.mn);
    b.innerHTML = k >= 0 ? esc(m.label.slice(0, k)) + "<u>" + esc(m.mn) + "</u>" + esc(m.label.slice(k + 1)) : esc(m.label);
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (openMenu && openMenu.index === i) closeMenus(); else showMenu(i);
    });
    b.addEventListener("mouseenter", () => { if (openMenu && openMenu.index !== i) showMenu(i); });
    menubar.appendChild(b);
  });

  function buildMenu(items, isSub) {
    const el = document.createElement("div");
    el.className = "menu";
    el.setAttribute("role", "menu");
    const arr = typeof items === "function" ? items() : items;
    arr.forEach((it) => {
      if (it.sep) { const s = document.createElement("div"); s.className = "menu-sep"; el.appendChild(s); return; }
      if (it.empty) { const s = document.createElement("div"); s.className = "menu-empty"; s.textContent = it.label; el.appendChild(s); return; }
      const row = document.createElement("div");
      row.className = "menu-item";
      row.setAttribute("role", "menuitem");
      const c = it.id ? CMD[it.id] : null;
      const enabled = !c || !c.enabled || c.enabled();
      const checked = c && c.checked ? c.checked() : (c && c.active ? c.active() : false);
      if (!enabled) row.classList.add("disabled");
      row.innerHTML = `<span class="check">${checked ? (it.radio ? "●" : "✓") : ""}</span><span class="label"></span>` +
        (it.key && !it.hideKey ? `<span class="key">${esc(keyLabel(it.key))}</span>` : "") +
        (it.sub ? '<span class="arrow">▸</span>' : "");
      row.querySelector(".label").textContent = it.label;
      if (it.swatch) {
        const sw = document.createElement("span");
        sw.className = "swatch" + (it.swatch === "default" ? " swatch-default" : "");
        if (it.swatch !== "default") sw.style.background = it.swatch;
        row.querySelector(".label").prepend(sw);
      }
      if (it.hint) row.title = it.hint;
      row.__item = it;
      row.addEventListener("mouseenter", () => { activateRow(el, row); if (it.sub) openSub(row, it); else closeSub(el); });
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", () => activate(row));
      el.appendChild(row);
    });
    el.addEventListener("mousedown", (e) => e.preventDefault());
    void isSub;
    return el;
  }

  function activateRow(menuEl, row) {
    $$(".menu-item.active", menuEl).forEach((r) => r.classList.remove("active"));
    if (row) { row.classList.add("active"); row.scrollIntoView({ block: "nearest" }); }
  }

  function activate(row) {
    const it = row.__item;
    if (row.classList.contains("disabled")) return;
    if (it.sub) { openSub(row, it); return; }
    closeMenus();
    if (it.action) it.action(); else run(it.id);
  }

  function openSub(row, it) {
    const menuEl = row.parentNode;
    if (menuEl.__sub && menuEl.__sub.__row === row) return;
    closeSub(menuEl);
    const sub = buildMenu(it.sub, true);
    sub.__row = row;
    sub.__parentMenu = menuEl;
    document.body.appendChild(sub);
    const rr = row.getBoundingClientRect();
    let left = rr.right - 4, top = rr.top - 6;
    const w = sub.offsetWidth, h = sub.offsetHeight;
    if (left + w > innerWidth - 8) left = rr.left - w + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, innerHeight - h - 8);
    sub.style.left = Math.max(4, left) + "px"; sub.style.top = top + "px";
    sub.style.maxHeight = (innerHeight - top - 8) + "px";
    menuEl.__sub = sub;
  }
  function closeSub(menuEl) {
    if (menuEl.__sub) { closeSub(menuEl.__sub); menuEl.__sub.remove(); menuEl.__sub = null; }
  }

  function showMenu(i) {
    const keepStash = openMenu !== null;
    closeMenus(true);
    if (!keepStash && state.mode !== "source") stashSelection();
    const title = menubar.children[i];
    const el = buildMenu(MENUS[i].items);
    document.body.appendChild(el);
    const r = title.getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(r.left, innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top = r.bottom + 2 + "px";
    el.style.maxHeight = Math.max(120, innerHeight - r.bottom - 10) + "px";
    title.classList.add("open");
    openMenu = { index: i, el, title };
  }

  function closeMenus(keep) {
    if (!openMenu) return;
    closeSub(openMenu.el);
    openMenu.el.remove();
    openMenu.title.classList.remove("open");
    openMenu = null;
    document.body.classList.remove("show-mnemonics");
    if (!keep && state.mode !== "source" && savedRange && !dialogStack.length) {
      // restore editor focus and selection after the menu closes
      if (document.activeElement !== editor && document.activeElement !== $("#find-input") && document.activeElement !== $("#replace-input")) restoreStash();
    }
  }

  document.addEventListener("mousedown", (e) => {
    if (!openMenu) return;
    if (e.target.closest(".menu") || e.target.closest(".menu-title")) return;
    closeMenus();
  });
  window.addEventListener("blur", () => closeMenus(true));
  window.addEventListener("resize", () => closeMenus(true));

  function menuKeys(e) {
    if (!openMenu) return false;
    // deepest open menu
    let menuEl = openMenu.el;
    while (menuEl.__sub) menuEl = menuEl.__sub;
    const rows = $$(".menu-item:not(.disabled)", menuEl);
    const cur = rows.findIndex((r) => r.classList.contains("active"));
    switch (e.key) {
      case "Escape":
        if (menuEl !== openMenu.el) { closeSub(menuEl.__parentMenu); } else closeMenus();
        return true;
      case "ArrowDown": activateRow(menuEl, rows[(cur + 1) % rows.length]); return true;
      case "ArrowUp": activateRow(menuEl, rows[(cur - 1 + rows.length) % rows.length]); return true;
      case "ArrowRight":
        if (cur >= 0 && rows[cur].__item.sub) { openSub(rows[cur], rows[cur].__item); const s = rows[cur].parentNode.__sub; activateRow(s, $(".menu-item:not(.disabled)", s)); }
        else showMenu((openMenu.index + 1) % MENUS.length), activateRow(openMenu.el, $(".menu-item:not(.disabled)", openMenu.el));
        return true;
      case "ArrowLeft":
        if (menuEl !== openMenu.el) closeSub(menuEl.__parentMenu);
        else showMenu((openMenu.index - 1 + MENUS.length) % MENUS.length), activateRow(openMenu.el, $(".menu-item:not(.disabled)", openMenu.el));
        return true;
      case "Enter": case " ":
        if (cur >= 0) activate(rows[cur]);
        return true;
      default: return e.key.length === 1 || e.key === "Tab";
    }
  }

  /* ================================================================== */
  /* Toolbar                                                             */
  /* ================================================================== */
  const ICONS = {
    new: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
    open: '<path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
    save: '<path d="M5 3h11l3 3v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z"/><path d="M8 3v5h7V3M8 20v-6h8v6"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
    code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="1"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
    table: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/>',
    hr: '<path d="M3 12h18"/><path d="M7 6h10M7 18h10" opacity=".35"/>',
    "eq-inline": '<path d="M17 5H7l6 7-6 7h10"/>',
    ul: '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
    ol: '<path d="M10 6h11M10 12h11M10 18h11M4 4v4M3 8h2M3 13.5a1 1 0 0 1 2 0c0 1-2 1.5-2 2.5h2"/>',
    task: '<rect x="3" y="4" width="6" height="6" rx="1"/><path d="m4.5 7 1 1 2-2M12 7h9M12 17h9"/><rect x="3" y="14" width="6" height="6" rx="1"/>',
    quote: '<path d="M7 7H4v5h3l-1 5M17 7h-3v5h3l-1 5"/>',
    codeblock: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m9 10-2 2 2 2M15 10l2 2-2 2"/>',
    indent: '<path d="M3 5h18M11 10h10M11 14h10M3 19h18M3 9l3 3-3 3"/>',
    outdent: '<path d="M3 5h18M11 10h10M11 14h10M3 19h18M7 9l-3 3 3 3"/>',
    clear: '<path d="M6 5h12M12 5 9 19M14 14l6 6M20 14l-6 6"/>',
    "para-left": '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
    "para-center": '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
    "para-right": '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
    "para-justify": '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
    find: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
    source: '<path d="M4 5h16v14H4z"/><path d="m9 10-2 2 2 2M15 10l2 2-2 2"/>',
    split: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M12 4v16"/>',
  };
  const TOOLBAR = [
    ["new", "New document"], ["open", "Open…"], ["save", "Save"], "|",
    ["undo", "Undo"], ["redo", "Redo"], "|",
    "block", "|",
    ["bold", "Bold", "B"], ["italic", "Italic", "I"], ["underline", "Underline", "U"], ["strike", "Strikethrough", "S"], ["code", "Inline code"], "|",
    ["link", "Insert link"], ["image", "Insert image"], ["table", "Insert table"], ["hr", "Horizontal line"], ["eq-inline", "Insert equation"], "|",
    ["ul", "Bulleted list"], ["ol", "Numbered list"], ["task", "Task list"], ["quote", "Block quote"], ["codeblock", "Code block"], "|",
    ["para-left", "Align left"], ["para-center", "Center"], ["para-right", "Align right"], ["para-justify", "Justify"], "|",
    ["outdent", "Decrease indent"], ["indent", "Increase indent"], ["clear", "Clear formatting"], "|",
    ["find", "Find and replace"], ["mode-split", "Split view", null, "split"], ["toggle-source", "Markdown source", null, "source"],
  ];
  const toolbar = $("#toolbar");
  const keyFor = {};
  MENUS.forEach((m) => walkItems(m.items, (it) => { if (it.key && it.id && !keyFor[it.id]) keyFor[it.id] = it.key; }));

  TOOLBAR.forEach((t) => {
    if (t === "|") { const s = document.createElement("span"); s.className = "tb-sep"; toolbar.appendChild(s); return; }
    if (t === "block") {
      const sel = document.createElement("select");
      sel.className = "tb-select"; sel.id = "tb-block"; sel.title = "Paragraph style";
      sel.innerHTML = '<option value="p">Normal text</option>' +
        [1, 2, 3, 4, 5, 6].map((n) => `<option value="h${n}">Heading ${n}</option>`).join("") +
        '<option value="pre">Code block</option>';
      sel.addEventListener("mousedown", () => { if (state.mode !== "source") stashSelection(); });
      sel.addEventListener("change", () => {
        restoreStash();
        const v = sel.value;
        if (v === "pre") { if (!inSel("pre")) toggleCodeBlock(); }
        else setBlock(v === blockType() && v !== "p" ? "p" : v);
        if (v !== "pre" && inSel("pre")) { /* handled in setBlock */ }
        editor.focus();
      });
      toolbar.appendChild(sel);
      return;
    }
    const [id, title, glyph, icon] = t;
    const b = document.createElement("button");
    b.className = "tb-btn"; b.dataset.cmd = id === "find" ? "replace" : id;
    const k = keyFor[b.dataset.cmd];
    b.title = title + (k ? " (" + keyLabel(k) + ")" : "");
    b.setAttribute("aria-label", title);
    if (glyph) {
      const style = { B: "", I: "font-style:italic", U: "text-decoration:underline", S: "text-decoration:line-through" }[glyph];
      b.innerHTML = `<span class="glyph" style="${style}">${glyph}</span>`;
    } else b.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[icon || id]}</svg>`;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => { savedRange = selRange() ? null : savedRange; run(b.dataset.cmd); });
    toolbar.appendChild(b);
  });

  let tbRaf = 0;
  function updateToolbarState() {
    cancelAnimationFrame(tbRaf);
    if (state.stopped) return;
    tbRaf = requestAnimationFrame(() => {
      if (state.stopped) return;
      const richMode = state.mode !== "source";
      $$(".tb-btn", toolbar).forEach((b) => {
        const c = CMD[b.dataset.cmd]; if (!c) return;
        b.disabled = !!(c.enabled && !c.enabled());
        let on = false;
        if (c.active) on = richMode && document.activeElement === editor && c.active();
        else if (b.dataset.cmd === "mode-split") on = state.mode === "split";
        else if (b.dataset.cmd === "toggle-source") on = state.mode === "source";
        b.classList.toggle("on", !!on);
      });
      const sel = $("#tb-block");
      sel.disabled = !richMode;
      const bt = richMode ? blockType() || "p" : "p";
      sel.value = bt;
      const names = { p: "Paragraph", pre: "Code block" };
      let label = names[bt] || "Heading " + bt.slice(1);
      if (richMode) {
        if (inSel("li")) label = inSel("li.task") ? "Task list item" : "List item";
        if (inSel("td,th")) label = "Table cell";
        const sm = selectedMath();
        if (sm) label = (sm.classList.contains("math-display") ? "Display equation" : "Inline equation") + " · Enter or double-click to edit";
        if (inSel("blockquote")) label += " (quote)";
        if (bt === "pre") { const r = selRange(); const pre = r && closestEl(r.startContainer, "pre"); if (pre && pre.dataset.lang) label += " · " + pre.dataset.lang; }
      } else label = "Markdown";
      $("#st-block").textContent = label;
    });
  }

  /* ================================================================== */
  /* Global keyboard shortcuts                                           */
  /* ================================================================== */
  function comboOf(e) {
    const parts = [];
    if (isMac ? e.metaKey : e.ctrlKey) parts.push("Mod");
    if (isMac && e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    let k = e.key;
    if (e.code && /^Digit\d$/.test(e.code)) k = e.code.slice(5);
    else if (e.code === "Equal") k = "=";
    else if (e.code === "Minus") k = "-";
    else if (e.code === "Slash") k = "/";
    else if (e.code === "Backslash") k = "\\";
    else if (e.code === "BracketLeft") k = "[";
    else if (e.code === "BracketRight") k = "]";
    else if (e.code === "Period") k = ".";
    else if (e.code && /^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
    else if (e.code === "Space") k = "Space";
    else if (k.length === 1) k = k.toUpperCase();
    parts.push(k);
    return parts.join("+");
  }

  const SHORTCUTS = {};
  MENUS.forEach((m) => walkItems(m.items, (it) => { if (it.key && it.id && !/Enter$/.test(it.key) && !["Mod+X", "Mod+C", "Mod+V", "Mod+A", "Mod+Shift+V"].includes(it.key)) SHORTCUTS[it.key] = it.id; }));
  Object.assign(SHORTCUTS, { "Mod+Shift+Z": "redo", "Mod+Y": "redo", "Mod+Alt+F": "replace", "Mod+Shift+=": "zoom-in" });

  document.addEventListener("keydown", (e) => {
    if (dialogStack.length) return;
    if (menuKeys(e)) { e.preventDefault(); return; }
    if (e.key === "Alt" && !e.repeat) { document.body.classList.add("show-mnemonics"); }
    // Alt+letter opens a menu
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Key[A-Z]$/.test(e.code)) {
      const letter = e.code.slice(3).toLowerCase();
      const i = MENUS.findIndex((m) => m.mn.toLowerCase() === letter);
      if (i >= 0) { e.preventDefault(); showMenu(i); activateRow(openMenu.el, $(".menu-item:not(.disabled)", openMenu.el)); return; }
    }
    if (e.key === "Escape" && !$("#findbar").hidden) { e.preventDefault(); closeFind(); return; }
    const combo = comboOf(e);
    if (combo === "Mod+Shift+V" && document.activeElement === editor) { plainPasteNext = true; return; }
    const id = SHORTCUTS[combo];
    if (!id) return;
    // in the source textarea leave text-editing keys to the browser
    if (document.activeElement === source && ["undo", "redo", "bold", "italic", "underline"].includes(id)) {
      if (id === "bold" || id === "italic") { e.preventDefault(); wrapSource(id === "bold" ? "**" : "*"); }
      return;
    }
    const inFind = document.activeElement === $("#find-input") || document.activeElement === $("#replace-input");
    if (inFind && ["undo", "redo", "bold", "italic", "underline", "strike", "code"].includes(id)) return;
    e.preventDefault();
    savedRange = selRange() ? null : savedRange;
    run(id);
  });
  document.addEventListener("keyup", (e) => { if (e.key === "Alt") document.body.classList.remove("show-mnemonics"); });

  function wrapSource(d) {
    const s = source.selectionStart, en = source.selectionEnd;
    const t = source.value.slice(s, en);
    document.execCommand("insertText", false, d + t + d);
    source.setSelectionRange(s + d.length, s + d.length + t.length);
  }

  window.addEventListener("beforeunload", (e) => {
    if (state.dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  /* ================================================================== */
  /* Start up                                                            */
  /* ================================================================== */
  async function init() {
    loadPrefs();
    document.execCommand("defaultParagraphSeparator", false, "p");
    document.execCommand("styleWithCSS", false, false);
    document.body.classList.add("mode-rich");
    applyView();
    let data;
    try {
      data = await api("/api/state" + (location.search.indexOf("blank=1") >= 0 ? "?blank=1" : ""));
    } catch (err) {
      toast(err.message, true);
      data = { content: "", path: null, recent: [], cwd: "", home: "", sep: "/" };
    }
    state.cwd = data.cwd; state.home = data.home; state.sep = data.sep || "/"; state.recent = data.recent || [];
    state.version = data.version;
    loadDocument(data.content, data.path, data.mtime);
    if (data.initialUrl) openGitHubUrl(data.initialUrl, true);
    startTabSignals();
    if (window.MDEquation) MDEquation.whenReady(() => { MDEquation.renderAll(editor); history.reset(); refreshAll(); });
    if (data.loadError) toast("Could not read the file: " + data.loadError, true);
    if (data.path && !data.mtime && !data.loadError) $("#st-msg").textContent = "New file — it will be created when you save.";
    history.reset();
  }

  init();
})();
