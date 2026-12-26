"""Deterministic integration tests. No access to real chat data or the user's UI."""

import http.client
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

from codex_agent_office.evidence import Library, SafePage, resolve
from codex_agent_office.office import Office, Server, byte_range
from codex_agent_office.launch import existing
from codex_agent_office.project import Directory, load_threads, read_db
from codex_agent_office.streams import Feed, item_event, clean

MAIN, CHILD, SUB, NOTE, OLD, OTHER, GUARD, NEW = [str(UUID(int=i)) for i in range(1, 9)]
T = 1798000000


def event(ts, typ, **fields):
    return (
        json.dumps(
            {"timestamp": ts, "type": "event_msg", "payload": {"type": typ, **fields}},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        + "\n"
    ).encode()


def item(ts, typ, turn="a", **fields):
    return event(ts, "item_completed", turn_id=turn, item={"type": typ, "id": str(ts), **fields})


class ProjectFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        self.home = base / ".codex"
        self.root = base / "项目"
        self.docs = self.root / "Docs"
        self.docs.mkdir(parents=True)
        self.home.mkdir()
        self.rollout = self.home / "run.jsonl"
        self.state = self.home / "state_5.sqlite"
        self.history = self.home / "thread_history_1.sqlite"
        (self.docs / "README.md").write_text(f"[总控会话](codex://threads/{MAIN})", encoding="utf8")
        self.report = self.docs / "UI美术.md"
        self.report.write_text(
            "【停工回报】美术｜本次已交｜[画面](../图.png)｜待复验｜总控\n"
            "【停工回报】美术｜首轮｜[旧稿](../旧稿.md)｜无｜复验\n",
            encoding="utf8",
        )
        (self.root / "图.png").write_bytes(b"image-fixture")
        (self.root / "旧稿.md").write_text("旧稿", encoding="utf8")
        (self.root / "film.mp4").write_bytes(b"0123456789")
        with closing(sqlite3.connect(self.state)) as db:
            db.executescript("""
            CREATE TABLE threads(id TEXT PRIMARY KEY,source TEXT,cwd TEXT,archived INTEGER,
                rollout_path TEXT,agent_path TEXT,attached_thread_parent_id TEXT,updated_at INTEGER);
            CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT);
            """)
            self.insert(db, MAIN, log=self.rollout)
            self.insert(db, CHILD, src='{"subagent":{"thread_spawn":{}}}', cwd=base, path="/root/ui")
            self.insert(
                db,
                SUB,
                src=json.dumps({"subagent": {"thread_spawn": {"parent_thread_id": CHILD}}}),
                cwd=base,
            )
            self.insert(db, NOTE, parent=MAIN, cwd=base)
            self.insert(db, OLD, archived=1)
            self.insert(db, OTHER, cwd=base)
            self.insert(db, GUARD, src='{"subagent":{"other":"guardian"}}')
            db.execute("INSERT INTO thread_spawn_edges VALUES (?,?)", (MAIN, CHILD))
            db.commit()
        with closing(sqlite3.connect(self.history)) as db:
            db.executescript("""
            CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,status TEXT,started_at INTEGER,
                completed_at INTEGER,rollout_ordinal INTEGER);
            CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_type TEXT,created_at_ms INTEGER,
                item_json TEXT,rollout_ordinal INTEGER);
            """)
            db.execute(
                "INSERT INTO thread_turns VALUES (?,?,?,?,?,1)", [CHILD, "b", "completed", T - 10, T]
            )
            db.execute(
                "INSERT INTO thread_items VALUES (?,?,?,?,?,1)",
                [
                    CHILD,
                    "b",
                    "agentMessage",
                    T * 1000,
                    json.dumps(
                        {
                            "type": "agentMessage",
                            "id": "old",
                            "phase": "final_answer",
                            "text": "历史答复",
                        }
                    ),
                ],
            )
            db.commit()
        self.dir = Directory(self.root, self.home, self.docs, config={"subreports": {"ui": "UI美术"}})
        self.lib = Library([self.root], self.home, self.docs)
        self.office = Office(self.dir, self.lib, local=self.home / "test-cache")

    def insert(self, db, tid, src="vscode", cwd=None, parent=None, path=None, log=None, archived=0):
        db.execute(
            "INSERT INTO threads VALUES (?,?,?,?,?,?,?,?)",
            [tid, src, str(cwd or self.root), archived, str(log) if log else None, path, parent, T],
        )

    def row(self):
        return {"_file": self.rollout, "updated": T, "archived": False}

    def test_directory_is_read_only_and_joins_descendants(self):
        rows = self.dir.read()
        self.assertEqual(set(rows), {MAIN, CHILD, SUB, NOTE})
        self.assertEqual(rows[CHILD]["report"], "UI美术")
        self.assertEqual(rows[SUB]["parent"], CHILD)
        self.assertEqual(rows[NOTE]["kind"], "attached")
        with closing(read_db(self.state)) as db, self.assertRaises(sqlite3.OperationalError):
            self.insert(db, NEW)

    def test_workspace_discovery_with_no_roster(self):
        with closing(read_db(self.state)) as db:
            rows = load_threads(db, self.root, {})
        self.assertEqual(len(rows), 4)
        self.assertEqual(rows[CHILD]["kind"], "agent")

    def test_new_thread_and_report_appear_without_restart(self):
        initial = self.office.snapshot()
        with closing(sqlite3.connect(self.state)) as db:
            self.insert(db, NEW)
            db.commit()
        self.report.write_text("【停工回报】美术｜重新核对｜新证据｜待验｜总控", encoding="utf8")
        updated = self.office.snapshot(True)
        self.assertGreater(updated["seq"], initial["seq"])
        self.assertIn(NEW, {t["id"] for t in updated["threads"]})
        self.assertEqual(self.office.detail(CHILD)["reports"][0]["title"], "重新核对")

    def test_history_supplies_old_agent_and_missing_log_is_unknown(self):
        old = self.office.detail(CHILD)
        self.assertEqual(old["info"]["status"], "idle")
        self.assertEqual(old["info"]["data"], "history")
        self.assertEqual(old["events"][0]["text"], "历史答复")
        self.assertEqual(old["reports"][0]["risk"], "待复验")
        self.assertEqual(len(old["reports"][0]["assets"]), 1)
        self.assertEqual(old["reports"][1]["done"], "旧稿")
        self.assertEqual(self.office.detail(NOTE)["info"]["status"], "unknown")

    def test_live_file_wins_over_older_index_and_later_history_wins_over_old_log(self):
        self.rollout.write_bytes(
            event(T + 1, "task_started", turn_id="f") + item(T + 3, "AgentMessage", "f", text="新进度")
        )
        feed = Feed(CHILD)
        with closing(read_db(self.history)) as db:
            feed.update(self.row(), db, T + 4)
            self.assertEqual(feed.summary(self.row(), T + 4)["summary"], "新进度")
            self.assertEqual(feed.status, "active")
            with closing(sqlite3.connect(self.history)) as write:
                write.execute(
                    "INSERT INTO thread_turns VALUES (?,?,?,?,?,2)",
                    [CHILD, "g", "interrupted", T + 7, T + 12],
                )
                write.commit()
            feed.update(self.row(), db, T + 13)
            summary = feed.summary(self.row(), T + 13)
            self.assertEqual(summary["status"], "interrupted")
            self.assertEqual(summary["summary"], "")
            self.assertEqual(summary["data"], "history")

    def test_incremental_reader_partial_record_and_resume(self):
        feed = Feed(MAIN)
        row = self.row()
        message = item(T + 2, "AgentMessage", text="在画地图")
        self.rollout.write_bytes(
            event(T, "task_started", turn_id="a")
            + b"bad line\n"
            + item(T + 1, "Reasoning", text="unpublished")
            + message[:-3]
        )
        feed.update(row, None, T + 1)
        self.assertEqual(feed.summary(row, T + 1)["status"], "active")
        self.assertFalse(feed.events)
        with self.rollout.open("ab") as f:
            f.write(
                message[-3:]
                + event(
                    T + 3,
                    "item_started",
                    turn_id="a",
                    item={"type": "CommandExecution", "command": "private"},
                )
            )
        feed.update(row, None, T + 5)
        feed.update(row, None, T + 5)
        self.assertEqual(len(feed.events), 1)
        self.assertEqual(feed.summary(row, T + 5)["operation"], "执行本地命令")
        self.assertEqual(feed.summary(row, T + 5)["summary"], "在画地图")
        self.assertEqual(feed.summary(row, T + 604)["status"], "quiet")
        with self.rollout.open("ab") as f:
            f.write(event(T + 700, "turn_aborted", turn_id="a"))
        feed.update(row, None, T + 701)
        self.assertEqual(feed.status, "interrupted")
        with self.rollout.open("ab") as f:
            f.write(
                event(T + 710, "task_started", turn_id="b")
                + event(T + 720, "task_complete", turn_id="b", last_agent_message="完成")
            )
        feed.update(row, None, T + 720)
        self.assertEqual(feed.status, "idle")
        self.assertEqual(feed.events[-1]["kind"], "final")
        self.assertEqual(feed.summary(row, T + 720)["operation"], "")
        self.rollout.write_bytes(event(T + 730, "task_failed", turn_id="c"))
        feed.update(row, None, T + 730)
        self.assertEqual(feed.status, "failed")
        self.assertFalse(feed.events)

    def test_public_event_boundary(self):
        self.assertIsNone(item_event({"type": "Reasoning", "text": "internal"}, T, "a"))
        self.assertIsNone(
            item_event({"type": "UserMessage", "text": "# AGENTS.md instructions for test"}, T, "a")
        )
        self.assertNotIn("private", clean("password=private"))
        command = item_event(
            {"type": "CommandExecution", "command": "private", "output": "private"}, T, "a"
        )
        self.assertNotIn("private", json.dumps(command))
        failed = item_event(
            {"type": "FileChange", "status": "failed", "changes": {"x.cpp": {}}}, T, "a"
        )
        self.assertNotIn("files", failed)

    def test_report_links_and_change_sources(self):
        self.rollout.write_bytes(
            item(T, "AgentMessage", text="交付 [原片](film.mp4)")
            + item(T + 1, "ImageView", path="图.png")
            + item(T + 2, "FileChange", changes={"旧稿.md": {}})
        )
        detail = self.office.detail(MAIN)
        found = {a["name"]: a["source"] for a in detail["assets"]}
        self.assertEqual(
            found, {"film.mp4": "进度附件", "图.png": "查看过的图片", "旧稿.md": "本轮改动"}
        )
        self.assertTrue(all(e["assets"] and "files" not in e for e in detail["events"]))

    def test_paths_are_thread_scoped(self):
        self.assertIsNone(self.lib.register(self.home / "outside.md", MAIN))
        self.assertIsNone(resolve(r"\\files\test\a.png", self.root))
        self.assertIsNone(resolve("C:/path/a.png:hidden", self.root))
        for path in [
            self.root / ".env.json",
            self.root / "auth.json",
            self.root / ".git" / "readme.md",
        ]:
            self.assertFalse(self.lib.allowed(path, MAIN))
        generated = self.home / "generated_images" / MAIN / "proof.png"
        generated.parent.mkdir(parents=True)
        generated.write_bytes(b"proof")
        self.assertIsNone(self.lib.register(generated, OTHER))
        self.assertTrue(self.lib.register(generated, MAIN))
        visual = self.home / "visualizations" / "2026" / MAIN / "proof.html"
        self.assertTrue(self.lib.allowed(visual, MAIN))
        self.assertFalse(self.lib.allowed(visual, OTHER))
        self.assertIsNone(self.lib.find("0" * 28))

    def test_safe_static_page(self):
        (self.root / "screen.css").write_text(
            'body{color:gold;background:url("图.png")}', encoding="utf8"
        )
        parser = SafePage(self.lib, self.root / "index.html", MAIN)
        parser.feed(
            '<link rel="stylesheet" href="screen.css"><script>hidden()</script><div onclick="hidden()">布局</div>'
            '<img src="图.png"><img src="https://invalid.test/x"><iframe src="file:///e:/"></iframe>'
        )
        parser.close()
        out = "".join(parser.parts)
        self.assertIn("布局", out)
        self.assertIn("color:gold", out)
        self.assertEqual(out.count("/media/"), 2)
        self.assertNotIn("hidden", out)
        self.assertNotIn("invalid.test", out)
        self.assertNotIn("<iframe", out)

    def test_seek_ranges(self):
        self.assertEqual(byte_range("bytes=2-5", 10), (2, 5))
        self.assertEqual(byte_range("bytes=6-", 10), (6, 9))
        self.assertEqual(byte_range("bytes=-4", 10), (6, 9))
        for invalid in ("bytes=20-", "bytes=5-1", "bytes=-", "bytes=-0", "bytes=0-2,5-6"):
            with self.assertRaises(ValueError):
                byte_range(invalid, 10)

    def test_http_loopback_media_and_open_only_verified_thread(self):
        self.rollout.write_bytes(item(T, "AgentMessage", text="交付 [片段](film.mp4)"))
        with Server(0, self.office) as server:
            port = server.server_port
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:

                def fetch(url, headers=None, method="GET"):
                    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    with closing(connection):
                        connection.request(method, url, headers=headers or {})
                        response = connection.getresponse()
                        return response.status, response.read()

                self.assertTrue(existing(port))
                self.assertEqual(fetch("/")[0], 200)
                self.assertEqual(fetch("/office.py")[0], 404)
                self.assertEqual(fetch("/api/overview", {"Host": "somewhere.local"})[0], 403)
                payload = json.loads(fetch("/api/thread/" + MAIN)[1])
                handle = payload["assets"][0]["key"]
                self.assertEqual(fetch("/media/" + handle, {"Range": "bytes=2-4"}), (206, b"234"))
                self.assertEqual(fetch("/media/" + handle, {"Range": "bytes=10-"})[0], 416)
                self.assertEqual(fetch("/media/" + ("a" * 28))[0], 404)
                self.assertEqual(fetch("/api/thread/" + OTHER)[0], 404)
                self.assertEqual(fetch("/api/stop", method="POST")[0], 403)
                auth = {"Origin": f"http://127.0.0.1:{port}", "X-Office": "local"}
                with patch.object(os, "startfile", create=True) as start:
                    self.assertEqual(fetch("/api/open/" + MAIN, method="POST")[0], 403)
                    self.assertEqual(fetch("/api/open/" + OTHER, auth, "POST")[0], 404)
                    self.assertEqual(fetch("/api/open/" + CHILD, auth, "POST")[0], 200)
                    start.assert_called_once_with("codex://threads/" + CHILD)
            finally:
                server.shutdown()
                thread.join(2)


if __name__ == "__main__":
    unittest.main()
