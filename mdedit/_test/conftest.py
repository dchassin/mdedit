"""Shared test setup

Every test runs with a temporary home and settings folder, so the recent-files
list and any saved GitHub token of the person running the tests are never read
or changed. The `editor` fixture starts an mdedit server on a free port in a
background thread and returns a small client for it.
"""

import http.client
import json
import threading
from urllib.parse import urlparse

import pytest


@pytest.fixture(autouse=True)
def config_home(tmp_path, monkeypatch):
    """Temporary home and settings folder; no GitHub token from the environment"""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(home / ".config"))
    monkeypatch.setenv("APPDATA", str(home / "AppData"))
    for var in ("GITHUB_TOKEN", "GH_TOKEN", "GITHUB_API_URL", "MDEDIT_ON_CLOSE"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("PATH", "/usr/bin:/bin")  # keep the GitHub CLI (gh) out of reach
    monkeypatch.setenv("MDEDIT_NO_DIALOG", "1")
    return home


class Client:
    """Minimal HTTP client for one mdedit server"""

    def __init__(self, url, state):
        self.url = url
        self.state = state
        parsed = urlparse(url)
        self.host, self.port = parsed.hostname, parsed.port
        self.token = state.token
        self.cookie = f"mdedit_{self.port}={self.token}"

    def request(self, method, path, body=None, headers=None, cookie=True):
        """Send a request; returns (status, headers, body bytes)"""
        conn = http.client.HTTPConnection(self.host, self.port, timeout=10)
        hdrs = dict(headers or {})
        if cookie is True:
            hdrs.setdefault("Cookie", self.cookie)
        elif cookie:
            hdrs["Cookie"] = cookie
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            hdrs.setdefault("Content-Type", "application/json")
        conn.request(method, path, body=data, headers=hdrs)
        res = conn.getresponse()
        out = (res.status, dict(res.getheaders()), res.read())
        conn.close()
        return out

    def api(self, path, body=None, **kw):
        """Call a JSON API route; returns (status, decoded JSON)"""
        status, _, raw = self.request("POST" if body is not None else "GET", path, body, **kw)
        return status, json.loads(raw or b"{}")


@pytest.fixture
def editor(tmp_path):
    """Running mdedit server (stopped after the test)"""
    from mdedit.server import make_server  # pylint: disable=import-outside-toplevel

    servers = []

    def start(path=None, initial_url=None, on_close="keep"):
        httpd, state, url = make_server(path, port=0, initial_url=initial_url, on_close=on_close)
        thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        servers.append((httpd, state, thread))
        client = Client(url, state)
        client.httpd, client.thread = httpd, thread
        return client

    yield start
    for httpd, state, thread in servers:
        state.monitor.stopping = True
        if thread.is_alive():
            httpd.shutdown()
        httpd.server_close()
