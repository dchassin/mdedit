"""WYSIWYG Markdown editor for local files and GitHub repositories

Syntax
------

    mdedit [-h] [-p PORT] [--no-browser] [--on-close {ask,stop,keep}] [-d] [-w] [-V] [FILE|FOLDER|URL]

Positional arguments
--------------------

  - `FILE`: Markdown file to open; it is created on the first save if it does not exist

  - `FOLDER`: folder to start in (used by the Open and Save dialogs)

  - `URL`: GitHub URL of a Markdown file, folder or repository to open

Optional arguments
------------------

  - `-d|--debug`: enable debug logging and traceback on exceptions

  - `-h|--help`: show this help message and exit

  - `-p|--port PORT`: port to listen on (default: any free port)

  - `--no-browser`: print the URL instead of opening a browser window

  - `--on-close {ask,stop,keep}`: what to do when the last editor tab is closed
    (default `ask`, or the `MDEDIT_ON_CLOSE` environment variable)

  - `-V|--version`: show the version and exit

  - `-w|--warning`: enable warning messages from python

Description
-----------

`mdedit` starts a local web server and opens the editor in the default web
browser. The editor shows formatted text with the menus (File, Edit, View,
Insert, Format, Table, Help) and toolbar of a word processor, and saves plain
Markdown, either to a file on the computer or as a commit to a GitHub
repository. TeX equations (amsmath and amssymb) are typeset with MathJax and
edited in a popup window with symbol palettes and a live preview.

Given a Markdown document, the editor is expected to satisfy:

  1. **Round trip.** Converting Markdown to the editor view and back gives the
     same Markdown on the second and later conversions (the first conversion
     may normalize style, see below).

  2. **Local files.** Save writes the file atomically and refuses to overwrite
     a file changed by another program without asking.

  3. **GitHub.** Save on a file opened from GitHub commits it with a message of
     the form `<summary>\\n\\n<description>\\n\\nFile: <path>`, to the same
     branch or to a new branch, and refuses to overwrite a newer commit of the
     file without asking.

  4. **Access.** The server listens on 127.0.0.1 only; every request must carry
     the per-session token from the launch URL (kept in a per-port cookie).

  5. **Lifecycle.** File > Quit stops the server and closes the tab. When the
     last tab closes, the server asks (desktop dialog and terminal) whether to
     stop, unless `--on-close` says otherwise.

  6. **Equations.** `$tex$`, `$$tex$$` and ```` ```math ```` blocks keep their
     TeX source exactly (apart from surrounding spaces); a `$` in text that
     could start an equation is saved as `\\$`. Equations are numbered as in
     amsmath, and every palette entry of the equation editor typesets without
     error.

  7. **Alignment.** Blocks aligned center, right or justified are saved as
     `<div align="...">` groups (the HTML GitHub renders) and read back with
     the same alignment.

  8. **Colors.** Text color and text background are saved as
     `<span style="color: #rrggbb; background-color: #rrggbb">`, paragraph
     backgrounds as `<div style="background-color: #rrggbb">` around the
     blocks, and read back the same; style values other than plain colors
     are never written.

What is not promised
--------------------

  - Markdown is written in one style: `*` bullets become `-`, reference links
    become inline links, indented code becomes fenced code and table columns
    are padded.

  - Raw HTML blocks are shown as text; only the inline tags `<u>`, `<sub>`,
    `<sup>`, `<mark>`, `<kbd>` and `<br>` are kept.

  - Pasting or dropping image files is not supported (use Insert > Image).

  - GitHub does not display text colors or backgrounds (it strips `style`
    attributes).

  - Alignment inside list items, and of code blocks, tables, lines and
    display equations, is not kept; one-line `<p align>`/`<h1 align>` forms
    are saved as `<div align>`.

  - The browser may refuse to close a tab that has other pages in its
    history; the tab then shows that mdedit has stopped.

  - The desktop dialogs (macOS, Windows, zenity, kdialog, Tk) are tested only
    through stand-ins in CI.

  - `\\eqref` and `\\ref` to an equation later in the document show `(???)`;
    `\\intertext` is not available (MathJax 3 limits).

```mermaid
flowchart LR
    browser[Browser tab<br/>app.js + markdown.js] -- JSON API --> server[mdedit.server]
    server -- files --> disk[(Local files)]
    server -- REST API --> github[(GitHub)]
    browser -- tab events --> lifecycle[mdedit.lifecycle]
    browser -- TeX --> mathjax[static/mathjax<br/>MathJax 3, SVG]
    lifecycle -- stop? --> server
```
"""

try:
    import importlib.metadata
    __version__ = importlib.metadata.version("mdedit")
except Exception:  # pylint: disable=broad-exception-caught
    __version__ = "dev"

# re-export the public API
from mdedit.cli import main  # pylint: disable=wrong-import-position
