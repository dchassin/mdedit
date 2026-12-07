"""Keep track of open editor tabs and ask whether to stop the server when the last one closes.

Browsers do not let a closing page ask its own questions, so each tab reports itself
to the server (on load, every 20 seconds, and with a beacon when it closes). When no
tab is left after a short grace period (long enough for a page reload), the server
asks the person, in a desktop dialog and in the terminal, whether it should stop.
"""

from __future__ import annotations

import os
import queue
import shutil
import subprocess
import sys
import threading
import time

GRACE_SECONDS = 4.0        # a reload reconnects well within this
EXPIRE_SECONDS = 300.0     # a tab that stopped reporting (crashed browser) counts as closed
QUESTION = "All mdedit tabs in your browser were closed.\n\nStop the mdedit server?"

_stdin_lines: "queue.Queue[str] | None" = None


def _stdin_queue() -> "queue.Queue[str]":
    """One background reader for the terminal, started the first time a question is asked."""
    global _stdin_lines  # pylint: disable=global-statement
    if _stdin_lines is None:
        _stdin_lines = queue.Queue()

        def reader():
            for line in sys.stdin:
                _stdin_lines.put(line)

        threading.Thread(target=reader, daemon=True).start()
    return _stdin_lines


_PY_DIALOG = r"""
import sys
text = sys.argv[1]
if sys.platform == "win32":
    import ctypes
    # MB_YESNO | MB_ICONQUESTION | MB_SETFOREGROUND | MB_TOPMOST
    r = ctypes.windll.user32.MessageBoxW(None, text, "mdedit", 0x4 | 0x20 | 0x10000 | 0x40000)
    sys.exit(0 if r == 6 else 1)
try:
    import tkinter
    from tkinter import messagebox
    root = tkinter.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    ok = messagebox.askyesno("mdedit", text, parent=root)
    sys.exit(0 if ok else 1)
except Exception:
    sys.exit(2)
"""


def dialog_command(text: str):
    """Return (argv, interpret) for a native yes/no dialog, or None if none can be shown."""
    if os.environ.get("MDEDIT_NO_DIALOG"):
        return None
    if sys.platform == "darwin" and shutil.which("osascript"):
        script = ('display dialog "{}" with title "mdedit" buttons {{"Keep running", "Stop server"}} '
                  'default button "Stop server" with icon note').format(text.replace('"', '\\"'))

        def interpret(code, out):  # pylint: disable=unused-argument
            if "Stop server" in out:
                return True
            if "Keep running" in out:
                return False
            return None
        return ["osascript", "-e", script], interpret
    if sys.platform == "win32":
        return [sys.executable, "-c", _PY_DIALOG, text.replace("\n\n", "\n")], \
            lambda code, out: {0: True, 1: False}.get(code)
    if os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"):
        if shutil.which("zenity"):
            return ["zenity", "--question", "--title=mdedit", f"--text={text}", "--ok-label=Stop server",
                    "--cancel-label=Keep running"], lambda code, out: {0: True, 1: False}.get(code)
        if shutil.which("kdialog"):
            return ["kdialog", "--title", "mdedit", "--yes-label", "Stop server", "--no-label", "Keep running",
                    "--yesno", text], lambda code, out: {0: True, 1: False}.get(code)
        return [sys.executable, "-c", _PY_DIALOG, text], lambda code, out: {0: True, 1: False}.get(code)
    return None


def ask_yes_no(cancel: threading.Event, out=None) -> bool | None:
    """Ask in a desktop dialog and in the terminal at the same time; the first answer wins.

    Returns True (stop), False (keep running) or None when `cancel` was set first
    (a tab connected again) or no way to ask exists.
    """
    out = out or sys.stdout
    use_tty = bool(sys.stdin) and sys.stdin.isatty()
    proc = interpret = None
    spec = dialog_command(QUESTION)
    if spec:
        argv, interpret = spec
        try:
            flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW
            proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                                    creationflags=flags)
        except OSError:
            proc = None
    if not proc and not use_tty:
        return None
    lines = None
    if use_tty:
        lines = _stdin_queue()
        while not lines.empty():
            lines.get_nowait()
        out.write("\nAll mdedit tabs were closed. Stop the server? [Y/n] ")
        out.flush()
    try:
        while True:
            if cancel.is_set():
                if use_tty:
                    out.write("\n(an mdedit tab is open again; the server keeps running)\n")
                    out.flush()
                return None
            if proc is not None and proc.poll() is not None:
                answer = interpret(proc.returncode, proc.stdout.read() if proc.stdout else "")
                proc = None
                if answer is not None:
                    if use_tty:
                        out.write(("y" if answer else "n") + "  (answered in the dialog)\n")
                        out.flush()
                    return answer
                if not use_tty:
                    return None  # the dialog could not be shown
            if lines is not None:
                try:
                    reply = lines.get(timeout=0.2).strip().lower()
                except queue.Empty:
                    continue
                if reply in ("", "y", "yes"):
                    return True
                if reply in ("n", "no"):
                    return False
                out.write("Please answer y or n: ")
                out.flush()
            else:
                time.sleep(0.2)
    finally:
        if proc is not None and proc.poll() is None:
            proc.kill()


class TabMonitor:
    def __init__(self, stop, mode: str = "ask", url_getter=lambda: "", out=None):
        self.stop = stop                  # callable that shuts the server down
        self.mode = mode                  # "ask", "stop" or "keep"
        self.url_getter = url_getter
        self.out = out or sys.stdout
        self.tabs: dict = {}
        self.lock = threading.Lock()
        self.closed_at: float | None = None
        self.ever_connected = False
        self.asking: threading.Event | None = None
        self.stopping = False
        threading.Thread(target=self._loop, daemon=True).start()

    # ------------------------------------------------------------ events from tabs
    def event(self, kind: str, tab: str, dirty: bool = False) -> None:
        if not tab:
            return
        now = time.time()
        with self.lock:
            if kind in ("hello", "ping"):
                self.tabs[tab] = {"seen": now, "dirty": dirty, "frozen": False}
                self.ever_connected = True
                self.closed_at = None
                if self.asking is not None:
                    self.asking.set()
            elif kind == "freeze":
                # the browser suspended the tab or kept it in its back/forward cache
                if tab in self.tabs:
                    self.tabs[tab]["frozen"] = True
            elif kind == "bye":
                self.tabs.pop(tab, None)
                if not self.tabs:
                    self.closed_at = now

    def open_tabs(self) -> int:
        with self.lock:
            return len(self.tabs)

    # ------------------------------------------------------------ monitor
    def _loop(self) -> None:
        last = time.time()
        while not self.stopping:
            time.sleep(1.0)
            now = time.time()
            with self.lock:
                if now - last > 30:
                    # the computer was asleep: give every tab time to report again
                    for t in self.tabs.values():
                        t["seen"] = now
                last = now
                for tab, t in list(self.tabs.items()):
                    # never drop a tab that has unsaved changes or was frozen by the browser
                    if not t["dirty"] and not t["frozen"] and now - t["seen"] > EXPIRE_SECONDS:
                        del self.tabs[tab]
                        if not self.tabs:
                            self.closed_at = now
                due = (not self.tabs and self.ever_connected and self.closed_at is not None
                       and now - self.closed_at >= GRACE_SECONDS and self.asking is None)
                if due:
                    self.closed_at = None
                    self.asking = threading.Event()
                    cancel = self.asking
            if due:
                threading.Thread(target=self._decide, args=(cancel,), daemon=True).start()

    def _decide(self, cancel: threading.Event) -> None:
        try:
            if self.mode == "keep":
                return
            if self.mode == "stop":
                answer = True
            else:
                answer = ask_yes_no(cancel, self.out)
            if self.stopping:
                return
            if answer and self.open_tabs() == 0 and not cancel.is_set():
                self.stopping = True
                self.out.write("mdedit stopped because its browser tabs were closed.\n")
                self.out.flush()
                self.stop()
            elif answer is None and not cancel.is_set():
                self.out.write("All mdedit tabs were closed, but no dialog or terminal is available to ask "
                               f"whether to stop. mdedit keeps running at {self.url_getter()}; "
                               "use --on-close stop to stop it automatically.\n")
                self.out.flush()
            elif answer is False:
                self.out.write(f"mdedit keeps running. Open {self.url_getter()} to edit again, "
                               "or press Ctrl+C to stop it.\n")
                self.out.flush()
        finally:
            with self.lock:
                self.asking = None
