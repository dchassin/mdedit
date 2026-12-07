"""Minimal GitHub REST API client used by mdedit (standard library only).

Authentication, in order of preference:
  1. a token entered in the editor (File > GitHub > Sign in)
  2. the GITHUB_TOKEN or GH_TOKEN environment variable
  3. the token of the GitHub CLI (`gh auth token`), when `gh` is installed
Without a token, public repositories can still be opened (GitHub limits
unauthenticated clients to 60 requests per hour).

GitHub Enterprise Server is supported through the GITHUB_API_URL
environment variable (for example https://github.example.com/api/v3).
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote, urlparse

API_VERSION = "2022-11-28"


class GitHubError(Exception):
    def __init__(self, message: str, status: int = 400, data: dict | None = None):
        super().__init__(message)
        self.status = status
        self.data = data or {}


def _q(segment: str) -> str:
    return quote(segment, safe="")


def _qpath(path: str) -> str:
    return quote(path.strip("/"), safe="/")


class GitHub:
    def __init__(self, token_file: Path, user_agent: str = "mdedit"):
        self.api = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
        self.token_file = token_file
        self.user_agent = user_agent
        self.token: str | None = None
        self.source: str | None = None
        self.user: str | None = None
        self._loaded = False

    # ------------------------------------------------------------ auth
    def web_url(self) -> str:
        if self.api == "https://api.github.com":
            return "https://github.com"
        return re.sub(r"/api/v3$", "", self.api)

    def _load_token(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        try:
            tok = self.token_file.read_text("utf-8").strip()
            if tok:
                self.token, self.source = tok, "saved"
                return
        except OSError:
            pass
        for var in ("GITHUB_TOKEN", "GH_TOKEN"):
            if os.environ.get(var):
                self.token, self.source = os.environ[var].strip(), var
                return
        gh = shutil.which("gh")
        if gh:
            try:
                host = urlparse(self.web_url()).hostname or "github.com"
                out = subprocess.run([gh, "auth", "token", "--hostname", host], capture_output=True,
                                     text=True, timeout=8, check=False)
                tok = out.stdout.strip()
                if out.returncode == 0 and tok:
                    self.token, self.source = tok, "gh"
            except (OSError, subprocess.SubprocessError):
                pass

    def status(self) -> dict:
        self._load_token()
        if self.token and not self.user:
            try:
                self.user = self.request("GET", "/user")["login"]
            except GitHubError as exc:
                return {"authenticated": False, "error": str(exc), "source": self.source,
                        "web": self.web_url(), "api": self.api}
        return {"authenticated": bool(self.token and self.user), "user": self.user, "source": self.source,
                "web": self.web_url(), "api": self.api}

    def set_token(self, token: str, remember: bool) -> dict:
        token = token.strip()
        if not token:
            # sign out: forget the saved token; env/gh tokens remain available after a restart
            try:
                self.token_file.unlink()
            except OSError:
                pass
            self.token, self.source, self.user, self._loaded = None, None, None, True
            return {"authenticated": False}
        old = (self.token, self.source, self.user)
        self.token, self.source, self.user = token, "session", None
        try:
            self.user = self.request("GET", "/user")["login"]
        except GitHubError as exc:
            self.token, self.source, self.user = old
            raise GitHubError("GitHub did not accept this token.", 401) from exc
        if remember:
            self.token_file.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(str(self.token_file), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(token)
            self.source = "saved"
        return self.status()

    # ------------------------------------------------------------ http
    def request(self, method: str, path: str, body: dict | None = None, accept: str | None = None,
                raw: bool = False):
        self._load_token()
        url = path if path.startswith("http") else self.api + path
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Accept", accept or "application/vnd.github+json")
        req.add_header("X-GitHub-Api-Version", API_VERSION)
        req.add_header("User-Agent", self.user_agent)
        if data is not None:
            req.add_header("Content-Type", "application/json")
        if self.token:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                payload = resp.read()
                if raw:
                    return payload, resp.headers.get("Content-Type", "application/octet-stream")
                return json.loads(payload.decode("utf-8")) if payload else {}
        except urllib.error.HTTPError as exc:
            try:
                info = json.loads(exc.read().decode("utf-8") or "{}")
            except ValueError:
                info = {}
            raise self._error(exc.code, info, exc.headers) from None
        except urllib.error.URLError as exc:
            raise GitHubError(f"Cannot reach GitHub ({exc.reason}).", 502) from None

    def _error(self, code: int, info: dict, headers) -> GitHubError:
        msg = info.get("message", "") if isinstance(info, dict) else ""
        if code == 401:
            return GitHubError("GitHub rejected the token (it may be expired or revoked). Sign in again.", 401, info)
        if code == 403 and headers is not None and headers.get("X-RateLimit-Remaining") == "0":
            hint = "" if self.token else " Sign in to raise the limit."
            return GitHubError("GitHub's rate limit was reached." + hint, 429, info)
        if code == 403:
            return GitHubError(f"GitHub refused access: {msg or 'forbidden'}. The token may lack write "
                               "permission for this repository.", 403, info)
        if code == 404:
            hint = "" if self.token else " Sign in to GitHub to open private repositories."
            return GitHubError("Not found on GitHub." + hint, 404, info)
        if code in (409, 422) and ("sha" in msg.lower() or "does not match" in msg.lower()):
            return GitHubError("The file changed on GitHub after it was opened.", 409, {"conflict": True, **info})
        return GitHubError(f"GitHub error {code}: {msg or 'request failed'}", code if code >= 400 else 502, info)

    # ------------------------------------------------------------ repos
    def repos(self) -> list:
        if not self.status().get("authenticated"):
            return []
        out = []
        for page in range(1, 4):
            batch = self.request("GET", f"/user/repos?per_page=100&sort=updated&page={page}")
            out += [{"full_name": r["full_name"], "private": r["private"], "default_branch": r.get("default_branch"),
                     "push": bool(r.get("permissions", {}).get("push"))} for r in batch]
            if len(batch) < 100:
                break
        return out

    def repo_info(self, owner: str, repo: str) -> dict:
        r = self.request("GET", f"/repos/{_q(owner)}/{_q(repo)}")
        branches = []
        for page in range(1, 4):
            batch = self.request("GET", f"/repos/{_q(owner)}/{_q(repo)}/branches?per_page=100&page={page}")
            branches += [b["name"] for b in batch]
            if len(batch) < 100:
                break
        return {"owner": r["owner"]["login"], "repo": r["name"], "full_name": r["full_name"],
                "default_branch": r["default_branch"], "branches": branches, "private": r["private"],
                "push": bool(r.get("permissions", {}).get("push")), "html_url": r["html_url"]}

    def list_dir(self, owner: str, repo: str, ref: str, path: str) -> list:
        data = self.request("GET", f"/repos/{_q(owner)}/{_q(repo)}/contents/{_qpath(path)}?ref={_q(ref)}")
        if isinstance(data, dict):
            raise GitHubError("This path is a file, not a folder.", 400)
        items = [{"name": e["name"], "path": e["path"], "dir": e["type"] == "dir", "size": e.get("size"),
                  "ext": "" if e["type"] == "dir" else os.path.splitext(e["name"])[1].lower()}
                 for e in data if e["type"] in ("dir", "file")]
        items.sort(key=lambda x: (not x["dir"], x["name"].lower()))
        return items

    def stat(self, owner: str, repo: str, ref: str, path: str) -> dict | None:
        try:
            data = self.request("GET", f"/repos/{_q(owner)}/{_q(repo)}/contents/{_qpath(path)}?ref={_q(ref)}")
        except GitHubError as exc:
            if exc.status == 404:
                return None
            raise
        if isinstance(data, list):
            raise GitHubError("This path is a folder.", 400)
        return data

    def open_file(self, owner: str, repo: str, ref: str, path: str) -> dict:
        data = self.stat(owner, repo, ref, path)
        if data is None:
            raise GitHubError(f"{path} was not found on branch {ref}.", 404)
        if data.get("encoding") == "base64" and data.get("content") is not None and (data.get("content") or not data.get("size")):
            raw = base64.b64decode(data["content"])
        else:  # files over 1 MB come without content
            blob = self.request("GET", f"/repos/{_q(owner)}/{_q(repo)}/git/blobs/{data['sha']}")
            raw = base64.b64decode(blob["content"])
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            raise GitHubError("The file is not valid UTF-8 text.", 400) from None
        return {"content": text, "sha": data["sha"], "html_url": data.get("html_url"), "path": data["path"]}

    def raw_file(self, owner: str, repo: str, ref: str, path: str):
        return self.request("GET", f"/repos/{_q(owner)}/{_q(repo)}/contents/{_qpath(path)}?ref={_q(ref)}",
                            accept="application/vnd.github.raw", raw=True)

    def create_branch(self, owner: str, repo: str, base: str, name: str) -> None:
        ref = self.request("GET", f"/repos/{_q(owner)}/{_q(repo)}/git/ref/heads/{_qpath(base)}")
        try:
            self.request("POST", f"/repos/{_q(owner)}/{_q(repo)}/git/refs",
                         {"ref": f"refs/heads/{name}", "sha": ref["object"]["sha"]})
        except GitHubError as exc:
            if exc.status == 422:
                raise GitHubError(f"A branch named {name} already exists, or the name is not valid.", 422) from None
            raise

    def save_file(self, owner: str, repo: str, branch: str, path: str, content: str, message: str,
                  sha: str | None, new_branch: str | None = None) -> dict:
        target = branch
        if new_branch:
            self.create_branch(owner, repo, branch, new_branch)
            target = new_branch
        body = {"message": message, "branch": target,
                "content": base64.b64encode(content.encode("utf-8")).decode("ascii")}
        if sha:
            body["sha"] = sha
        res = self.request("PUT", f"/repos/{_q(owner)}/{_q(repo)}/contents/{_qpath(path)}", body)
        commit = res.get("commit", {})
        return {"sha": res["content"]["sha"], "html_url": res["content"].get("html_url"), "branch": target,
                "commit": {"sha": commit.get("sha"), "html_url": commit.get("html_url")}}

    # ------------------------------------------------------------ urls
    def resolve_url(self, url: str) -> dict:
        """Turn a GitHub web or raw URL (or owner/repo[/path]) into owner, repo, branch and path."""
        u = url.strip()
        web_host = urlparse(self.web_url()).hostname
        p = urlparse(u if "://" in u else "https://" + web_host + "/" + u.lstrip("/"))
        parts = [s for s in p.path.split("/") if s]
        if p.hostname == "raw.githubusercontent.com":
            kind_rest = parts[2:]
            parts = parts[:2]
        else:
            if len(parts) >= 3 and parts[2] in ("blob", "tree", "edit", "raw"):
                kind_rest = parts[3:]
            else:
                kind_rest = None
            parts = parts[:2]
        if len(parts) < 2:
            raise GitHubError("Enter a repository as owner/name or paste a GitHub URL.", 400)
        owner, repo = parts[0], re.sub(r"\.git$", "", parts[1])
        info = self.repo_info(owner, repo)
        branch, path = info["default_branch"], ""
        if kind_rest:
            from urllib.parse import unquote
            rest = [unquote(s) for s in kind_rest]
            for i in range(len(rest), 0, -1):
                cand = "/".join(rest[:i])
                if cand in info["branches"]:
                    branch, path = cand, "/".join(rest[i:])
                    break
            else:
                branch, path = rest[0], "/".join(rest[1:])  # tag or commit
        return {**info, "branch": branch, "path": path}
