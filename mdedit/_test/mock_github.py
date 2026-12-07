"""In-memory stand-in for the GitHub REST endpoints that mdedit uses

Serves one private repository, `acme/docs`, with branches `main` and
`feature/x`. Requests must carry `Authorization: Bearer testtoken`. Commits
are recorded in `MockGitHub.commits`.
"""

import base64
import hashlib
import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

TOKEN = "testtoken"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


def sha1(data: bytes) -> str:
    """Content hash used as the blob sha"""
    return hashlib.sha1(data).hexdigest()


class MockGitHub:
    """Start with `MockGitHub()`, stop with `.close()`; `.url` is the API base URL"""

    def __init__(self):
        self.branches = {
            "main": {"README.md": b"# Acme docs\n\nSee the [guide](guide/intro.md).\n\n![logo](img/pic.png)\n",
                     "guide/intro.md": b"# Intro\n\nHello from **GitHub**.\n",
                     "img/pic.png": PNG,
                     "big.md": b"# Big\n" + b"x" * 64},
            "feature/x": {"README.md": b"# On feature branch\n"},
        }
        self.commits = []
        mock = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):  # quiet
                pass

            def send(self, code, obj=None, raw=None, ctype="application/json"):
                body = raw if raw is not None else json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def body(self):
                return json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")

            def do_GET(self):
                mock.route(self, "GET")

            def do_POST(self):
                mock.route(self, "POST")

            def do_PUT(self):
                mock.route(self, "PUT")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def close(self):
        """Stop the server"""
        self.httpd.shutdown()
        self.httpd.server_close()

    # pylint: disable=too-many-return-statements,too-many-branches
    def route(self, h, method):
        """Answer one request"""
        u = urlparse(h.path)
        q = parse_qs(u.query)
        authed = h.headers.get("Authorization") == "Bearer " + TOKEN
        if u.path == "/user":
            return h.send(200, {"login": "tester"}) if authed else h.send(401, {"message": "Bad credentials"})
        if u.path.startswith("/user/repos"):
            if not authed:
                return h.send(401, {"message": "Requires authentication"})
            return h.send(200, [{"full_name": "acme/docs", "private": True, "default_branch": "main",
                                 "permissions": {"push": True}}])
        m = re.match(r"^/repos/acme/docs(/.*)?$", u.path)
        if not m or not authed:  # private repository: invisible without the token
            return h.send(404, {"message": "Not Found"})
        rest = unquote(m.group(1) or "")
        if rest == "":
            return h.send(200, {"name": "docs", "full_name": "acme/docs", "owner": {"login": "acme"},
                                "default_branch": "main", "private": True, "permissions": {"push": True},
                                "html_url": self.url + "/acme/docs"})
        if rest.startswith("/branches"):
            return h.send(200, [{"name": b} for b in self.branches])
        mm = re.match(r"^/git/ref/heads/(.+)$", rest)
        if mm:
            if mm.group(1) not in self.branches:
                return h.send(404, {"message": "Not Found"})
            return h.send(200, {"object": {"sha": sha1(mm.group(1).encode())}})
        if rest == "/git/refs" and method == "POST":
            d = h.body()
            name = d["ref"][len("refs/heads/"):]
            if name in self.branches:
                return h.send(422, {"message": "Reference already exists"})
            base = next(b for b in self.branches if sha1(b.encode()) == d["sha"])
            self.branches[name] = dict(self.branches[base])
            return h.send(201, {"ref": d["ref"]})
        mm = re.match(r"^/git/blobs/(\w+)$", rest)
        if mm:
            for files in self.branches.values():
                for data in files.values():
                    if sha1(data) == mm.group(1):
                        return h.send(200, {"content": base64.b64encode(data).decode(), "encoding": "base64"})
            return h.send(404, {"message": "Not Found"})
        mm = re.match(r"^/contents/?(.*)$", rest)
        if not mm:
            return h.send(404, {"message": "Not Found"})
        path = mm.group(1).strip("/")
        if method == "PUT":
            d = h.body()
            files = self.branches[d.get("branch", "main")]
            if path in files and d.get("sha") != sha1(files[path]):
                return h.send(409, {"message": f"{path} does not match {d.get('sha')}"})
            files[path] = base64.b64decode(d["content"])
            commit = sha1((d["message"] + str(time.time())).encode())
            self.commits.append({"branch": d.get("branch"), "path": path, "message": d["message"], "sha": commit})
            return h.send(200, {"content": {"sha": sha1(files[path]), "path": path,
                                            "html_url": f"{self.url}/acme/docs/blob/{d.get('branch')}/{path}"},
                                "commit": {"sha": commit, "html_url": f"{self.url}/acme/docs/commit/{commit}"}})
        ref = q.get("ref", ["main"])[0]
        files = self.branches.get(ref)
        if files is None:
            return h.send(404, {"message": "No commit found for the ref"})
        if path in files:
            data = files[path]
            if "raw" in (h.headers.get("Accept") or ""):
                return h.send(200, raw=data, ctype="application/octet-stream")
            # imitate GitHub's behaviour for files over 1 MB: no inline content
            content = "" if path == "big.md" else base64.encodebytes(data).decode()
            return h.send(200, {"type": "file", "name": path.split("/")[-1], "path": path, "sha": sha1(data),
                                "size": len(data), "encoding": "base64" if content else "none", "content": content,
                                "html_url": f"{self.url}/acme/docs/blob/{ref}/{path}"})
        prefix = path + "/" if path else ""
        seen = {}
        for name, data in files.items():
            if name.startswith(prefix):
                head = name[len(prefix):].split("/")[0]
                is_dir = "/" in name[len(prefix):]
                seen[head] = {"type": "dir" if is_dir else "file", "name": head, "path": prefix + head,
                              "size": 0 if is_dir else len(data)}
        if not seen:
            return h.send(404, {"message": "Not Found"})
        return h.send(200, list(seen.values()))
