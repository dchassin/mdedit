/*
 * mdedit markdown engine
 *
 *   MD.parse(markdown, options)  -> HTML string
 *   MD.serialize(domNode)        -> markdown string
 *
 * Supports a practical subset of CommonMark + GitHub Flavored Markdown:
 * ATX/setext headings, paragraphs, emphasis, strong, strikethrough, inline
 * code, links (inline, reference, autolink), images, block quotes, ordered,
 * unordered and task lists (nested), fenced and indented code blocks,
 * horizontal rules, tables with alignment, hard line breaks, a small
 * whitelist of inline HTML tags (u, sub, sup, mark, kbd, br), and TeX math:
 * $inline$, $$display$$ (inline or as a block) and ```math fenced blocks.
 *
 * Text color and text background, which Markdown lacks, use inline HTML:
 * <span style="color: #rrggbb; background-color: #rrggbb">text</span> (either
 * property alone too; also read: <font color="...">). Only plain color values
 * are kept: #rgb, #rrggbb, rgb(r, g, b) or a color name; #rrggbb is written.
 *
 * Paragraph alignment and background, which Markdown lacks, use a div:
 *   <div align="center" style="background-color: #rrggbb">   (either attribute alone too;
 *                                                             align: left, center, right, justify)
 *   (blank line, Markdown blocks, blank line)
 *   </div>
 * and the one-line forms <p align="...">text</p> and <h1 align="...">text</h1>.
 * They parse to <div data-align data-bg style="text-align;background-color"> around
 * the blocks; the serializer groups consecutive blocks that have the same
 * alignment and background into one such div.
 *
 * Math is parsed into placeholder elements that carry the TeX source:
 *   <span class="math" data-tex="...">...</span>        inline ($...$)
 *   <span class="math" data-display="true" ...>         $$...$$ inside a paragraph
 *   <div class="math-display" data-tex="...">...</div>  block ($$ ... $$ or ```math)
 * The editor renders them with MathJax; the serializer reads data-tex only.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MD = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ------------------------------------------------------------------ */
  /* Helpers                                                            */
  /* ------------------------------------------------------------------ */

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  var PUNCT = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
  function isPunct(c) { return c !== undefined && PUNCT.indexOf(c) >= 0; }
  function isSpace(c) { return c === undefined || /\s/.test(c); }
  function isWord(c) { return c !== undefined && /[A-Za-z0-9À-￿]/.test(c); }

  var INLINE_TAGS = ["u", "sub", "sup", "mark", "kbd", "br", "ins"];

  function safeUrl(url) {
    var u = url.trim();
    if (/^\s*(javascript|vbscript|data):/i.test(u) && !/^data:image\//i.test(u)) return "#";
    return u;
  }

  function expandTabs(line) {
    if (line.indexOf("\t") < 0) return line;
    var out = "";
    for (var i = 0; i < line.length; i++) {
      var c = line[i];
      if (c === "\t") { var n = 4 - (out.length % 4); out += "    ".slice(0, n); }
      else out += c;
    }
    return out;
  }

  function indentOf(line) { var m = /^ */.exec(line); return m[0].length; }

  function stripIndent(line, n) {
    var i = 0;
    while (i < n && line[i] === " ") i++;
    return line.slice(i);
  }

  /* ------------------------------------------------------------------ */
  /* Inline parsing                                                     */
  /* ------------------------------------------------------------------ */

  /*
   * Math span starting at s[i] === "$" (pandoc rules): the opening "$" is not
   * followed by a space, the closing "$" is not preceded by a space nor followed
   * by a digit; "$$...$$" is display math. Backslash escapes are skipped.
   * Returns {tex, display, end} or null.
   */
  function mathAt(s, i) {
    if (s[i] !== "$") return null;
    var j;
    if (s[i + 1] === "$") {
      for (j = i + 2; j < s.length; j++) {
        if (s[j] === "\\") { j++; continue; }
        if (s[j] === "$" && s[j + 1] === "$") {
          var dtex = s.slice(i + 2, j);
          return dtex.trim() ? { tex: dtex.trim(), display: true, end: j + 2 } : null;
        }
      }
      return null;
    }
    var next = s[i + 1];
    if (next === undefined || /\s/.test(next)) return null;
    for (j = i + 1; j < s.length; j++) {
      if (s[j] === "\\") { j++; continue; }
      if (s[j] === "\n" && s[j + 1] === "\n") return null;
      if (s[j] === "$") {
        if (s[j + 1] === "$") return null;
        if (!/\s/.test(s[j - 1]) && !/[0-9]/.test(s[j + 1] || "")) return { tex: s.slice(i + 1, j), display: false, end: j + 1 };
      }
    }
    return null;
  }

  function mathSpan(tex, display) {
    return '<span class="math"' + (display ? ' data-display="true"' : "") + ' data-tex="' + esc(tex) + '">' + esc(tex) + "</span>";
  }

  function Inline(refs, opts) { this.refs = refs || {}; this.opts = opts || {}; this.colorSpans = 0; }

  /* A color value that is safe to put in a style attribute, as #rrggbb (or a color name), or "" */
  var COLOR_NAMES = /^(black|white|gray|grey|silver|red|maroon|orange|yellow|olive|lime|green|teal|aqua|cyan|blue|navy|purple|fuchsia|magenta|pink|brown|gold|indigo|violet|darkred|darkgreen|darkblue|darkorange|crimson|tomato|coral|salmon|orchid|plum|tan|chocolate|sienna|steelblue|royalblue|slategray|dimgray|darkgray|lightgray)$/i;
  function hexColor(c) {
    c = String(c || "").trim().toLowerCase();
    var m;
    if ((m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(c))) return "#" + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
    if (/^#[0-9a-f]{6}$/.test(c)) return c;
    if ((m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(c))) {
      if (m[4] !== undefined && parseFloat(m[4]) === 0) return "";
      return "#" + [m[1], m[2], m[3]].map(function (v) { return ("0" + Math.min(255, +v).toString(16)).slice(-2); }).join("");
    }
    return COLOR_NAMES.test(c) ? c : "";
  }

  /* color and background-color of a style attribute; null if it holds anything else */
  function colorStyle(style) {
    var out = { color: "", bg: "" }, any = false;
    var decls = String(style || "").split(";");
    for (var k = 0; k < decls.length; k++) {
      var d = decls[k].trim();
      if (!d) continue;
      var mm = /^([a-z-]+)\s*:\s*(.+)$/i.exec(d);
      if (!mm) return null;
      var prop = mm[1].toLowerCase(), val = hexColor(mm[2]);
      if (!val) return null;
      if (prop === "color") out.color = val;
      else if (prop === "background-color" || prop === "background") out.bg = val;
      else return null;
      any = true;
    }
    return any ? out : null;
  }

  /* align and background of <div align="..." style="background-color: ..."> attributes; null if invalid */
  function divAttrs(attrs) {
    var out = { align: "", bg: "" }, re = /\s+(align|style)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi, mm, seen = false;
    while ((mm = re.exec(attrs))) {
      var val = mm[3] !== undefined ? mm[3] : mm[4] !== undefined ? mm[4] : mm[5];
      if (mm[1].toLowerCase() === "align") {
        var a = val.trim().toLowerCase();
        if (!/^(left|center|right|justify)$/.test(a)) return null;
        if (a !== "left") out.align = a;
      } else {
        var cs = colorStyle(val);
        if (!cs || cs.color) return null;
        out.bg = cs.bg;
      }
      seen = true;
    }
    return seen ? out : null;
  }

  // Find closing backtick run of exactly n backticks starting at i.
  function findCodeClose(s, i, n) {
    while (i < s.length) {
      if (s[i] === "`") {
        var j = i; while (j < s.length && s[j] === "`") j++;
        if (j - i === n) return i;
        i = j;
      } else i++;
    }
    return -1;
  }

  // Find the matching close bracket for an open '[' at position i.
  function findBracketClose(s, i) {
    var depth = 0;
    for (var j = i; j < s.length; j++) {
      var c = s[j];
      if (c === "\\") { j++; continue; }
      if (c === "`") {
        var k = j; while (k < s.length && s[k] === "`") k++;
        var close = findCodeClose(s, k, k - j);
        if (close >= 0) { j = close + (k - j) - 1; continue; }
        j = k - 1; continue;
      }
      if (c === "[") depth++;
      else if (c === "]") { depth--; if (depth === 0) return j; }
    }
    return -1;
  }

  // Parse "(dest "title")" starting at position i (s[i] === '(').
  function parseLinkTail(s, i) {
    if (s[i] !== "(") return null;
    var j = i + 1;
    while (j < s.length && /[ \t\n]/.test(s[j])) j++;
    var dest = "";
    if (s[j] === "<") {
      var e = s.indexOf(">", j);
      if (e < 0) return null;
      dest = s.slice(j + 1, e); j = e + 1;
    } else {
      var depth = 0, start = j;
      while (j < s.length) {
        var c = s[j];
        if (c === "\\" && isPunct(s[j + 1])) { j += 2; continue; }
        if (c === "(") depth++;
        else if (c === ")") { if (depth === 0) break; depth--; }
        else if (/\s/.test(c)) break;
        j++;
      }
      dest = s.slice(start, j).replace(/\\([!-\/:-@\[-`{-~])/g, "$1");
    }
    while (j < s.length && /[ \t\n]/.test(s[j])) j++;
    var title = null;
    if (s[j] === '"' || s[j] === "'" || s[j] === "(") {
      var q = s[j] === "(" ? ")" : s[j];
      var k = j + 1, t = "";
      while (k < s.length && s[k] !== q) {
        if (s[k] === "\\" && isPunct(s[k + 1])) { t += s[k + 1]; k += 2; continue; }
        t += s[k]; k++;
      }
      if (k >= s.length) return null;
      title = t; j = k + 1;
      while (j < s.length && /[ \t\n]/.test(s[j])) j++;
    }
    if (s[j] !== ")") return null;
    return { dest: dest, title: title, end: j + 1 };
  }

  function normRef(label) { return label.trim().replace(/\s+/g, " ").toLowerCase(); }

  // Find closing delimiter for emphasis.
  function findEmphClose(s, from, ch, n) {
    var i = from;
    while (i < s.length) {
      var c = s[i];
      if (c === "\\") { i += 2; continue; }
      if (c === "`") {
        var k = i; while (k < s.length && s[k] === "`") k++;
        var close = findCodeClose(s, k, k - i);
        i = close >= 0 ? close + (k - i) : k;
        continue;
      }
      if (c === "[" ) {
        // skip over links so delimiters inside URLs do not match
        var b = findBracketClose(s, i);
        if (b > 0 && s[b + 1] === "(") {
          var tail = parseLinkTail(s, b + 1);
          if (tail) { i = tail.end; continue; }
        }
      }
      if (c === "$") {
        var mspan = mathAt(s, i);
        if (mspan) { i = mspan.end; continue; }
      }
      if (c === ch) {
        var j = i; while (j < s.length && s[j] === ch) j++;
        var run = j - i;
        var prev = s[i - 1], next = s[j];
        var canClose = !isSpace(prev) && (ch !== "_" || !isWord(next));
        if (canClose && run === n) return i;
        if (canClose && run > n && n < 3 && ch !== "~") {
          // e.g. "*a **b***": closing run longer than needed
          if (run === 3) return i + (run - n);
        }
        i = j; continue;
      }
      i++;
    }
    return -1;
  }

  Inline.prototype.parse = function (s) {
    var out = "", i = 0, n = s.length;
    while (i < n) {
      var c = s[i];

      // Backslash escapes and hard breaks
      if (c === "\\") {
        if (s[i + 1] === "\n") { out += "<br>"; i += 2; continue; }
        if (isPunct(s[i + 1])) { out += esc(s[i + 1]); i += 2; continue; }
        out += "\\"; i++; continue;
      }

      // Code spans
      if (c === "`") {
        var j = i; while (j < n && s[j] === "`") j++;
        var run = j - i;
        var close = findCodeClose(s, j, run);
        if (close >= 0) {
          var code = s.slice(j, close).replace(/\n/g, " ");
          if (/^ .* $/.test(code) && code.trim() !== "") code = code.slice(1, -1);
          out += "<code>" + esc(code) + "</code>";
          i = close + run; continue;
        }
        out += esc(s.slice(i, j)); i = j; continue;
      }

      // Images and links
      if ((c === "!" && s[i + 1] === "[") || c === "[") {
        var isImg = c === "!";
        var open = isImg ? i + 1 : i;
        var bclose = findBracketClose(s, open);
        if (bclose > 0) {
          var label = s.slice(open + 1, bclose);
          var dest = null, title = null, end = -1;
          var tail = s[bclose + 1] === "(" ? parseLinkTail(s, bclose + 1) : null;
          if (tail) { dest = tail.dest; title = tail.title; end = tail.end; }
          else {
            var refLabel = label, after = bclose + 1;
            if (s[bclose + 1] === "[") {
              var rc = s.indexOf("]", bclose + 2);
              if (rc > 0) {
                var l2 = s.slice(bclose + 2, rc);
                if (l2.trim()) refLabel = l2;
                after = rc + 1;
              }
            }
            var ref = this.refs[normRef(refLabel)];
            if (ref) { dest = ref.dest; title = ref.title; end = after; }
          }
          if (end > 0) {
            if (isImg) {
              var src = safeUrl(dest);
              var shown = this.opts.resolveImage ? this.opts.resolveImage(src) : src;
              out += '<img src="' + esc(shown) + '"' + (shown !== src ? ' data-src="' + esc(src) + '"' : "") +
                ' alt="' + esc(plainText(label)) + '"' + (title ? ' title="' + esc(title) + '"' : "") + ">";
            } else {
              out += '<a href="' + esc(safeUrl(dest)) + '"' + (title ? ' title="' + esc(title) + '"' : "") + ">" +
                this.parse(label) + "</a>";
            }
            i = end; continue;
          }
        }
        out += esc(c); i++; continue;
      }

      // Autolinks and whitelisted inline HTML
      if (c === "<") {
        var rest = s.slice(i);
        var m = /^<((?:https?|ftp|mailto):[^\s<>]+)>/i.exec(rest);
        if (m) { out += '<a href="' + esc(m[1]) + '">' + esc(m[1].replace(/^mailto:/i, "")) + "</a>"; i += m[0].length; continue; }
        m = /^<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/.exec(rest);
        if (m) { out += '<a href="mailto:' + esc(m[1]) + '">' + esc(m[1]) + "</a>"; i += m[0].length; continue; }
        // text color: <span style="color: ...">, <font color="..."> and their closing tags
        var cst = null;
        m = /^<span\s+style\s*=\s*(["'])([^"']*)\1\s*>/i.exec(rest);
        if (m) cst = colorStyle(m[2]);
        else if ((m = /^<font\s+color\s*=\s*(["']?)([^"'\s>]+)\1\s*>/i.exec(rest)) && hexColor(m[2])) cst = { color: hexColor(m[2]), bg: "" };
        if (m && cst) {
          out += '<span style="' + [cst.color ? "color:" + cst.color : "", cst.bg ? "background-color:" + cst.bg : ""].filter(Boolean).join(";") + '">';
          this.colorSpans++; i += m[0].length; continue;
        }
        m = /^<\/(span|font)\s*>/i.exec(rest);
        if (m && this.colorSpans > 0) { out += "</span>"; this.colorSpans--; i += m[0].length; continue; }
        m = /^<(\/?)([a-z]+)\s*(\/?)>/i.exec(rest);
        if (m && INLINE_TAGS.indexOf(m[2].toLowerCase()) >= 0) {
          var tag = m[2].toLowerCase();
          out += tag === "br" ? "<br>" : "<" + m[1] + tag + ">";
          i += m[0].length; continue;
        }
        out += "&lt;"; i++; continue;
      }

      // TeX math
      if (c === "$") {
        var mt = mathAt(s, i);
        if (mt) { out += mathSpan(mt.tex.replace(/\s*\n\s*/g, " "), mt.display); i = mt.end; continue; }
        out += "$"; i++; continue;
      }

      // Emphasis, strong, strikethrough
      if (c === "*" || c === "_" || c === "~") {
        var k = i; while (k < n && s[k] === c) k++;
        var len = k - i;
        var next = s[k], prev = s[i - 1];
        var canOpen = !isSpace(next) && (c !== "_" || !isWord(prev));
        if (c === "~") {
          if (len === 2 && canOpen) {
            var cl = findEmphClose(s, k, "~", 2);
            if (cl > k) { out += "<del>" + this.parse(s.slice(k, cl)) + "</del>"; i = cl + 2; continue; }
          }
          out += s.slice(i, k); i = k; continue;
        }
        if (canOpen && len <= 3) {
          var want = len;
          var cl2 = findEmphClose(s, k, c, want);
          if (cl2 > k) {
            var inner = this.parse(s.slice(k, cl2));
            if (want === 1) out += "<em>" + inner + "</em>";
            else if (want === 2) out += "<strong>" + inner + "</strong>";
            else out += "<strong><em>" + inner + "</em></strong>";
            i = cl2 + want; continue;
          }
          // Try a shorter opener (e.g. "**a*" -> "*" + "<em>a</em>")
          if (len > 1) {
            var cl3 = findEmphClose(s, i + 1, c, 1);
            if (cl3 > i + 1 && !isSpace(s[i + 1])) {
              out += esc(c); i++; continue;
            }
          }
        }
        out += esc(s.slice(i, k)); i = k; continue;
      }

      // Hard line break: two or more spaces before newline
      if (c === " ") {
        var sp = i; while (sp < n && s[sp] === " ") sp++;
        if (s[sp] === "\n" && sp - i >= 2) { out += "<br>"; i = sp + 1; continue; }
        if (s[sp] === "\n") { i = sp; continue; }
        out += s.slice(i, sp); i = sp; continue;
      }

      if (c === "\n") { out += "\n"; i++; while (s[i] === " ") i++; continue; }

      out += esc(c); i++;
    }
    return out;
  };

  function plainText(md) {
    return md.replace(/[*_~`]/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\\(.)/g, "$1");
  }

  /* ------------------------------------------------------------------ */
  /* Block parsing                                                      */
  /* ------------------------------------------------------------------ */

  var RE = {
    blank: /^\s*$/,
    atx: /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
    hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
    fence: /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/,
    mathBlock: /^ {0,3}\$\$/,
    alignOpen: /^ {0,3}<div((?:\s+(?:align|style)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))+)\s*>\s*$/i,
    alignLine: /^ {0,3}<(p|h[1-6])\s+align\s*=\s*["']?(left|center|right|justify)["']?\s*>(.*?)<\/\1>\s*$/i,
    quote: /^ {0,3}> ?/,
    bullet: /^( {0,3})([-*+])( +|$)(.*)$/,
    ordered: /^( {0,3})(\d{1,9})([.)])( +|$)(.*)$/,
    setext: /^ {0,3}(=+|-+)[ \t]*$/,
    tableDelim: /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/,
    refDef: /^ {0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/
  };

  function splitRow(line) {
    var s = line.trim();
    if (s[0] === "|") s = s.slice(1);
    if (s[s.length - 1] === "|" && s[s.length - 2] !== "\\") s = s.slice(0, -1);
    var cells = [], cur = "", inCode = false;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
      if (c === "`") inCode = !inCode;
      if (c === "|" && !inCode) { cells.push(cur.trim()); cur = ""; continue; }
      cur += c;
    }
    cells.push(cur.trim());
    return cells;
  }

  function startsBlock(line) {
    return RE.atx.test(line) || RE.hr.test(line) || RE.fence.test(line) || RE.mathBlock.test(line) ||
      RE.alignOpen.test(line) || RE.alignLine.test(line) ||
      RE.quote.test(line) || /^ {0,3}([-*+]|\d{1,9}[.)]) +\S/.test(line);
  }

  function Parser(opts) { this.opts = opts || {}; this.refs = {}; }

  Parser.prototype.parse = function (src) {
    var lines = src.replace(/\r\n?/g, "\n").split("\n").map(expandTabs);
    // collect reference definitions (outside fenced code)
    var kept = [], inFence = null;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i], f = RE.fence.exec(l);
      if (inFence) { if (f && f[2][0] === inFence[0] && f[2].length >= inFence.length && !f[3]) inFence = null; kept.push(l); continue; }
      if (f) { inFence = f[2]; kept.push(l); continue; }
      var m = RE.refDef.exec(l);
      if (m && (i === 0 || RE.blank.test(lines[i - 1]) || RE.refDef.test(lines[i - 1]))) {
        var key = normRef(m[1]);
        if (!this.refs[key]) this.refs[key] = { dest: m[2], title: m[3] || m[4] || m[5] || null };
        continue;
      }
      kept.push(l);
    }
    this.inline = new Inline(this.refs, this.opts);
    return this.blocks(kept);
  };

  Parser.prototype.blocks = function (lines) {
    var out = [], i = 0, n = lines.length, m;
    while (i < n) {
      var line = lines[i];

      if (RE.blank.test(line)) { i++; continue; }

      // Fenced code
      if ((m = RE.fence.exec(line))) {
        var fence = m[2], ind = m[1].length, lang = m[3] || "", code = [];
        i++;
        while (i < n) {
          var fm = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
          if (fm && fm[1][0] === fence[0] && fm[1].length >= fence.length) { i++; break; }
          code.push(stripIndent(lines[i], ind)); i++;
        }
        if (lang.toLowerCase() === "math") {
          out.push('<div class="math-display" data-fence="math" data-tex="' + esc(code.join("\n").trim()) + '">' +
            esc(code.join("\n").trim()) + "</div>");
          continue;
        }
        out.push("<pre" + (lang ? ' data-lang="' + esc(lang) + '"' : "") + "><code" +
          (lang ? ' class="language-' + esc(lang) + '"' : "") + ">" + esc(code.join("\n")) + "</code></pre>");
        continue;
      }

      // Aligned blocks: <div align="..."> ... </div> (nested divs are counted)
      if ((m = RE.alignOpen.exec(line))) {
        var depth = 1, k2 = i + 1;
        for (; k2 < n; k2++) {
          if (/^ {0,3}<div[\s>]/i.test(lines[k2])) depth++;
          else if (/^ {0,3}<\/div>\s*$/i.test(lines[k2]) && --depth === 0) break;
        }
        var wrap = divAttrs(m[1]);
        if (k2 < n && wrap) {
          var css = [wrap.align ? "text-align:" + wrap.align : "", wrap.bg ? "background-color:" + wrap.bg : ""].filter(Boolean).join(";");
          out.push("<div" + (wrap.align ? ' data-align="' + wrap.align + '"' : "") + (wrap.bg ? ' data-bg="' + wrap.bg + '"' : "") +
            ' style="' + css + '">' + this.blocks(lines.slice(i + 1, k2)) + "</div>");
          i = k2 + 1; continue;
        }
      }
      if ((m = RE.alignLine.exec(line))) {
        var atag = m[1].toLowerCase(), aal = m[2].toLowerCase();
        out.push('<div data-align="' + aal + '" style="text-align:' + aal + '"><' + atag + ">" + this.inline.parse(m[3].trim()) + "</" + atag + "></div>");
        i++; continue;
      }

      // Display math: $$ ... $$ on one line, or opening and closing $$ on their own lines
      if (RE.mathBlock.test(line)) {
        var mrest = line.replace(/^ {0,3}\$\$/, "");
        var mlines = null, mend = i;
        var one = /^(.*?)\$\$\s*$/.exec(mrest);
        if (one && one[1].trim()) { mlines = [one[1]]; mend = i + 1; }
        else if (!one) {
          var acc = mrest.trim() ? [mrest] : [];
          for (var k = i + 1; k < n; k++) {
            var close = /^(.*?)\$\$\s*$/.exec(lines[k]);
            if (close) { if (close[1].trim()) acc.push(close[1]); mlines = acc; mend = k + 1; break; }
            if (RE.blank.test(lines[k]) && !acc.length) break;
            acc.push(lines[k]);
          }
        }
        if (mlines && mlines.join("").trim()) {
          var mtex = mlines.join("\n").replace(/^\s+|\s+$/g, "");
          out.push('<div class="math-display" data-tex="' + esc(mtex) + '">' + esc(mtex) + "</div>");
          i = mend; continue;
        }
      }

      // ATX heading
      if ((m = RE.atx.exec(line))) {
        var lvl = m[1].length;
        out.push("<h" + lvl + ">" + this.inline.parse((m[2] || "").trim()) + "</h" + lvl + ">");
        i++; continue;
      }

      // Horizontal rule
      if (RE.hr.test(line)) { out.push("<hr>"); i++; continue; }

      // Block quote
      if (RE.quote.test(line)) {
        var q = [];
        while (i < n) {
          if (RE.quote.test(lines[i])) { q.push(lines[i].replace(RE.quote, "")); i++; }
          else if (!RE.blank.test(lines[i]) && q.length && !RE.blank.test(q[q.length - 1]) && !startsBlock(lines[i])) {
            q.push(lines[i]); i++; // lazy continuation
          } else break;
        }
        out.push("<blockquote>" + this.blocks(q) + "</blockquote>");
        continue;
      }

      // Lists
      if (RE.bullet.test(line) || RE.ordered.test(line)) {
        var res = this.list(lines, i);
        out.push(res.html); i = res.next; continue;
      }

      // Indented code
      if (/^ {4}/.test(line)) {
        var ic = [];
        while (i < n && (/^ {4}/.test(lines[i]) || RE.blank.test(lines[i]))) { ic.push(lines[i].slice(4)); i++; }
        while (ic.length && RE.blank.test(ic[ic.length - 1])) ic.pop();
        out.push("<pre><code>" + esc(ic.join("\n")) + "</code></pre>");
        continue;
      }

      // Table
      if (line.indexOf("|") >= 0 && i + 1 < n && RE.tableDelim.test(lines[i + 1]) && lines[i + 1].indexOf("-") >= 0) {
        var head = splitRow(line), delim = splitRow(lines[i + 1]);
        if (delim.length === head.length || line.trim()[0] === "|") {
          var aligns = delim.map(function (d) {
            var l = d[0] === ":", r = d[d.length - 1] === ":";
            return l && r ? "center" : r ? "right" : l ? "left" : "";
          });
          var self = this;
          var cell = function (tag, txt, k) {
            var a = aligns[k] ? ' style="text-align:' + aligns[k] + '"' : "";
            return "<" + tag + a + ">" + self.inline.parse(txt || "") + "</" + tag + ">";
          };
          var html = "<table><thead><tr>" + head.map(function (h, k) { return cell("th", h, k); }).join("") + "</tr></thead><tbody>";
          i += 2;
          while (i < n && !RE.blank.test(lines[i]) && lines[i].indexOf("|") >= 0 && !startsBlock(lines[i])) {
            var row = splitRow(lines[i]);
            html += "<tr>" + head.map(function (_, k) { return cell("td", row[k], k); }).join("") + "</tr>";
            i++;
          }
          out.push(html + "</tbody></table>");
          continue;
        }
      }

      // Paragraph (possibly setext heading)
      var para = [];
      while (i < n && !RE.blank.test(lines[i])) {
        if (para.length) {
          var sm = RE.setext.exec(lines[i]);
          if (sm) {
            var lv = sm[1][0] === "=" ? 1 : 2;
            out.push("<h" + lv + ">" + this.inline.parse(para.join("\n").trim()) + "</h" + lv + ">");
            para = null; i++; break;
          }
          if (startsBlock(lines[i])) break;
          if (lines[i].indexOf("|") >= 0 && i + 1 < n && RE.tableDelim.test(lines[i + 1])) break;
        }
        para.push(lines[i].replace(/^ +/, "")); i++;
      }
      if (para && para.length) out.push("<p>" + this.inline.parse(para.join("\n").replace(/\s+$/, "")) + "</p>");
    }
    return out.join("\n");
  };

  Parser.prototype.list = function (lines, i) {
    var n = lines.length;
    var first = RE.bullet.exec(lines[i]);
    var ordered = !first;
    var mm = ordered ? RE.ordered.exec(lines[i]) : first;
    var marker = ordered ? mm[3] : mm[2];
    var startNum = ordered ? parseInt(mm[2], 10) : 1;
    var baseIndent = mm[1].length;
    var items = [], loose = false, sawBlankBetween = false;

    while (i < n) {
      var m = ordered ? RE.ordered.exec(lines[i]) : RE.bullet.exec(lines[i]);
      if (!m || m[1].length > baseIndent + 3) break;
      if ((ordered ? m[3] : m[2]) !== marker) break;
      if (RE.hr.test(lines[i]) && !ordered) break;
      if (sawBlankBetween) loose = true;
      var markerWidth = m[1].length + (ordered ? m[2].length + 1 : 1);
      var spaces = (ordered ? m[4] : m[3]).length;
      var firstText = ordered ? m[5] : m[4];
      if (spaces > 4) { firstText = new Array(spaces - 1).join(" ") + firstText; spaces = 1; }
      var contentIndent = markerWidth + Math.max(spaces, 1);
      var body = [firstText];
      i++;
      var blankRun = 0;
      while (i < n) {
        var l = lines[i];
        if (RE.blank.test(l)) { body.push(""); blankRun++; i++; continue; }
        var ind = indentOf(l);
        if (ind >= contentIndent) { body.push(stripIndent(l, contentIndent)); blankRun = 0; i++; continue; }
        if (blankRun === 0 && !startsBlock(l) && !RE.setext.test(l)) { body.push(l.trim()); i++; continue; }
        // nested list marker with less than content indent but more than base
        if (blankRun === 0 && ind > baseIndent && (RE.bullet.test(l) || RE.ordered.test(l)) &&
            !(ordered ? RE.ordered.test(l) && indentOf(l) <= baseIndent : false)) {
          body.push(stripIndent(l, Math.min(ind, contentIndent))); i++; continue;
        }
        break;
      }
      // trailing blanks belong between items
      var trailing = 0;
      while (body.length && body[body.length - 1] === "") { body.pop(); trailing++; }
      sawBlankBetween = trailing > 0;
      // internal blank lines between direct children make the list loose
      for (var b = 1; b < body.length - 1; b++) {
        if (body[b] === "" && body[b + 1] !== "" && indentOf(body[b + 1]) === 0 &&
            !/^([-*+]|\d+[.)]) /.test(body[b + 1])) { loose = true; break; }
      }
      items.push(body);
      if (trailing > 0) {
        var nm = i < n ? (ordered ? RE.ordered.exec(lines[i]) : RE.bullet.exec(lines[i])) : null;
        if (!nm || (ordered ? nm[3] : nm[2]) !== marker || nm[1].length > baseIndent + 3) break;
      }
    }

    var self = this;
    var html = items.map(function (body) {
      var task = null;
      var tm = /^\[([ xX])\](?: +|$)(.*)$/.exec(body[0]);
      if (tm) { task = tm[1] !== " "; body = [tm[2]].concat(body.slice(1)); }
      var inner = self.blocks(body);
      if (!loose) inner = inner.replace(/<p>([\s\S]*?)<\/p>/g, function (all, txt, off, str) {
        return txt;
      });
      if (task !== null) return '<li class="task' + (task ? " checked" : "") + '" data-checked="' + task + '">' + inner + "</li>";
      return "<li>" + inner + "</li>";
    }).join("\n");
    var tag = ordered ? "ol" : "ul";
    var startAttr = ordered && startNum !== 1 ? ' start="' + startNum + '"' : "";
    var cls = loose ? ' class="loose"' : "";
    return { html: "<" + tag + startAttr + cls + ">" + html + "</" + tag + ">", next: i };
  };

  function parse(md, opts) { return new Parser(opts).parse(md || ""); }
  function parseInline(md, opts) { var p = new Parser(opts); p.inline = new Inline({}, opts); return p.inline.parse(md); }

  /* ------------------------------------------------------------------ */
  /* Serialization (DOM -> markdown)                                    */
  /* ------------------------------------------------------------------ */

  var BLOCK = { P: 1, DIV: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, UL: 1, OL: 1, LI: 1, PRE: 1,
    BLOCKQUOTE: 1, HR: 1, TABLE: 1, THEAD: 1, TBODY: 1, TR: 1, TD: 1, TH: 1, SECTION: 1, ARTICLE: 1,
    HEADER: 1, FOOTER: 1, FIGURE: 1, DL: 1, DT: 1, DD: 1, ADDRESS: 1, MAIN: 1, NAV: 1, ASIDE: 1 };

  function isBlock(node) { return node.nodeType === 1 && BLOCK[node.nodeName] === 1; }

  function escapeText(t) {
    return t
      .replace(/\\/g, "\\\\")
      .replace(/([*`\[\]<])/g, "\\$1")
      .replace(/_/g, function (m, off, str) {
        return isWord(str[off - 1]) && isWord(str[off + 1]) ? "_" : "\\_";
      })
      .replace(/~~/g, "\\~\\~");
  }

  /*
   * Inline output marks math as \u0002tex\u0002 and code spans as \u0003code\u0003.
   * For a whole line of inline output, escape each text "$" that would open math
   * (a later "$" or equation could close it), then turn the marks into "$" and
   * drop the code marks.
   */
  var MATH_MARK = "\u0002", CODE_MARK = "\u0003";
  function protectDollars(str) {
    if (str.indexOf("$") < 0 && str.indexOf(MATH_MARK) < 0 && str.indexOf(CODE_MARK) < 0) return str;
    var out = "", i = 0, n = str.length;
    function skip(j) { // index after the marked region that starts at j
      var e = str.indexOf(str[j], j + 1);
      return e < 0 ? n : e + 1;
    }
    function opens(q) { // would the text "$" at q start math?
      if (str[q + 1] === "$" || str[q - 1] === "$") return true;
      if (str[q + 1] === undefined || /\s/.test(str[q + 1])) return false;
      for (var j = q + 1; j < n; j++) {
        var c = str[j];
        if (c === "\\") { j++; continue; }
        if (c === CODE_MARK) { j = skip(j) - 1; continue; }
        if (c === MATH_MARK || c === "$") {
          if (!/\s/.test(str[j - 1] || " ") && !(c === "$" && /[0-9]/.test(str[j + 1] || ""))) return true;
          if (c === MATH_MARK) j = skip(j) - 1;
        }
      }
      return false;
    }
    while (i < n) {
      var c = str[i];
      if (c === MATH_MARK) { var e = skip(i); out += "$" + str.slice(i + 1, e - 1) + "$"; i = e; continue; }
      if (c === CODE_MARK) { var e2 = skip(i); out += str.slice(i + 1, e2 - 1); i = e2; continue; }
      if (c === "\\") { out += str.slice(i, i + 2); i += 2; continue; }
      if (c === "$" && opens(i)) { out += "\\$"; i++; continue; }
      out += c; i++;
    }
    return out;
  }

  function escapeLineStart(s) {
    return s
      .replace(/^(\s*)(#{1,6})(\s|$)/, "$1\\$2$3")
      .replace(/^(\s*)([-+])(\s)/, "$1\\$2$3")
      .replace(/^(\s*)>/, "$1\\>")
      .replace(/^(\s*)(\d+)([.)])(\s)/, "$1$2\\$3$4")
      .replace(/^(\s*)(=+|-+)\s*$/, function (a, sp, run) { return sp + "\\" + run; });
  }

  function attr(el, name) { var v = el.getAttribute(name); return v === null ? "" : v; }

  function codeSpan(text) {
    var longest = 0, m, re = /`+/g;
    while ((m = re.exec(text))) longest = Math.max(longest, m[0].length);
    var fence = new Array(longest + 2).join("`");
    var pad = /^`|`$|^ .* $/.test(text) ? " " : "";
    return CODE_MARK + fence + pad + text + pad + fence + CODE_MARK;
  }

  function styleOf(el) {
    var st = (el.getAttribute && el.getAttribute("style")) || "";
    return {
      bold: /font-weight\s*:\s*(bold|[6-9]00)/i.test(st),
      italic: /font-style\s*:\s*italic/i.test(st),
      strike: /text-decoration[^;]*line-through/i.test(st),
      underline: /text-decoration[^;]*underline/i.test(st),
      mono: /font-family[^;]*(monospace|courier|consolas|menlo)/i.test(st)
    };
  }

  function wrapDelim(inner, d) {
    if (!inner.trim()) return inner;
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    return m[1] + d + m[2] + d + m[3];
  }

  function serializeInline(node, ctx) {
    ctx = ctx || {};
    var out = "";
    for (var c = node.firstChild; c; c = c.nextSibling) out += inlineNode(c, ctx);
    return out;
  }

  function mathTex(el) {
    return (el.getAttribute("data-tex") || "").replace(/^\s+|\s+$/g, "");
  }

  function inlineMath(el) {
    var tex = mathTex(el).replace(/\s*\n\s*/g, " ");
    if (!tex) return "";
    var display = el.getAttribute("data-display") === "true" || /\bmath-display\b/.test(el.className || "");
    return display ? MATH_MARK + "$" + tex + "$" + MATH_MARK : MATH_MARK + tex + MATH_MARK;
  }

  function inlineNode(n, ctx) {
    if (n.nodeType === 3) {
      var t = n.nodeValue.replace(/ /g, " ").replace(/​/g, "");
      if (ctx.code) return t;
      if (ctx.table || ctx.heading) t = t.replace(/[\n\r\t ]+/g, " ");
      else t = t.replace(/[\t\r ]*\n[\s]*/g, "\n").replace(/[\t\r ]+/g, " ");
      return escapeText(t);
    }
    if (n.nodeType !== 1) return "";
    if (n.hasAttribute && n.hasAttribute("data-tex")) return inlineMath(n);
    var tag = n.nodeName, inner, st;
    switch (tag) {
      case "BR": return ctx.table ? "<br>" : "\\\n";
      case "STRONG": case "B":
        inner = serializeInline(n, ctx); return ctx.bold ? inner : wrapDelim(inner, "**");
      case "EM": case "I": case "CITE": case "DFN": case "VAR":
        inner = serializeInline(n, ctx); return wrapDelim(inner, "*");
      case "DEL": case "S": case "STRIKE":
        return wrapDelim(serializeInline(n, ctx), "~~");
      case "U": case "INS": case "SUB": case "SUP": case "MARK": case "KBD":
        var lt = tag.toLowerCase();
        inner = serializeInline(n, ctx);
        return inner.trim() ? "<" + lt + ">" + inner + "</" + lt + ">" : inner;
      case "CODE": case "TT": case "SAMP":
        var txt = n.textContent.replace(/ /g, " ").replace(/​/g, "");
        return txt ? codeSpan(txt) : "";
      case "A":
        var href = attr(n, "data-href") || attr(n, "href");
        inner = serializeInline(n, ctx);
        if (!href) return inner;
        var title = attr(n, "title");
        if (!inner.trim()) inner = escapeText(href);
        if (inner === escapeText(href) && /^(https?|ftp|mailto):/i.test(href) && !title) return "<" + href + ">";
        if (/^mailto:/i.test(href) && inner === escapeText(href.slice(7)) && !title && /^[^\s<>]+@[^\s<>]+$/.test(href.slice(7))) return "<" + href.slice(7) + ">";
        return "[" + inner + "](" + mdUrl(href) + (title ? ' "' + title.replace(/"/g, '\\"') + '"' : "") + ")";
      case "IMG":
        var src = attr(n, "data-src") || attr(n, "src");
        var alt = attr(n, "alt").replace(/([\[\]])/g, "\\$1");
        var it = attr(n, "title");
        return "![" + alt + "](" + mdUrl(src) + (it ? ' "' + it.replace(/"/g, '\\"') + '"' : "") + ")";
      case "INPUT": return "";
      case "SCRIPT": case "STYLE": case "TEMPLATE": return "";
      case "SPAN": case "FONT":
        st = styleOf(n);
        inner = serializeInline(n, ctx);
        if (st.mono) return n.textContent ? codeSpan(n.textContent) : "";
        if (st.strike) inner = wrapDelim(inner, "~~");
        if (st.italic) inner = wrapDelim(inner, "*");
        if (st.bold) inner = wrapDelim(inner, "**");
        if (st.underline) inner = inner.trim() ? "<u>" + inner + "</u>" : inner;
        var color = hexColor((n.style && n.style.color) || n.getAttribute("color"));
        var bg = hexColor(n.style && n.style.backgroundColor);
        if ((color || bg) && inner.trim()) {
          inner = '<span style="' + [color ? "color: " + color : "", bg ? "background-color: " + bg : ""].filter(Boolean).join("; ") + '">' + inner + "</span>";
        }
        return inner;
      default:
        if (isBlock(n)) return serializeInline(n, ctx) + " ";
        return serializeInline(n, ctx);
    }
  }

  function mdUrl(u) {
    u = u || "";
    if (/[\s()<>]/.test(u)) return "<" + u.replace(/[<>]/g, encodeURIComponent) + ">";
    return u;
  }

  function cleanInline(s) {
    // trim spaces at line edges, collapse runs, drop empty lines, protect line starts
    var lines = s.split("\n").map(function (l) {
      return l.replace(/ {2,}/g, " ").replace(/^ +/, "").replace(/ +$/, "").replace(/ +\\$/, "\\");
    }).filter(function (l) { return l !== ""; });
    while (lines.length && lines[lines.length - 1] === "\\") lines.pop();
    while (lines.length && lines[0] === "\\") lines.shift();
    if (lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/\\$/, "");
    return protectDollars(lines.map(escapeLineStart).join("\n"));
  }

  function prefixLines(text, first, rest) {
    return text.split("\n").map(function (l, k) {
      if (k === 0) return first + l;
      return l === "" ? rest.replace(/ +$/, "") : rest + l;
    }).join("\n");
  }

  /* Alignment of a block element: "center", "right", "justify", or "" (the default, left) */
  var ALIGNABLE = { P: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, UL: 1, OL: 1, BLOCKQUOTE: 1, DIV: 1 };
  function bgOf(el) {
    if (el.nodeType !== 1 || !ALIGNABLE[el.nodeName] || el.hasAttribute("data-tex")) return "";
    return hexColor(el.getAttribute("data-bg") || (el.style && el.style.backgroundColor) || "");
  }
  function alignOf(el) {
    if (el.nodeType !== 1 || !ALIGNABLE[el.nodeName] || el.hasAttribute("data-tex")) return "";
    var a = (el.getAttribute("data-align") || (el.style && el.style.textAlign) || el.getAttribute("align") || "").toLowerCase();
    a = a.replace(/^-webkit-/, "");
    if (a === "end") a = "right";
    return a === "center" || a === "right" || a === "justify" ? a : "";
  }

  // raw: return [{md, align}] items instead of grouped Markdown blocks (for wrapper divs)
  function serializeBlocks(container, ctx, raw) {
    var items = [], inlineBuf = null;
    function flush() {
      if (inlineBuf !== null) {
        var t = cleanInline(inlineBuf);
        if (t.trim()) items.push({ md: escapeLineStart(t), align: "", bg: "" });
        inlineBuf = null;
      }
    }
    for (var c = container.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 1 && isBlock(c)) {
        flush();
        var align = ctx.inList ? "" : alignOf(c), bgc = ctx.inList ? "" : bgOf(c);
        if (c.nodeName === "DIV" && !c.hasAttribute("data-tex") && !ctx.inList) {
          // a wrapper: its blocks, aligned and shaded like the wrapper unless they say otherwise
          var inner = serializeBlocks(c, ctx, true);
          inner.forEach(function (it) { items.push({ md: it.md, align: it.align || align, bg: it.bg || bgc }); });
          continue;
        }
        var b = blockNode(c, ctx);
        if (b !== null && b !== undefined && b !== "") items.push({ md: b, align: align, bg: bgc });
      } else if (c.nodeType === 3 || c.nodeType === 1) {
        if (c.nodeType === 1 && c.nodeName === "BR" && inlineBuf === null) continue;
        var s = inlineNode(c, ctx);
        inlineBuf = (inlineBuf || "") + s;
      }
    }
    flush();
    if (raw) return items;
    // consecutive blocks with the same alignment and background share one div
    var blocks = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it.align && !it.bg) { blocks.push(it.md); continue; }
      var j = i, group = [];
      while (j < items.length && items[j].align === it.align && items[j].bg === it.bg) group.push(items[j++].md);
      blocks.push("<div" + (it.align ? ' align="' + it.align + '"' : "") + (it.bg ? ' style="background-color: ' + it.bg + '"' : "") +
        ">\n\n" + group.join("\n\n") + "\n\n</div>");
      i = j - 1;
    }
    return blocks;
  }

  function joinBlocks(blocks) { return blocks.join("\n\n"); }

  function listItems(list) {
    var items = [];
    for (var c = list.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 1 && c.nodeName === "LI") items.push(c);
      else if (c.nodeType === 1 && (c.nodeName === "UL" || c.nodeName === "OL")) {
        // Chrome sometimes nests lists directly inside lists
        if (items.length) items[items.length - 1].__nested = (items[items.length - 1].__nested || []).concat([c]);
        else items.push(c);
      }
    }
    return items;
  }

  function blockNode(el, ctx) {
    var tag = el.nodeName, inner;
    if (el.hasAttribute && el.hasAttribute("data-tex")) {
      var tex = mathTex(el);
      if (!tex) return "";
      if (el.nodeName === "SPAN") return protectDollars(inlineMath(el));
      if (el.getAttribute("data-fence") === "math") return "```math\n" + tex + "\n```";
      return "$$\n" + tex + "\n$$";
    }
    switch (tag) {
      case "H1": case "H2": case "H3": case "H4": case "H5": case "H6":
        inner = cleanInline(serializeInline(el, { heading: true })).replace(/\\?\n/g, " ");
        if (!inner.trim()) return "";
        return new Array(+tag[1] + 1).join("#") + " " + inner;
      case "P":
        inner = cleanInline(serializeInline(el, ctx));
        return inner.trim() ? escapeLineStart(inner) : "";
      case "HR": return "---";
      case "PRE":
        var codeEl = el.querySelector("code");
        var lang = attr(el, "data-lang") || "";
        if (!lang && codeEl) { var lm = /language-(\S+)/.exec(codeEl.className || ""); if (lm) lang = lm[1]; }
        var text = textWithBreaks(el).replace(/ /g, " ").replace(/​/g, "").replace(/\n+$/, "");
        var fence = "```", fm, fre = /`{3,}/g;
        while ((fm = fre.exec(text))) if (fm[0].length >= fence.length) fence = new Array(fm[0].length + 2).join("`");
        return fence + lang + "\n" + text + "\n" + fence;
      case "BLOCKQUOTE":
        inner = joinBlocks(serializeBlocks(el, ctx));
        if (!inner.trim()) return "";
        return prefixLines(inner, "> ", "> ");
      case "UL": case "OL":
        return serializeList(el, ctx);
      case "TABLE":
        return serializeTable(el, ctx);
      case "LI":
        return serializeList({ nodeName: "UL", firstChild: el, getAttribute: function () { return null; }, className: "" }, ctx);
      default:
        // generic container
        return joinBlocks(serializeBlocks(el, ctx));
    }
  }

  function textWithBreaks(el) {
    var out = "";
    (function walk(n) {
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) out += c.nodeValue;
        else if (c.nodeName === "BR") out += "\n";
        else if (c.nodeType === 1) {
          if ((c.nodeName === "DIV" || c.nodeName === "P") && out && out[out.length - 1] !== "\n") out += "\n";
          walk(c);
        }
      }
    })(el);
    return out;
  }

  function serializeList(list, ctx) {
    var ordered = list.nodeName === "OL";
    var start = ordered ? parseInt(list.getAttribute("start") || "1", 10) || 1 : 1;
    var loose = /\bloose\b/.test(list.className || "");
    var depth = ctx.listDepth || 0;
    var bullet = "-";
    var items = [];
    var lis = listItems(list);
    var num = start;
    lis.forEach(function (li) {
      if (li.nodeName !== "LI") {
        var nested = blockNode(li, { listDepth: depth + 1 });
        if (nested) items.push(prefixLines(nested, "    ", "    "));
        return;
      }
      var marker = ordered ? num++ + "." : bullet;
      var sub = { listDepth: depth + 1, inList: true };
      var blocks = serializeBlocks(li, sub);
      (li.__nested || []).forEach(function (nl) { var b = blockNode(nl, sub); if (b) blocks.push(b); });
      delete li.__nested;
      var isTask = /\btask\b/.test(li.className || "") || li.hasAttribute && li.hasAttribute("data-checked");
      var checkbox = li.querySelector && li.querySelector(":scope > input[type=checkbox]");
      if (checkbox) isTask = true;
      var checked = isTask && (/\bchecked\b/.test(li.className || "") || li.getAttribute("data-checked") === "true" ||
        (checkbox && checkbox.checked));
      var body;
      if (loose) body = joinBlocks(blocks);
      else {
        // tight: paragraph-like blocks joined with single newline
        body = blocks.join("\n");
      }
      if (isTask) body = (checked ? "[x] " : "[ ] ") + body;
      var pad = new Array(marker.length + 2).join(" ");
      items.push(prefixLines(body || "", marker + " ", pad));
    });
    return items.join(loose ? "\n\n" : "\n");
  }

  function serializeTable(table, ctx) {
    var rows = [];
    var trs = table.querySelectorAll("tr");
    for (var r = 0; r < trs.length; r++) {
      if (trs[r].closest && trs[r].closest("table") !== table) continue;
      var cells = [];
      for (var c = trs[r].firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 1 && (c.nodeName === "TD" || c.nodeName === "TH")) cells.push(c);
      }
      rows.push(cells);
    }
    if (!rows.length) return "";
    var cols = Math.max.apply(null, rows.map(function (r) { return r.length; }));
    if (!cols) return "";
    var aligns = [];
    for (var k = 0; k < cols; k++) {
      var cell = rows[0][k];
      var a = cell ? ((cell.style && cell.style.textAlign) || attr(cell, "align") || "") : "";
      aligns.push(a);
    }
    var text = rows.map(function (r) {
      var out = [];
      for (var k = 0; k < cols; k++) {
        var cel = r[k];
        var s = cel ? cleanInline(serializeInline(cel, { table: true })).replace(/\n/g, " ")
          .replace(/^(\s*<br>\s*)+|(\s*<br>\s*)+$/g, "").replace(/\|/g, "\\|") : "";
        out.push(s);
      }
      return out;
    });
    var widths = [];
    for (var w = 0; w < cols; w++) {
      widths.push(Math.max(3, Math.max.apply(null, text.map(function (r) { return r[w].length; }))));
    }
    function pad(s, n) { while (s.length < n) s += " "; return s; }
    var lines = [];
    lines.push("| " + text[0].map(function (s, k) { return pad(s, widths[k]); }).join(" | ") + " |");
    lines.push("| " + widths.map(function (wd, k) {
      var al = aligns[k];
      var dash = new Array(wd + 1).join("-");
      if (al === "center") return ":" + dash.slice(2) + ":";
      if (al === "right") return dash.slice(1) + ":";
      if (al === "left") return ":" + dash.slice(1);
      return dash;
    }).join(" | ") + " |");
    for (var r2 = 1; r2 < text.length; r2++) {
      lines.push("| " + text[r2].map(function (s, k) { return pad(s, widths[k]); }).join(" | ") + " |");
    }
    return lines.join("\n");
  }

  function serialize(root) {
    var md = joinBlocks(serializeBlocks(root, {}));
    return md.replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + "\n";
  }

  return { parse: parse, parseInline: parseInline, serialize: serialize, escapeHtml: esc, hexColor: hexColor };
});
