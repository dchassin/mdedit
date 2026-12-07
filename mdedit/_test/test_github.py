"""Tests of GitHub open and save, against the in-memory stand-in in `mock_github.py`"""

import os

import pytest

from mdedit.github import GitHub, GitHubError
from mock_github import MockGitHub, TOKEN  # pylint: disable=import-error


@pytest.fixture
def mock(monkeypatch):
    """Stand-in GitHub API; mdedit is pointed at it with GITHUB_API_URL"""
    gh = MockGitHub()
    monkeypatch.setenv("GITHUB_API_URL", gh.url)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
    monkeypatch.setenv("no_proxy", "127.0.0.1,localhost")
    yield gh
    gh.close()


@pytest.fixture
def client(mock, config_home):
    """GitHub client signed in with the stand-in's token"""
    gh = GitHub(config_home / ".config" / "mdedit" / "github_token")
    gh.set_token(TOKEN, remember=False)
    return gh


def test_private_repo_needs_token(mock, config_home):
    gh = GitHub(config_home / "token")
    assert not gh.status()["authenticated"]
    with pytest.raises(GitHubError) as err:
        gh.repo_info("acme", "docs")
    assert err.value.status == 404 and "Sign in" in str(err.value)


def test_bad_token_rejected_and_good_token_remembered(mock, config_home):
    token_file = config_home / ".config" / "mdedit" / "github_token"
    gh = GitHub(token_file)
    with pytest.raises(GitHubError):
        gh.set_token("wrong", remember=True)
    assert not token_file.exists()
    st = gh.set_token(TOKEN, remember=True)
    assert st["authenticated"] and st["user"] == "tester" and st["source"] == "saved"
    assert token_file.read_text(encoding="utf-8") == TOKEN
    if os.name == "posix":
        assert token_file.stat().st_mode & 0o777 == 0o600
    # a new client finds the saved token
    assert GitHub(token_file).status()["user"] == "tester"
    # signing out removes it
    gh.set_token("", remember=False)
    assert not token_file.exists()


def test_token_from_environment(mock, config_home, monkeypatch):
    monkeypatch.setenv("GITHUB_TOKEN", TOKEN)
    st = GitHub(config_home / "none").status()
    assert st["authenticated"] and st["source"] == "GITHUB_TOKEN"


def test_web_url_for_enterprise(monkeypatch, config_home):
    monkeypatch.setenv("GITHUB_API_URL", "https://github.example.com/api/v3")
    assert GitHub(config_home / "t").web_url() == "https://github.example.com"
    monkeypatch.delenv("GITHUB_API_URL")
    assert GitHub(config_home / "t").web_url() == "https://github.com"


@pytest.mark.parametrize("url,branch,path", [
    ("acme/docs", "main", ""),
    ("https://github.com/acme/docs", "main", ""),
    ("https://github.com/acme/docs/blob/main/guide/intro.md", "main", "guide/intro.md"),
    ("https://github.com/acme/docs/blob/feature/x/README.md", "feature/x", "README.md"),
    ("https://github.com/acme/docs/tree/main/guide", "main", "guide"),
    ("https://raw.githubusercontent.com/acme/docs/feature/x/README.md", "feature/x", "README.md"),
])
def test_resolve_url(client, url, branch, path):
    info = client.resolve_url(url)
    assert (info["owner"], info["repo"], info["branch"], info["path"]) == ("acme", "docs", branch, path)
    assert info["default_branch"] == "main" and "feature/x" in info["branches"]


def test_resolve_url_needs_owner_and_repo(client):
    with pytest.raises(GitHubError):
        client.resolve_url("justone")


def test_list_dir_folders_first(client):
    entries = client.list_dir("acme", "docs", "main", "")
    assert [e["name"] for e in entries] == ["guide", "img", "big.md", "README.md"]
    assert entries[0]["dir"] and entries[-1]["ext"] == ".md"


def test_open_file_small_and_large(client):
    res = client.open_file("acme", "docs", "main", "guide/intro.md")
    assert res["content"].startswith("# Intro") and res["sha"]
    big = client.open_file("acme", "docs", "main", "big.md")  # content comes from the blob API
    assert big["content"].startswith("# Big")
    with pytest.raises(GitHubError) as err:
        client.open_file("acme", "docs", "main", "nope.md")
    assert err.value.status == 404


def test_raw_file(client):
    data, _ = client.raw_file("acme", "docs", "main", "img/pic.png")
    assert data.startswith(b"\x89PNG")


def test_save_commits_with_message(client, mock):
    opened = client.open_file("acme", "docs", "main", "guide/intro.md")
    msg = "Fix intro\n\nExplain why.\n\nFile: guide/intro.md"
    res = client.save_file("acme", "docs", "main", "guide/intro.md", "# Intro\n\nNew text.\n", msg, opened["sha"])
    assert res["branch"] == "main" and res["commit"]["sha"] and res["sha"] != opened["sha"]
    assert mock.commits[-1] == {"branch": "main", "path": "guide/intro.md", "message": msg, "sha": res["commit"]["sha"]}
    assert mock.branches["main"]["guide/intro.md"] == b"# Intro\n\nNew text.\n"


def test_save_conflict(client, mock):
    opened = client.open_file("acme", "docs", "main", "README.md")
    mock.branches["main"]["README.md"] = b"changed by someone else\n"
    with pytest.raises(GitHubError) as err:
        client.save_file("acme", "docs", "main", "README.md", "mine\n", "Update README.md", opened["sha"])
    assert err.value.status == 409 and err.value.data.get("conflict")


def test_save_to_new_branch(client, mock):
    opened = client.open_file("acme", "docs", "main", "README.md")
    res = client.save_file("acme", "docs", "main", "README.md", "# New\n", "Update README.md", opened["sha"],
                           new_branch="mdedit/readme")
    assert res["branch"] == "mdedit/readme"
    assert mock.branches["mdedit/readme"]["README.md"] == b"# New\n"
    assert mock.branches["main"]["README.md"].startswith(b"# Acme")
    with pytest.raises(GitHubError) as err:  # the branch exists now
        client.create_branch("acme", "docs", "main", "mdedit/readme")
    assert err.value.status == 422


def test_create_new_file(client, mock):
    assert client.stat("acme", "docs", "main", "notes/new.md") is None
    client.save_file("acme", "docs", "main", "notes/new.md", "# New\n", "Create new.md\n\nFile: notes/new.md", None)
    assert mock.branches["main"]["notes/new.md"] == b"# New\n"


def test_server_routes(editor, mock):
    """The editor API forwards to GitHub and records GitHub files in the recent list"""
    c = editor()
    assert c.api("/api/gh/status", {})[1]["authenticated"] is False
    assert c.api("/api/gh/token", {"token": TOKEN, "remember": False})[1]["user"] == "tester"
    status, info = c.api("/api/gh/resolve", {"url": "acme/docs"})
    assert status == 200 and info["branch"] == "main"
    status, opened = c.api("/api/gh/open", {"owner": "acme", "repo": "docs", "branch": "main", "path": "README.md"})
    assert status == 200 and opened["recent"][0].startswith("gh:")
    status, res = c.api("/api/gh/save", {"owner": "acme", "repo": "docs", "branch": "main", "path": "README.md",
                                         "content": "x\n", "sha": opened["sha"], "message": "Update README.md\n\nFile: README.md"})
    assert status == 200 and mock.commits[-1]["message"].endswith("File: README.md")
    # a second save with the old sha is a conflict
    status, res = c.api("/api/gh/save", {"owner": "acme", "repo": "docs", "branch": "main", "path": "README.md",
                                         "content": "y\n", "sha": opened["sha"], "message": "again"})
    assert status == 409 and res["conflict"]
    # a summary is required
    status, res = c.api("/api/gh/save", {"owner": "acme", "repo": "docs", "branch": "main", "path": "README.md",
                                         "content": "y\n", "message": " "})
    assert status == 400
    status, headers, body = c.request("GET", "/api/gh/raw?owner=acme&repo=docs&ref=main&path=img/pic.png")
    assert status == 200 and headers["Content-Type"] == "image/png" and body.startswith(b"\x89PNG")
    assert c.request("GET", "/api/gh/raw?owner=acme&repo=docs&ref=main&path=README.md")[0] == 404
