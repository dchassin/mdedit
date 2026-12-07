[![Validation](https://github.com/dchassin/mdedit/actions/workflows/validate.yaml/badge.svg)](https://github.com/dchassin/mdedit/actions/workflows/validate.yaml)
[![Documentation](https://github.com/dchassin/mdedit/actions/workflows/deploy-pages.yaml/badge.svg)](https://github.com/dchassin/mdedit/actions/workflows/deploy-pages.yaml)
[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fdchassin.github.io%2Fmdedit%2Fcoverage%2Fbadge.json)](https://dchassin.github.io/mdedit/coverage/)

# mdedit

A WYSIWYG editor for Markdown files. You edit formatted text, with the menus
and toolbar of a word processor (File, Edit, View, Insert, Format, Table, Help),
and mdedit saves plain Markdown. Files can be on your computer or in a GitHub
repository; saving to GitHub makes a commit with a summary and description.

mdedit is a small Python program with no dependencies outside the standard
library. It runs a local server on your computer and opens the editor in your
web browser.

# Documentation

This README is the user guide. The package documentation, including what
the editor promises and what it does not, is at
https://dchassin.github.io/mdedit/ (also `python3 -m pydoc mdedit`), and the
test coverage report at https://dchassin.github.io/mdedit/coverage/.

# Installation

Install using `pip` (Python 3.9 or newer):

    pip install git+https://github.com/dchassin/mdedit

# Usage

```bash
mdedit                 # start with an empty document
mdedit notes.md        # open a file (it is created on first save if missing)
mdedit https://github.com/owner/repo/blob/main/docs/guide.md   # open a file on GitHub
mdedit ~/docs          # start with ~/docs as the folder for Open and Save
python -m mdedit       # same as `mdedit`
```

Options:

| Option            | Meaning                                         |
| ----------------- | ----------------------------------------------- |
| `-p`, `--port N`  | Listen on port N (by default any free port)     |
| `--no-browser`    | Print the URL instead of opening a browser      |
| `--on-close MODE` | When the last tab closes: `ask` (default), `stop` or `keep` |
| `-d`, `--debug`   | Log requests and show tracebacks on errors      |
| `-w`, `--warning` | Show Python warnings                            |
| `-V`, `--version` | Show the version                                |

Stop the program with **File > Quit mdedit**, or press Ctrl+C in the terminal.
Quit also closes the editor tabs of that session (it asks first if one of them
has unsaved changes). A browser lets a page close only a tab that mdedit opened
and that has no other pages in its history; otherwise the tab shows that
mdedit has stopped.

### Closing the browser tab

When you close the last mdedit tab, mdedit asks whether to stop the server.
Browsers do not let a closing page ask questions of its own, so the question
comes from the mdedit program:

- a desktop dialog with **Stop server** and **Keep running** (macOS dialog,
  Windows message box, or zenity, kdialog or Tk on Linux), and
- at the same time, `Stop the server? [Y/n]` in the terminal where mdedit runs.

Answer either one. Reloading the page does not count as closing it, closing one
of several tabs asks nothing, and if you open an mdedit tab again while the
question is showing, the question goes away and the server keeps running.

To skip the question, start mdedit with `--on-close stop` (stop automatically)
or `--on-close keep` (keep running), or set the `MDEDIT_ON_CLOSE` environment
variable to `ask`, `stop` or `keep`. Set `MDEDIT_NO_DIALOG=1` to ask only in
the terminal.

## Features

- **Menus**: File, Edit, View, Insert, Format, Table and Help, with submenus,
  keyboard shortcuts, check marks and keyboard navigation (Alt+letter, arrow keys).
- **Toolbar**: new, open, save, undo, redo, paragraph style, bold, italic,
  underline, strikethrough, inline code, link, image, table, horizontal line,
  equation, lists, task list, block quote, code block, alignment (left,
  center, right, justified), indent, clear formatting,
  find and replace, and view modes.
- **Three views**: Rich text, Markdown source, and a split view that keeps
  both sides in sync as you type.
- **Markdown shortcuts while typing**: `# ` makes a heading, `- ` a bulleted
  list, `1. ` a numbered list, `[ ] ` a task, `> ` a quote, ```` ``` ```` + Enter
  a code block and `---` + Enter a horizontal line. `**bold**`, `*italic*`,
  `` `code` `` and `~~strike~~` convert when you type the closing marker, and
  `$x^2$` becomes an equation; `$$` + Enter opens the equation editor.
- **Equations**: TeX math with the amsmath and amssymb commands, edited in a
  popup window with symbol palettes and a live preview (see below).
- **Colors**: **Format > Text color**, **Text background** and **Paragraph
  background**, each with common colors, none, and a custom color dialog
  (see below).
- **Paragraph alignment**: **Format > Align** with Left, Center, Right and
  Justified, also on the toolbar (see below).
- **Tables**: insert with a size picker; add or delete rows and columns, set
  column alignment, and move between cells with Tab.
- **Files**: built-in file browser for Open, Save as and image selection,
  recent files list, reload from disk, and a warning before you overwrite a
  file that another program changed.
- **Export**: standalone HTML file, download a copy, copy as Markdown or HTML,
  and print (prints only the document).
- **Find and replace** with match case and whole word options.
- **Other**: outline sidebar, dark theme, wide page, zoom, full screen, word
  and character count, unsaved-changes prompts, and a Markdown cheat sheet.

Images with relative paths, such as `![](img/chart.png)`, are shown relative to
the document's folder.

## Equations

mdedit shows TeX equations typeset, and saves them as Markdown math, the form
GitHub, pandoc and Jupyter read:

```
Euler's identity $e^{i\pi} + 1 = 0$ is inline.

$$
\begin{align}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \label{gauss} \\
\nabla \cdot \mathbf{B} &= 0
\end{align}
$$

Equation $\eqref{gauss}$ is Gauss's law.
```

```` ```math ```` fenced blocks are read too, and kept in that form.

- **Insert**: **Insert > Inline equation…** (Ctrl+M) or **Display equation…**
  (Ctrl+Shift+M), the **Σ** toolbar button, typing `$x^2$`, or typing `$$`
  and Enter on an empty line. Text you select becomes the equation's TeX.
- **Edit**: double-click an equation, or click it and press Enter
  (**Insert > Edit equation…**). Delete it in the popup or with Backspace.
- **The equation editor** is a popup window you can drag. It has a TeX box, a
  live preview that shows TeX errors, a choice between inline (in the line of
  text) and display (on its own line), and palettes of templates (fractions,
  roots, sums, integrals, limits, brackets, accents, fonts), Greek letters,
  operators, relations, arrows, AMS symbols, and environments (`equation`,
  `align`, `alignat`, `gather`, `multline`, `split`, `cases`, matrices,
  `\tag`, `\label`, `\eqref`). In a template, the cursor goes to the first
  place to type, and selected TeX is put there. Ctrl+Enter inserts, Esc
  cancels.
- **Numbering** follows amsmath: `equation`, `align`, `gather` and `multline`
  are numbered, starred forms and `\notag` lines are not, and `\label` with
  `\eqref` or `\ref` refers to a number.
- **Rendering** uses [MathJax](https://www.mathjax.org/) 3 (included in
  mdedit, so nothing is downloaded), with every TeX package of its full
  build, among them amsmath, amssymb, mathtools, cancel, boldsymbol, mhchem
  (`\ce`) and physics. HTML export and **Copy document as HTML** contain the
  equations as SVG, so they need no fonts or scripts.

Limits: a reference to an equation that comes later in the document shows
`(???)` (MathJax resolves `\ref` and `\eqref` only for earlier labels);
`\intertext` is not available; a `$` in text that could start an equation is
saved as `\$`; and `|` inside an equation in a table is saved as `\|`, as
GitHub tables require.

## Text color and backgrounds

Three items in the **Format** menu share one color palette:

- **Text color** colors the selected text.
- **Text background** highlights the selected text.
- **Paragraph background** shades the selected paragraphs, headings, lists or
  quotes.

Each lists **Default**/**None** (no color), thirteen common colors (black,
grays, red, orange, yellow, green, teal, blues, purple, pink, brown), the
custom colors you used recently, and **Custom color…**, a dialog with a color
palette, your system's color picker, a hex field and a preview. The menus
mark the color at the cursor. **Default**/**None** on part of a colored or
highlighted run takes the color off only that part.

Markdown has no colors, so mdedit saves them as HTML:

```
Some <span style="color: #d93025">red **bold** text</span> and a
<span style="background-color: #f9ab00">highlight</span>.

<div style="background-color: #e8f0fe">

A shaded paragraph.

</div>
```

A paragraph that is also aligned gets both attributes
(`<div align="center" style="background-color: ...">`), and neighbouring
blocks with the same background share one div. mdedit also reads
`<font color="...">`, and writes colors as `#rrggbb`. Only plain color values
are kept (`#rgb`, `#rrggbb`, `rgb(r, g, b)` or a color name). When you paste
from another program, black text and white backgrounds (its defaults) stay
plain. **GitHub does not show these colors** (it removes `style`
attributes); mdedit, HTML export, pandoc and most HTML renderers show them.

## Paragraph alignment

**Format > Align** (or the toolbar) aligns the selected paragraphs, headings,
lists or quotes: **Left** (Ctrl+Shift+L, the default), **Center**
(Ctrl+Shift+E), **Right** (Ctrl+Shift+R) or **Justified** (Ctrl+Shift+J).
Pressing Enter keeps the alignment for the next paragraph. In a table the
command aligns the cell's column (left, center or right).

Markdown has no alignment, so mdedit saves aligned blocks the way GitHub
renders them, grouping neighbouring blocks with the same alignment:

```
<div align="center">

# Centered title

Centered **paragraph**.

</div>
```

It also reads the one-line forms `<p align="center">…</p>` and
`<h1 align="center">…</h1>` found in many READMEs (and saves them as above).
Alignment inside a list item, and of code blocks, tables, lines and display
equations, is not kept.

## GitHub repositories

mdedit opens and saves Markdown files in GitHub repositories directly, without
cloning them.

- **File > Open from GitHub…** (Ctrl+Alt+O): enter `owner/repo` or paste any
  GitHub URL, pick a branch, and browse the repository's folders. Your own
  repositories are suggested as you type.
- **Save** (Ctrl+S) on a file from GitHub opens a commit dialog. It shows the
  file path, repository and branch, and asks for a **summary** (required) and
  a **description**. The commit message is built as:

  ```
  <summary>

  <description>

  File: <path/to/file.md>
  ```

  A preview of the message is shown before you commit. You can commit directly
  to the branch, or have mdedit create a new branch for the commit; the status
  bar then links to the commit and to a new pull request.
- **File > Save to GitHub…** (Ctrl+Alt+S) commits the current document,
  including a new or local one, to any repository, branch and folder you choose.
- If someone else changed the file on GitHub after you opened it, mdedit asks
  before replacing their version.
- Relative images and links work: images are loaded from the same repository
  and branch, Ctrl+click on a link to another `.md` file opens it from GitHub,
  and Insert > Image > Browse lists the repository's images.
- **File > Reload** gets the latest version from GitHub, and **Open recent**
  lists GitHub files next to local ones.

### Signing in

Public repositories open without signing in. Private repositories and saving
need a GitHub token. mdedit uses the first of these that it finds:

1. a token entered in **File > GitHub > GitHub account…** (optionally
   remembered in `~/.config/mdedit/github_token`, readable only by you);
2. the `GITHUB_TOKEN` or `GH_TOKEN` environment variable;
3. the sign-in of the GitHub CLI (`gh auth token`), if `gh` is installed.

Use a fine-grained token with **Contents: Read and write** permission for the
repositories you edit, or a classic token with the `repo` scope. The token is
kept in the mdedit program on your computer and is never sent to the browser
page.

For GitHub Enterprise Server, set `GITHUB_API_URL`, for example
`GITHUB_API_URL=https://github.example.com/api/v3 mdedit`.

## Supported Markdown

CommonMark basics plus GitHub extensions:

headings (ATX and setext), paragraphs, **bold**, *italic*, ~~strikethrough~~,
`inline code`, links (inline, reference and `<autolinks>`), images, block
quotes, nested bulleted, numbered and task lists, fenced and indented code
blocks with a language label, horizontal lines, tables with column alignment,
hard line breaks, the inline HTML tags `<u>`, `<sub>`, `<sup>`, `<mark>`,
`<kbd>` and `<br>`, colored and highlighted text (`<span style="color: ...;
background-color: ...">`), TeX math (`$...$`, `$$...$$` and ```` ```math ````
blocks), and aligned or shaded blocks (`<div align="..." style="background-color: ...">`).

mdedit writes Markdown in one consistent style. When you save a file that was
written in a different style, it can change in ways that do not change what
the document looks like: `*` bullets become `-`, reference links become inline
links, and table columns are padded. Raw HTML blocks other than the tags listed
above are shown as text.

## Security

The server listens on `127.0.0.1` only. Each session gets a random access
token, which is part of the URL that mdedit opens, and is then kept in a
browser cookie that other websites cannot use. Requests from other origins
and other host names are refused.

## Keyboard shortcuts

On macOS, use Cmd in place of Ctrl.

| Action | Shortcut |
| --- | --- |
| New / Open / Save / Save as | Ctrl+Alt+N / Ctrl+O / Ctrl+S / Ctrl+Shift+S |
| Open from GitHub / Save to GitHub | Ctrl+Alt+O / Ctrl+Alt+S |
| Undo / Redo | Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) |
| Bold / Italic / Underline / Strikethrough | Ctrl+B / Ctrl+I / Ctrl+U / Ctrl+Shift+X |
| Inline code / Link | Ctrl+E / Ctrl+K |
| Normal text / Heading 1 to 6 | Ctrl+Alt+0 / Ctrl+Alt+1 to 6 |
| Numbered / bulleted / task list | Ctrl+Shift+7 / 8 / 9 |
| Block quote / Code block | Ctrl+Shift+B / Ctrl+Alt+C |
| Find / Replace / Next / Previous | Ctrl+F / Ctrl+H / F3 / Shift+F3 |
| Markdown source / Split view / Outline | Ctrl+/ / Ctrl+\ / Ctrl+Shift+O |
| Align left / center / right / justified | Ctrl+Shift+L / E / R / J |
| Inline / display equation | Ctrl+M / Ctrl+Shift+M |
| Edit the selected equation | Enter (or double-click) |
| Leave a code block, quote or table | Ctrl+Enter |

Help > Keyboard shortcuts lists all shortcuts.

# Maintenance

## Run tests

    pip install -e . pytest
    pytest

The Markdown engine tests need `node`, and its round-trip tests also need the
`jsdom` package; the palette test needs the `mathjax` npm package (version 3);
the browser tests need `playwright`. Tests that cannot
run are skipped. See [`mdedit/_test/README.md`](mdedit/_test/README.md).

## Test coverage

    pip install pytest-cov
    pytest --cov --cov-report=html   # report in htmlcov/

CI measures coverage on every push and pull request to `main` (job summary
and `coverage-report` artifact of the Validation workflow); the report of the
latest passing run on `main` is published at
https://dchassin.github.io/mdedit/coverage/.

## Update docs

    make docs   # pdoc output in docs/ (not committed)

The Documentation workflow (`.github/workflows/deploy-pages.yaml`) publishes
the docs and the coverage report to GitHub Pages after each passing
Validation run on `main`, and when the `Makefile` or the workflow changes.
It needs **Settings > Pages > Source: GitHub Actions** in the repository.

## Code layout

The editor is plain HTML, CSS and JavaScript in `mdedit/static/`:
`markdown.js` converts between Markdown and HTML, `app.js` contains the
editor, and `equation.js` the equation editor and palettes, with MathJax in
`mdedit/static/mathjax/`. `mdedit/server.py` is the local server, `mdedit/github.py` the GitHub
REST API client and `mdedit/lifecycle.py` tracks open tabs. See
[`MANIFEST.md`](MANIFEST.md) for every file.

# License

MIT, see [`LICENSE`](LICENSE).

mdedit includes MathJax 3.2.2 (`mdedit/static/mathjax/tex-svg-full.js`),
by The MathJax Consortium, under the Apache License 2.0
(`mdedit/static/mathjax/LICENSE`).
