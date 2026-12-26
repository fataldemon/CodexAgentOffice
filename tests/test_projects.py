"""Temporary sibling/nested workspaces, real HTTP routes, synthetic usage and files."""

import http.client
import json
import os
import sqlite3
import threading
import time
import unittest
from contextlib import closing
from unittest.mock import patch
from uuid import UUID

import test_office as fixture
from test_office import MAIN, CHILD, SUB, NOTE, NEW, OTHER, item
from test_usage import context, reading
from codex_agent_office.office import Server
from codex_agent_office.workspaces import INBOX, path_key

LOOSE = str(UUID(int=10))
MORE = str(UUID(int=11))


class ProjectCatalogTests(unittest.TestCase):
    insert = fixture.ProjectFixture.insert

    def setUp(self):
        fixture.ProjectFixture.setUp(self)
        self.other = self.root / "嵌套项目"
        self.other.mkdir()
        self.foreign = self.other / "图.png"
        self.foreign.write_bytes(b"project 2")
        (self.other / "same.html").write_text('<img src="图.png">', encoding="utf8")
        self.log2 = self.home / "other.jsonl"
        self.now = int(time.time()) - 1
        self.rollout.write_bytes(
            context(self.now - 21, "gpt-6.3-astra")
            + reading(self.now - 20, 10200)
            + item(self.now - 19, "AgentMessage", text="[图](图.png) [错项目](嵌套项目/图.png)")
        )
        self.log2.write_bytes(
            context(self.now - 31, "gpt-6.3-astra")
            + reading(self.now - 30, 10200)
            + reading(self.now - 28, 20400)
            + item(
                self.now - 24, "AgentMessage", text="[图](图.png) [网页](same.html) [错项目](../图.png)"
            )
        )
        with closing(sqlite3.connect(self.state)) as db:
            self.insert(db, NEW, cwd=self.other, log=self.log2)
            self.insert(db, LOOSE, cwd=self.root.parent / "随手问")
            self.insert(db, MORE, cwd=self.root / "Tools")
            db.executescript("""
                CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,position INTEGER);
                CREATE TABLE project_roots(project_id TEXT,path TEXT,position INTEGER);
                ALTER TABLE threads ADD COLUMN project_id TEXT;
                ALTER TABLE threads ADD COLUMN name TEXT;
                ALTER TABLE threads ADD COLUMN thread_section_id TEXT;
                ALTER TABLE threads ADD COLUMN section_position INTEGER;
                CREATE TABLE thread_sections(id TEXT,name TEXT);
                INSERT INTO thread_sections VALUES ('pin','Pinned'), ('books','文档');
                INSERT INTO projects VALUES ('base','同名',10),('p2','同名',20),('p3','空项目',30);
            """)
            db.executemany(
                "INSERT INTO project_roots VALUES(?,?,?)",
                [
                    ("base", str(self.root), 0),
                    ("base", str(self.other), 1),
                    ("p2", str(self.other), 0),
                    ("p3", str(self.root.parent / "空目录"), 0),
                ],
            )
            db.executemany(
                "UPDATE threads SET thread_section_id=?,section_position=? WHERE id=?",
                [("pin", 2, MAIN), ("pin", 1, NEW), ("books", 5, LOOSE)],
            )
            db.execute("UPDATE threads SET project_id='p2' WHERE id=?", (MORE,))
            db.execute("UPDATE threads SET name='原侧边栏名称' WHERE id=?", (MAIN,))
            db.commit()
        self.server = Server(0, self.office)
        self.addCleanup(self.server.server_close)
        self.key = path_key(self.other)
        self.prefix = "/p/" + self.key

    def test_primary_project_explicit_assignment_and_section_order(self):
        snap = self.server.catalog.snapshot()
        self.assertEqual(len(snap["projects"]), 4)
        pins = [t["id"] for t in sorted(snap["threads"], key=lambda t: t["order"]) if t["pinned"]]
        self.assertEqual(pins, [NEW, MAIN])
        main = next(t for t in snap["threads"] if t["id"] == MAIN)
        self.assertEqual((main["name"], main["group"]), ("原侧边栏名称", "总控"))
        self.assertEqual(snap["sections"], [dict(name="文档", count=1)])
        self.assertEqual({r["id"] for r in self.office.snapshot()["threads"]}, {MAIN, CHILD, NOTE, SUB})
        self.assertTrue(self.office.rows[MAIN]["pinned"])
        second = self.server.workspace(self.key)
        self.assertEqual({t["id"] for t in second.snapshot()["threads"]}, {NEW, MORE})
        self.assertEqual(
            {t["id"] for t in self.server.workspace(INBOX).snapshot()["threads"]}, {OTHER, LOOSE}
        )
        self.assertTrue(self.server.workspace(path_key(self.root.parent / "空目录")))
        self.assertIsNone(self.server.workspace("unknown"))
        self.assertIs(self.office, self.server.workspace(snap["home"]))

    def test_cross_project_cache_seats_and_links_are_distinct(self):
        self.office.snapshot()
        space = self.server.workspace(self.key)
        space.snapshot()
        space.seating.save(space.rows[NEW], dict(zone="第二项目", name="新工具组"))
        self.assertFalse(self.office.seating.choices)
        self.assertFalse((self.other / "Saved").exists())
        self.assertEqual(self.office.usage("1h")["cost"], 0.68)
        self.assertEqual(space.usage("1h")["cost"], 1.36)
        self.assertNotEqual(space.meter.path, self.office.meter.path)
        self.assertIsNone(self.office.detail(NEW))
        self.assertIsNone(space.detail(MAIN))
        one = self.office.detail(MAIN)["assets"]
        two = space.detail(NEW)["assets"]
        self.assertEqual({a["path"] for a in one}, {str(self.root / "图.png")})
        self.assertEqual({a["name"] for a in two}, {"图.png", "same.html"})
        self.assertIsNone(space.lib.find(one[0]["key"]))

    def test_sidebar_jump_checks_membership_before_opening_any_thread_content(self):
        server = self.server
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def jump(tid):
            url = self.prefix + "/api/open/" + tid
            headers = {"Origin": f"http://127.0.0.1:{server.server_port}", "X-Office": "local"}
            with closing(
                http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            ) as conn:
                conn.request("POST", url, headers=headers)
                return conn.getresponse().status

        try:
            with patch.object(os, "startfile", create=True) as launch:
                self.assertEqual(jump(MAIN), 404)
                self.assertEqual(jump(NEW), 200)
                launch.assert_called_once_with("codex://threads/" + NEW)
                self.assertFalse(server.workspace(self.key).feeds)
        finally:
            server.shutdown()
            thread.join(2)

    def test_project_http_and_nested_page_media_are_scoped(self):
        server = self.server
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def request(url):
            with closing(
                http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            ) as conn:
                conn.request("GET", url)
                r = conn.getresponse()
                return r.status, r.read()

        try:
            self.assertEqual(request(self.prefix + "/")[0], 200)
            self.assertEqual(request("/p/unknown/api/overview")[0], 404)
            self.assertEqual(request("/api/projects")[0], 200)
            self.assertEqual(request(self.prefix + "/api/overview")[0], 200)
            self.assertEqual(request(self.prefix + "/api/thread/" + MAIN)[0], 404)
            obj = json.loads(request(self.prefix + "/api/thread/" + NEW)[1])
            refs = {a["name"]: a["key"] for a in obj["assets"]}
            page = request(self.prefix + "/preview/" + refs["same.html"])[1].decode()
            media = "/media/" + refs["图.png"]
            self.assertIn(self.prefix + media, page)
            self.assertEqual(request(media)[0], 404)
            self.assertEqual(request(self.prefix + media), (200, b"project 2"))
            self.assertEqual(request(self.prefix + "/api/usage?window=1h")[0], 200)
        finally:
            server.shutdown()
            thread.join(2)

    def test_live_project_arrival_and_move(self):
        c = self.server.catalog
        c.snapshot()
        with closing(sqlite3.connect(self.state)) as db:
            db.execute("INSERT INTO projects VALUES ('p4','接入',40)")
            db.execute(
                "INSERT INTO project_roots VALUES ('p4',?,0)", (str(self.root.parent / "随手问"),)
            )
            db.commit()
        snap = c.snapshot(True)
        owner = next(t["project"] for t in snap["threads"] if t["id"] == LOOSE)
        self.assertNotEqual(owner, INBOX)
        self.assertIn(LOOSE, self.server.workspace(owner).dir.read())
        self.assertNotIn(LOOSE, self.server.workspace(INBOX).dir.read())

    def test_preview_latest_by_exact_mtime_even_if_an_old_file_is_referenced_again(self):
        newest = self.root / "镜头 B.png"
        newest.write_bytes(b"later")
        for i, f in enumerate(("图.png", "film.mp4", "镜头 B.png")):
            os.utime(self.root / f, (self.now - 8 + i, self.now - 8 + i))
        self.rollout.write_bytes(
            item(self.now - 1, "AgentMessage", text="[旧图](图.png) [视频](film.mp4)")
            + item(self.now, "FileChange", changes={"镜头 B.png": {}})
        )
        result = self.office.detail(MAIN, True)
        self.assertEqual([a["name"] for a in result["assets"]], ["镜头 B.png", "film.mp4", "图.png"])
        self.assertEqual(result["events"][1]["assets"][0], result["assets"][1]["key"])
        os.utime(self.root / "film.mp4", (self.now, self.now))
        self.assertEqual(self.office.detail(MAIN, True)["assets"][0]["name"], "film.mp4")
