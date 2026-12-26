"""Exercise the release ZIP as a user would, outside the checkout, with synthetic data."""

from collections import Counter
from contextlib import closing
from http.client import HTTPConnection
import json
import os
import sqlite3
import subprocess
import sys
import time
import unittest
from urllib.parse import urlsplit
from zipfile import ZipFile

from scripts.release import package, source_files
import test_office as fixture
from test_usage import reading, context
from codex_agent_office.workspaces import path_key


class ReleaseTests(unittest.TestCase):
    setUp = fixture.ProjectFixture.setUp
    insert = fixture.ProjectFixture.insert

    def test_standalone_local_project_and_portable_storage(self):
        outer = self.root.parent
        folder = outer / "通用 office"
        destination = outer / "release.zip"
        package(destination)
        with ZipFile(destination) as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertNotIn("project-profile.json", bundle.namelist())
            self.assertNotIn("examples.json", bundle.namelist())
            self.assertEqual(set(bundle.namelist()), set(source_files()))
            self.assertIn("Start.cmd", bundle.namelist())
            self.assertIn("codex_agent_office/static/hub.html", bundle.namelist())
            self.assertFalse(
                any(n.endswith((".json", ".sqlite", ".jsonl", ".log")) for n in bundle.namelist())
            )
            bundle.extractall(folder)
        with closing(sqlite3.connect(self.state)) as db:
            db.executescript("""
                CREATE TABLE projects(id TEXT,name TEXT,position INTEGER);
                CREATE TABLE project_roots(project_id TEXT,path TEXT,position INTEGER);
                INSERT INTO projects VALUES ('a','测试项目',1);
            """)
            db.execute("INSERT INTO project_roots VALUES ('a',?,0)", (str(self.root),))
            db.commit()
        now = time.time()
        self.rollout.write_bytes(context(now - 5, "gpt-6.3-astra") + reading(now - 1, 10200))
        env = {**os.environ, "CODEX_HOME": str(self.home), "LOCALAPPDATA": str(outer / "local")}
        env.pop("PYTHONPATH", None)
        command = [sys.executable, "-B", "-X", "utf8", "-m", "codex_agent_office"]
        result = subprocess.run(
            command + ["--project", str(self.root), "--check"],
            capture_output=True,
            cwd=folder,
            env=env,
            timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(b"'agent': 2", result.stdout)
        with subprocess.Popen(
            command + ["--no-browser", "--port", "0"],
            cwd=folder,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf8",
        ) as service:
            try:
                base = service.stdout.readline().strip()
                self.assertTrue(base.startswith("http://127.0.0.1:"))
                with closing(HTTPConnection(urlsplit(base).netloc, timeout=5)) as conn:

                    def request(path, body=None):
                        headers = {"X-Office": "local", "Origin": base.rstrip("/")}
                        conn.request("GET" if body is None else "POST", path, body, headers)
                        response = conn.getresponse()
                        self.assertEqual(response.status, 200)
                        return json.loads(response.read())

                    self.assertEqual(request("/api/health")["app"], "codex-agent-office")
                    self.assertEqual(request("/api/projects")["home"], "")
                    self.assertEqual(
                        request("/api/projects?compact=1")["projects"][0]["key"], path_key(self.root)
                    )
                    prefix = "/p/" + path_key(self.root)
                    snap = request(prefix + "/api/overview")
                    self.assertEqual(snap["project"]["name"], "测试项目")
                    self.assertEqual(
                        Counter(r["kind"] for r in snap["threads"]), dict(root=1, agent=2, attached=1)
                    )
                    self.assertEqual(request(prefix + "/api/usage?window=1h")["cost"], 0.68)
                    self.assertEqual(request(prefix + "/api/workflows"), {"saved": []})
                    plan = dict(
                        action="save", id="a" * 32, revision=0, name="示例", nodes=[], routes=[]
                    )
                    saved = request(prefix + "/api/workflows", json.dumps(plan).encode())
                    self.assertEqual(request(prefix + "/api/workflows")["saved"], [saved])
                    request(
                        prefix + "/api/reserve", b'{"name":"demo","label":"D","zone":"Tools","rank":0}'
                    )
                    local = outer / "local" / "CodexAgentOffice" / "projects" / path_key(self.root)
                    self.assertTrue((local / "seats.json").is_file())
                    self.assertTrue((local / "usage-v1.sqlite3").is_file())
                    self.assertTrue((local / "workflows.sqlite3").is_file())
                    self.assertFalse((self.root / "Saved").exists())
                    self.assertFalse((folder / "Saved").exists())
                    request("/api/stop", b"")
                    self.assertEqual(service.wait(5), 0)
            finally:
                if service.poll() is None:
                    service.terminate()
                    service.wait(5)
