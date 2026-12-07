"""Command line interface

See `mdedit` for the command syntax.

Examples
--------

    mdedit --no-browser notes.md

outputs

    mdedit 0.0.0 running at:
      http://127.0.0.1:52817/?token=Jx2...
    When you close its last browser tab, mdedit asks whether to stop.
    Press Ctrl+C (or File > Quit) to stop.

(The port and token differ on every run.)
"""

from __future__ import annotations

import argparse
import logging
import os
import re
import sys
import warnings
from pathlib import Path

from mdedit import __version__

_logger = logging.getLogger(__file__)

ON_CLOSE = ("ask", "stop", "keep")


def main(argv: list[str] | None = None) -> int:
    """Command line entry point

    Arguments
    ---------

      - `argv`: command line arguments (default `sys.argv[1:]`)

    Returns
    -------

      - `int`: exit code (0 on success)
    """
    env_on_close = os.environ.get("MDEDIT_ON_CLOSE")
    parser = argparse.ArgumentParser(prog="mdedit",
        description="WYSIWYG Markdown editor that runs in your browser.",
        epilog="See https://github.com/dchassin/mdedit for full documentation.")
    parser.add_argument("file", nargs="?",
        help="Markdown file to open (created on first save if missing), a folder to start in, "
             "or the URL of a Markdown file on GitHub")
    parser.add_argument("-p", "--port", type=int, default=0,
        help="port to listen on (default: any free port)")
    parser.add_argument("--no-browser", action="store_true",
        help="print the URL instead of opening a browser window")
    parser.add_argument("--on-close", choices=ON_CLOSE, default=env_on_close if env_on_close in ON_CLOSE else "ask",
        help="what to do when the last editor tab is closed: ask whether to stop the server "
             "(default), stop it, or keep it running (environment: MDEDIT_ON_CLOSE)")
    parser.add_argument("-d", "--debug", action="store_true",
        help="enable debug logging and traceback on exceptions")
    parser.add_argument("-w", "--warning", action="store_true",
        help="enable warning messages from python")
    parser.add_argument("-V", "--version", action="version", version=f"mdedit {__version__}")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.DEBUG if args.debug else logging.WARNING)
    if not args.warning:
        warnings.simplefilter("ignore")
    if args.debug:
        os.environ["MDEDIT_DEBUG"] = "1"  # request logging in the server

    try:
        # imported here so that `mdedit --help` stays fast
        from mdedit.server import add_recent, serve  # pylint: disable=import-outside-toplevel

        path = None
        initial_url = None
        if args.file and re.match(r"^https?://", args.file):
            initial_url = args.file
        elif args.file:
            path = Path(args.file).expanduser().resolve()
            if path.is_dir():
                os.chdir(path)
                path = None
            else:
                add_recent(str(path))
        serve(path, port=args.port, open_browser=not args.no_browser, initial_url=initial_url,
              on_close=args.on_close)
        return 0
    except Exception as err:  # pylint: disable=broad-exception-caught
        if args.debug:
            raise
        print(f"ERROR [mdedit]: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
