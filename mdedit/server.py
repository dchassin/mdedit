"""Local HTTP server backing the mdedit browser interface.

The server binds to the loopback interface only and protects every API call
with a random session token (delivered once in the launch URL, then kept in a
SameSite=Strict cookie), so other web pages and other local users cannot read
or write files through it.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import sys
import tempfile
import threading
import webbrowser
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import resources
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import __version__
from .github import GitHub, GitHubError
from .lifecycle import TabMonitor

MD_EXTENSIONS = {".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".txt"}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp", ".ico", ".avif"}
MAX_RECENT = 12
MAX_BODY = 64 * 1024 * 1024


def config_dir() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME")
    if sys.platform == "win32":
        base = os.environ.get("APPDATA", base)
    elif sys.platform == "darwin" and not base:
        base = str(Path.home() / "Library" / "Application Support")
    path = Path(base) if base else Path.home() / ".config"
    return path / "mdedit"


def load_recent() -> list:
    try:
        data = json.loads((config_dir() / "recent.json").read_text("utf-8"))
        return [p for p in data if isinstance(p, str)][:MAX_RECENT]
    except (OSError, ValueError):
        return []


def add_recent(path: str) -> list:
    recent = [p for p in load_recent() if p != path]
    recent.insert(0, path)
    recent = recent[:MAX_RECENT]
    try:
        cfg = config_dir()
        cfg.mkdir(parents=True, exist_ok=True)
        (cfg / "recent.json").write_text(json.dumps(recent, indent=1), "utf-8")
    except OSError:
        pass
    return recent


def recent_key(g: dict) -> str:
    """Recent-files entry for a file in a GitHub repository."""
    return "gh:" + json.dumps({"owner": g["owner"], "repo": g["repo"], "branch": g["branch"], "path": g["path"]},
                              separators=(",", ":"))


STATIC_NAME = re.compile(r"^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$")


def static_file(name: str) -> bytes:
    """Contents of a file in the package's static folder (`name` may contain `/`)"""
    target = resources.files("mdedit").joinpath("static")
    for part in name.split("/"):
        target = target.joinpath(part)
    return target.read_bytes()


def file_info(path: Path) -> dict:
    st = path.stat()
    return {"path": str(path), "mtime": st.st_mtime, "size": st.st_size}


def atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".mdedit-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
            fh.write(text)
        if path.exists():
            try:
                os.chmod(tmp, path.stat().st_mode & 0o7777)
            except OSError:
                pass
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


ACCESS_PAGE = b"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>mdedit</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;color:#1f2328}
h1{font-weight:500}input{width:100%;padding:8px 10px;font:14px ui-monospace,monospace;border:1px solid #d0d7de;border-radius:6px;box-sizing:border-box}
button{margin-top:10px;padding:8px 18px;border:0;border-radius:6px;background:#2f6fde;color:#fff;font:inherit;cursor:pointer}
p{color:#555}</style></head><body>
<h1>mdedit needs its access link</h1>
<p>This page was opened without the access link of the mdedit session running on this port,
or it belongs to a session that has ended.</p>
<p>Open the link that the <code>mdedit</code> command printed in the terminal, or paste the
token from that link (the text after <code>token=</code>):</p>
<form method="get" action="/"><input name="token" autocomplete="off" spellcheck="false" autofocus
placeholder="access token"><button type="submit">Open mdedit</button></form>
</body></html>"""


class EditorState:
    def __init__(self, initial: Path | None, token: str, initial_url: str | None = None):
        self.initial = initial
        self.initial_url = initial_url
        self.token = token
        self.url = ""
        self.monitor: TabMonitor | None = None
        self.github = GitHub(config_dir() / "github_token", user_agent=f"mdedit/{__version__}")
        self.server: ThreadingHTTPServer | None = None


class Handler(BaseHTTPRequestHandler):
    server_version = f"mdedit/{__version__}"
    state: EditorState  # set on the subclass created in serve()

    # ------------------------------------------------------------ utils
    def log_message(self, fmt, *args):  # pylint: disable=arguments-differ
        # quiet unless MDEDIT_DEBUG is set
        if os.environ.get("MDEDIT_DEBUG"):
            sys.stderr.write("mdedit: " + fmt % args + "\n")

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").split(":")[0].strip("[]").lower()
        return host in {"127.0.0.1", "localhost", "::1"}

    def _cookie_name(self) -> str:
        # Cookies are shared by all ports of a host, so each server port gets its own cookie.
        return f"mdedit_{self.server.server_address[1]}"

    def _authorized(self, query: dict | None = None) -> bool:
        """Accept the request if any credential it carries matches this session's token.

        A browser can still hold a cookie from an earlier mdedit session; that stale value
        must not hide a valid token in the URL.
        """
        candidates = [self.headers.get("X-MDEdit-Token")]
        try:
            cookie = SimpleCookie(self.headers.get("Cookie") or "")
            if self._cookie_name() in cookie:
                candidates.append(cookie[self._cookie_name()].value)
        except Exception:  # pylint: disable=broad-exception-caught
            # malformed Cookie header from another local app
            pass
        if query:
            candidates.extend(query.get("token") or [])
        expected = self.state.token.encode()
        return any(c and secrets.compare_digest(c.encode(), expected) for c in candidates)

    def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, obj, code: int = 200):
        self._send(code, json.dumps(obj).encode("utf-8"), "application/json; charset=utf-8")

    def _error(self, msg: str, code: int = 400):
        self._json({"error": msg}, code)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ValueError("request too large")
        raw = self.rfile.read(length) if length else b"{}"
        data = json.loads(raw.decode("utf-8") or "{}")
        if not isinstance(data, dict):
            raise ValueError("expected a JSON object")
        return data

    # ------------------------------------------------------------ GET
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self._host_ok():
            return self._error("bad host", 403)
        url = urlparse(self.path)
        query = parse_qs(url.query)
        path = url.path

        if path == "/" or path == "/index.html":
            if not self._authorized(query):
                if "token" in query:
                    sys.stderr.write("mdedit: a browser tab used an access link from another mdedit session.\n"
                                     f"  Open this session's link instead: {self.state.url}\n")
                return self._send(403, ACCESS_PAGE, "text/html; charset=utf-8",
                                  {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"})
            if "token" in query:
                # Keep the token in a cookie for this port, then drop it from the address bar.
                target = "/?blank=1" if "blank" in query else "/"
                self.send_response(303)
                self.send_header("Location", target)
                self.send_header("Set-Cookie", f"{self._cookie_name()}={self.state.token}; Path=/; HttpOnly; "
                                               "SameSite=Strict")
                self.send_header("Content-Length", "0")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return None
            extra = {}
            body = static_file("index.html").replace(b"{{VERSION}}", __version__.encode())
            return self._send(200, body, "text/html; charset=utf-8", extra)

        if path.startswith("/static/"):
            name = path[len("/static/"):]
            # plain names in static/ and its subfolders (static/mathjax/); no "..", hidden or empty parts
            if not STATIC_NAME.match(name) or any(part.startswith(".") for part in name.split("/")):
                return self._error("not found", 404)
            try:
                body = static_file(name)
            except (FileNotFoundError, IsADirectoryError, OSError):
                return self._error("not found", 404)
            ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype.endswith("javascript"):
                ctype += "; charset=utf-8"
            return self._send(200, body, ctype)

        if not self._authorized(query):
            return self._error("unauthorized", 401)

        if path == "/api/state":
            init = self.state.initial
            out = {"version": __version__, "cwd": os.getcwd(), "home": str(Path.home()),
                   "sep": os.sep, "recent": load_recent(), "path": None, "content": "", "mtime": None,
                   "initialUrl": None if "blank" in query else self.state.initial_url}
            if init is not None and "blank" not in query:
                out["path"] = str(init)
                if init.exists():
                    try:
                        out["content"] = init.read_text("utf-8")
                        out["mtime"] = init.stat().st_mtime
                    except (OSError, UnicodeDecodeError) as exc:
                        out["loadError"] = str(exc)
            return self._json(out)

        if path == "/api/gh/raw":
            g = {k: (query.get(k) or [""])[0] for k in ("owner", "repo", "ref", "path")}
            if os.path.splitext(g["path"])[1].lower() not in IMAGE_EXTENSIONS:
                return self._error("not found", 404)
            try:
                data, ctype = self.state.github.raw_file(g["owner"], g["repo"], g["ref"], g["path"])
            except GitHubError as exc:
                return self._error(str(exc), exc.status)
            ctype = mimetypes.guess_type(g["path"])[0] or "application/octet-stream"
            extra = {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
                     "Cache-Control": "private, max-age=300"}
            return self._send(200, data, ctype, extra)

        if path == "/api/file":
            target = (query.get("path") or [""])[0]
            p = Path(target).expanduser()
            if p.suffix.lower() not in IMAGE_EXTENSIONS or not p.is_file():
                return self._error("not found", 404)
            ctype = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
            try:
                data = p.read_bytes()
            except OSError:
                return self._error("not found", 404)
            extra = {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"}
            return self._send(200, data, ctype, extra)

        return self._error("not found", 404)

    # ------------------------------------------------------------ POST
    def do_POST(self):
        if not self._host_ok():
            return self._error("bad host", 403)
        if not self._authorized():
            return self._error("unauthorized", 401)
        # Reject cross-site form posts: require JSON and same origin when present.
        if "application/json" not in (self.headers.get("Content-Type") or ""):
            return self._error("expected JSON", 415)
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).hostname not in {"127.0.0.1", "localhost", "::1"}:
            return self._error("bad origin", 403)
        try:
            data = self._body()
        except (ValueError, UnicodeDecodeError) as exc:
            return self._error(str(exc))

        route = urlparse(self.path).path
        try:
            if route == "/api/open":
                return self._open(data)
            if route == "/api/save":
                return self._save(data)
            if route == "/api/list":
                return self._list(data)
            if route == "/api/export":
                return self._export(data)
            if route == "/api/stat":
                p = Path(data.get("path", "")).expanduser()
                return self._json(file_info(p) if p.exists() else {"path": str(p), "missing": True})
            if route.startswith("/api/gh/"):
                return self._github(route[len("/api/gh/"):], data)
            if route == "/api/tab":
                if self.state.monitor:
                    self.state.monitor.event(str(data.get("event") or ""), str(data.get("id") or "")[:64],
                                             bool(data.get("dirty")))
                return self._json({"ok": True})
            if route == "/api/quit":
                if self.state.monitor:
                    self.state.monitor.stopping = True
                self._json({"ok": True})
                threading.Thread(target=self.state.server.shutdown, daemon=True).start()
                return None
        except PermissionError as exc:
            return self._error(f"Permission denied: {exc.filename or ''}", 403)
        except FileNotFoundError as exc:
            return self._error(f"File not found: {exc.filename or ''}", 404)
        except IsADirectoryError as exc:
            return self._error(f"Is a directory: {exc.filename or ''}", 400)
        except UnicodeDecodeError:
            return self._error("The file is not valid UTF-8 text.", 400)
        except OSError as exc:
            return self._error(str(exc), 500)
        return self._error("not found", 404)

    # ------------------------------------------------------------ GitHub
    def _github(self, action: str, data: dict):
        gh = self.state.github
        g = {k: str(data.get(k) or "") for k in ("owner", "repo", "branch", "path")}
        try:
            if action == "status":
                return self._json(gh.status())
            if action == "token":
                return self._json(gh.set_token(str(data.get("token") or ""), bool(data.get("remember"))))
            if action == "repos":
                return self._json({"repos": gh.repos()})
            if action == "repo":
                return self._json(gh.repo_info(g["owner"], g["repo"]))
            if action == "resolve":
                return self._json(gh.resolve_url(str(data.get("url") or "")))
            if action == "list":
                return self._json({"entries": gh.list_dir(g["owner"], g["repo"], g["branch"], g["path"])})
            if action == "stat":
                info = gh.stat(g["owner"], g["repo"], g["branch"], g["path"])
                return self._json({"missing": True} if info is None else {"sha": info.get("sha")})
            if action == "open":
                res = gh.open_file(g["owner"], g["repo"], g["branch"], g["path"])
                res["recent"] = add_recent(recent_key(g))
                return self._json(res)
            if action == "save":
                content = data.get("content", "")
                message = str(data.get("message") or "").strip()
                if not isinstance(content, str) or not message:
                    return self._error("A commit summary is required.")
                res = gh.save_file(g["owner"], g["repo"], g["branch"], g["path"], content, message,
                                   data.get("sha") or None, str(data.get("newBranch") or "").strip() or None)
                res["recent"] = add_recent(recent_key({**g, "branch": res["branch"]}))
                return self._json(res)
        except GitHubError as exc:
            out = {"error": str(exc)}
            if exc.data.get("conflict"):
                out["conflict"] = True
            return self._json(out, exc.status if 400 <= exc.status < 600 else 502)
        return self._error("not found", 404)

    def _resolve(self, raw: str) -> Path:
        if not raw:
            raise FileNotFoundError(2, "No path given", "")
        p = Path(raw).expanduser()
        if not p.is_absolute():
            p = Path.cwd() / p
        return p.resolve()

    def _open(self, data):
        p = self._resolve(data.get("path", ""))
        text = p.read_text("utf-8")
        recent = add_recent(str(p))
        return self._json({**file_info(p), "content": text, "recent": recent})

    def _save(self, data):
        p = self._resolve(data.get("path", ""))
        content = data.get("content", "")
        if not isinstance(content, str):
            return self._error("content must be text")
        expected = data.get("mtime")
        if p.exists() and expected is not None and not data.get("force"):
            current = p.stat().st_mtime
            if abs(current - float(expected)) > 1e-3:
                return self._json({"conflict": True, "mtime": current}, 409)
        if p.exists() and not data.get("overwrite", True) and expected is None:
            return self._json({"exists": True}, 409)
        atomic_write(p, content)
        recent = add_recent(str(p))
        return self._json({**file_info(p), "ok": True, "recent": recent})

    def _export(self, data):
        p = self._resolve(data.get("path", ""))
        atomic_write(p, data.get("content", ""))
        return self._json({**file_info(p), "ok": True})

    def _list(self, data):
        raw = data.get("path") or os.getcwd()
        p = Path(raw).expanduser()
        if not p.is_absolute():
            p = Path.cwd() / p
        p = p.resolve()
        if p.is_file():
            p = p.parent
        show_hidden = bool(data.get("hidden"))
        entries = []
        try:
            with os.scandir(p) as it:
                for e in it:
                    if not show_hidden and e.name.startswith("."):
                        continue
                    try:
                        is_dir = e.is_dir()
                        st = e.stat()
                    except OSError:
                        continue
                    entries.append({"name": e.name, "dir": is_dir,
                                    "size": None if is_dir else st.st_size, "mtime": st.st_mtime,
                                    "ext": "" if is_dir else os.path.splitext(e.name)[1].lower()})
        except PermissionError:
            return self._error(f"Permission denied: {p}", 403)
        entries.sort(key=lambda x: (not x["dir"], x["name"].lower()))
        parent = str(p.parent) if p.parent != p else None
        roots = []
        if sys.platform == "win32":
            import string
            roots = [f"{d}:\\" for d in string.ascii_uppercase if os.path.exists(f"{d}:\\")]
        return self._json({"path": str(p), "parent": parent, "entries": entries, "roots": roots,
                           "home": str(Path.home()), "cwd": os.getcwd()})


def make_server(path: Path | None = None, host: str = "127.0.0.1", port: int = 0, token: str | None = None,
                initial_url: str | None = None, on_close: str = "ask"):
    """Create the editor server without starting it

    Arguments
    ---------

      - `path`: Markdown file to open first (or `None`)
      - `host`: interface to listen on (only loopback addresses are accepted by the handler)
      - `port`: port to listen on (0 picks a free port)
      - `token`: session access token (default: a new random token)
      - `initial_url`: GitHub URL to open first (or `None`)
      - `on_close`: `"ask"`, `"stop"` or `"keep"`: what to do when the last tab closes

    Returns
    -------

      - `tuple`: `(httpd, state, url)` where `url` is the launch URL with the token
    """
    assert on_close in ("ask", "stop", "keep"), f"on_close={on_close!r} is not ask, stop or keep"
    token = token or secrets.token_urlsafe(24)
    state = EditorState(path, token, initial_url)
    handler = type("MDEditHandler", (Handler,), {"state": state})
    httpd = ThreadingHTTPServer((host, port), handler)
    httpd.daemon_threads = True
    state.server = httpd
    real_port = httpd.server_address[1]
    shown_host = "127.0.0.1" if host in ("0.0.0.0", "") else host
    url = f"http://{shown_host}:{real_port}/?token={token}"
    state.url = url
    state.monitor = TabMonitor(lambda: threading.Thread(target=httpd.shutdown, daemon=True).start(),
                               mode=on_close, url_getter=lambda: url)
    return httpd, state, url


def serve(path: Path | None, host: str = "127.0.0.1", port: int = 0, open_browser: bool = True,
          token: str | None = None, initial_url: str | None = None, on_close: str = "ask") -> None:
    """Run the editor server until File > Quit, Ctrl+C, or the last tab closes and the person agrees

    Arguments are those of `make_server`, plus `open_browser`: open the launch URL in the
    default web browser.
    """
    httpd, state, url = make_server(path, host, port, token, initial_url, on_close)
    when = {"ask": "When you close its last browser tab, mdedit asks whether to stop.",
            "stop": "mdedit stops when you close its last browser tab.",
            "keep": "mdedit keeps running after you close its browser tabs."}[on_close]
    print(f"mdedit {__version__} running at:\n  {url}\n{when}\nPress Ctrl+C (or File > Quit) to stop.", flush=True)
    if open_browser:
        threading.Timer(0.3, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\nmdedit stopped.")
    finally:
        state.monitor.stopping = True
        httpd.server_close()
