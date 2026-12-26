"""First launch, workspace isolation and compatibility, all on invented records."""

import http.client
import json
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from codex_agent_office import __version__
from codex_agent_office.launch import add_to_server, existing
from codex_agent_office.office import Server
from codex_agent_office.workspaces import path_key, project_folder

from test_office import MAIN, CHILD, NOTE, event, item, NEW


class StandaloneTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.home = self.root / "no profile"
        self.data = self.root / "缓存" / "projects"
        self.folder = self.root / "试用 一"
        self.folder.mkdir()
        self.key = path_key(self.folder)
        self.server = Server(0, data_root=self.data, home=self.home)
        self.addCleanup(self.server.server_close)

    def serve(self):
        worker = threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 2)
        self.addCleanup(self.server.shutdown)

    def request(self, route, body=None, code=200, local=True):
        port = self.server.server_port
        headers = {"X-Office": "local", "Origin": f"http://127.0.0.1:{port}"} if local else {}
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=4)) as client:
            if body is None:
                client.request("GET", route)
            else:
                client.request("POST", route, json.dumps(body), headers)
            reply = client.getresponse()
            data = reply.read()
            self.assertEqual(reply.status, code, data[:150])
            return json.loads(data) if "application/json" in reply.getheader("Content-Type") else data

    def log(self, tid, **fields):
        directory = self.home / "sessions/2025/10/31"
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / f"rollout-2025-10-31-{tid}.jsonl"
        now = int(time.time()) - 5
        payload = {
            "source": "cli",
            "cwd": str(self.folder),
            "id": tid,
            "base_instructions": "NEVER COPY",
            **fields,
        }
        head = json.dumps({"type": "session_meta", "payload": payload, "timestamp": now})
        path.write_bytes(
            (head + "\n").encode()
            + event(now, "task_started", turn_id="abc")
            + item(now + 1, "AgentMessage", turn="abc", text="正在读取示例")
        )
        return path

    def test_no_index_does_not_create_fake_codex_project(self):
        self.serve()
        info = self.request("/api/projects?compact=1")
        self.assertEqual(info["source"], "missing")
        self.assertEqual(info["version"], __version__)
        self.assertNotIn("threads", info)
        self.assertEqual([p["key"] for p in info["projects"]], ["inbox"])
        self.assertIn("体验示例".encode(), self.request("/"))
        self.assertFalse(self.home.exists())
        self.assertFalse(self.data.exists())
        self.request("/api/overview", code=404)

    def test_demo_stays_isolated_and_temporary(self):
        self.serve()
        self.server.catalog.change("add", str(self.folder))
        self.assertIsNone(self.server.demo)
        snap = self.request("/p/demo/api/overview")
        self.assertEqual(len(snap["threads"]), 8)
        self.assertEqual(sum(r["kind"] == "agent" for r in snap["threads"]), 3)
        self.assertEqual(sum(len(r["inbox"]) for r in snap["threads"]), 3)
        self.assertEqual(sum(bool(r["lastUserRequest"]) for r in snap["threads"]), 1)
        self.assertEqual(
            self.request("/p/demo/api/workflows")["saved"][0]["routes"][2]["tasks"][0]["state"],
            "waiting",
        )
        self.assertGreater(self.request("/p/demo/api/usage")["cost"], 0)
        self.assertNotIn(str(self.folder), str(self.request("/p/demo/api/projects")))
        self.assertNotIn("青屿旅行", str(self.request("/api/projects")))
        design = next(t for t in snap["threads"] if t["name"] == "页面设计")
        detail = self.request("/p/demo/api/thread/" + design["id"])
        key = detail["assets"][0]["key"]
        self.assertIn("步行 42 分钟".encode(), self.request("/p/demo/preview/" + key))
        self.request(f"/p/{self.key}/preview/" + key, code=404)
        self.request("/p/demo/api/open/" + design["id"], {}, code=403)
        self.assertFalse(self.home.exists())
        self.assertFalse((self.data / "demo").exists())

    def test_add_forget_and_reopen_keeps_plans_and_never_touches_folder(self):
        self.serve()
        command = dict(action="add", value=f'"{self.folder}"')
        self.request("/api/folders", command, 403, local=False)
        self.assertFalse(self.data.exists())
        key = self.request("/api/folders", command)["key"]
        self.assertEqual(self.request("/api/folders", command)["key"], key)
        self.assertEqual(len(self.request("/api/projects")["projects"]), 2)
        prefix = "/p/" + key
        self.request(prefix + "/api/reserve", dict(name="样本", zone="测试", rank=1))
        self.request("/api/folders", dict(action="forget", value=key))
        self.request(prefix + "/api/overview", code=404)
        self.request("/api/folders", command)
        with Server(0, data_root=self.data, home=self.home) as another:
            space = another.workspace(key)
            self.assertTrue(space.seating.plans)
            self.assertEqual(space.snapshot()["project"]["name"], self.folder.name)
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_second_launch_reuses_existing_service_for_another_folder(self):
        self.serve()
        port = self.server.server_port
        self.assertTrue(existing(port, self.server.instance))
        self.assertFalse(existing(port, "other-profile"))
        add_to_server(port, self.folder)
        self.assertEqual(self.server.workspace(self.key).dir.root, self.folder)

    def test_directory_validation(self):
        for value in [
            self.folder.anchor,
            "",
            None,
            "relative",
            r"\\server\project",
            str(self.root / "not-a-folder"),
        ]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                project_folder(value)

    def test_sqlite_arrives_after_opening_an_empty_project(self):
        self.server.catalog.change("add", str(self.folder))
        space = self.server.workspace(self.key)
        self.assertEqual(space.snapshot()["threads"], [])
        self.home.mkdir()
        with closing(sqlite3.connect(self.home / "state_3.sqlite")) as db:
            db.execute("CREATE TABLE threads(id, source, cwd, archived, title)")
            db.execute(
                "INSERT INTO threads VALUES (?, 'cli', ?, 0, '新建记录')", (MAIN, str(self.folder))
            )
            db.commit()
        self.assertEqual(space.snapshot(True)["threads"][0]["name"], "新建记录")
        self.assertEqual(self.server.catalog.source, "ready")
        self.assertFalse(list(self.folder.iterdir()))

    def test_cli_working_directory_and_manual_parent(self):
        self.home.mkdir()
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db:
            db.execute("CREATE TABLE threads(id, source, cwd, archived, title)")
            db.execute(
                "INSERT INTO threads VALUES (?, 'cli', ?, 0, '工具')", (MAIN, str(self.folder / "src"))
            )
            db.commit()
        self.assertEqual(self.server.catalog.snapshot()["projects"][1]["kind"], "directory")
        self.server.catalog.change("add", str(self.folder))
        self.assertIn(MAIN, self.server.workspace(self.key).dir.read())
        self.assertIsNone(self.server.workspace(path_key(self.folder / "src")))

    def test_rollouts_only_keep_hierarchy_and_incremental_events(self):
        log = self.log(MAIN)
        self.log(
            CHILD,
            source={"subagent": {"thread_spawn": {"parent_thread_id": MAIN}}},
            agent_nickname="核对",
        )
        self.log(NOTE, attached_thread_parent_id=MAIN)
        (self.home / "session_index.jsonl").write_text(
            "invalid\n" + json.dumps(dict(id=MAIN, thread_name="主页")) + "\n", encoding="utf8"
        )
        snap = self.server.catalog.snapshot()
        self.assertEqual(snap["source"], "logs")
        self.assertEqual(len(snap["threads"]), 1)
        self.assertNotIn("NEVER COPY", str(snap))
        space = self.server.workspace(self.key)
        rows = {t["id"]: t for t in space.snapshot()["threads"]}
        self.assertEqual(rows[MAIN]["name"], "主页")
        self.assertEqual(rows[CHILD]["parent"], MAIN)
        self.assertEqual(rows[NOTE]["kind"], "attached")
        self.assertEqual(rows[MAIN]["status"], "active")
        with log.open("ab") as f:
            f.write(event(time.time(), "task_complete", turn_id="abc", last_agent_message="已交"))
        with patch(
            "codex_agent_office.log_index.metadata", side_effect=AssertionError("read header again")
        ):
            self.assertEqual(space.detail(MAIN)["info"]["name"], "主页")
            self.assertEqual(
                next(t["status"] for t in space.snapshot(True)["threads"] if t["id"] == MAIN), "idle"
            )
        self.assertFalse(list(self.home.glob("*.sqlite")))

    def test_primary_database_wins_over_log_fallback(self):
        self.log(MAIN)
        self.assertEqual(self.server.catalog.snapshot()["source"], "logs")
        with closing(sqlite3.connect(self.home / "state_8.sqlite")) as db:
            db.execute("CREATE TABLE threads(id, source, cwd, archived, title)")
            db.execute(
                "INSERT INTO threads VALUES (?, 'cli', ?, 0, '新的目录')", (NEW, str(self.folder))
            )
            db.commit()
        found = self.server.catalog.snapshot(True)
        self.assertEqual(found["source"], "ready")
        self.assertEqual([t["id"] for t in found["threads"]], [NEW])

    def test_no_default_project_or_profile_loaded_from_checkout(self):
        (self.folder / "project-profile.json").write_text('{"name":"private"}', encoding="utf8")
        self.log(MAIN)
        self.assertEqual(self.server.workspace(self.key).dir.name, self.folder.name)
        self.assertFalse(self.server.instances[self.key].dir.profile)

    def test_project_settings_are_explicit_and_scoped_to_member_threads(self):
        self.log(MAIN)
        self.log(NEW, cwd=str(self.root / "another"))
        settings = self.data / self.key
        settings.mkdir(parents=True)
        (settings / "profile.json").write_text(
            json.dumps({"reports": "reports", "sections": {"工程": ["前端"]}}), encoding="utf8"
        )
        notes = self.folder / "reports"
        notes.mkdir()
        (notes / "README.md").write_text(
            f"[页面](codex://threads/{MAIN}) [查看回报](前端.md)\n"
            f"[外部](codex://threads/{NEW}) [查看回报](外部.md)\n",
            encoding="utf8",
        )
        (notes / "前端.md").write_text("【停工回报】前端｜已交｜原型｜无｜验收", encoding="utf8")
        office = self.server.workspace(self.key)
        self.assertEqual([t["id"] for t in office.snapshot()["threads"]], [MAIN])
        self.assertEqual(office.detail(MAIN)["info"]["zone"], "工程")
        self.assertEqual(office.detail(MAIN)["reports"][0]["title"], "已交")
