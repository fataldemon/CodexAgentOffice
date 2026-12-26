"""Workflow tests use local synthetic threads. They cannot send messages or open real conversations."""

import http.client
import json
import os
import sqlite3
import threading
import unittest
from contextlib import closing
from copy import deepcopy
from unittest.mock import patch
from uuid import uuid4

import test_office as fixture
from test_office import MAIN, CHILD, NOTE, NEW, OTHER
from codex_agent_office.office import Server
from codex_agent_office.workflows import WorkspaceFlows, Conflict, roster_reference
from codex_agent_office.workspaces import path_key


def node(tid, x=0):
    return dict(id=tid, x=x, y=-10)


def task(title="交接尺寸"):
    return dict(
        id=uuid4().hex,
        title=title,
        state="planned",
        priority="normal",
        notes="当前进度",
        accept="实机图",
    )


def link(a, b, *tasks, kind="assign"):
    return {"id": uuid4().hex, "from": a, "to": b, "tasks": list(tasks), "kind": kind}


def diagram(to=CHILD):
    return dict(
        action="save",
        id=uuid4().hex,
        revision=0,
        name="验收",
        nodes=[node(MAIN), node(to, 340)],
        routes=[link(MAIN, to, task(), task("交接鼠标态"))],
    )


class WorkflowTests(unittest.TestCase):
    setUp = fixture.ProjectFixture.setUp
    insert = fixture.ProjectFixture.insert

    def save(self, body, office=None):
        office = office or self.office
        office.refresh(True)
        return office.flows.change(body, office.items, office.seating.plans)

    def test_multistep_reverse_and_independent_task_progress(self):
        doc = diagram()
        doc["nodes"].append(node(NOTE, -250))
        doc["routes"] += [link(CHILD, NOTE), link(NOTE, MAIN, task("回报"), kind="report")]
        doc["routes"][0]["tasks"][1]["state"] = "review"
        saved = self.save(doc)
        self.assertEqual(saved["revision"], 1)
        self.assertEqual(saved["routes"], doc["routes"])
        self.assertEqual(saved["nodes"][1]["name"], self.office.items[CHILD]["name"])
        self.assertEqual(saved["nodes"][2]["x"], -250)
        restored = WorkspaceFlows(self.office.storage).all()
        self.assertEqual(restored, [saved])
        self.assertEqual(self.dir.read()[NOTE]["parent"], MAIN)
        self.assertFalse(self.office.seating.path.exists())

    def test_revisions_protect_updates_and_deletes(self):
        first = self.save(diagram())
        duplicate = self.save(diagram())
        second = self.save(dict(first, action="save", name="第二次保存"))
        for action in ("save", "delete"):
            with self.assertRaises(Conflict):
                self.save(dict(first, action=action))
        self.assertEqual(self.save(dict(second, action="delete")), {"deleted": second["id"]})
        with self.assertRaises(Conflict):
            self.save(dict(second, action="save"))
        self.assertEqual(self.office.flows.all(), [duplicate])

    def test_assignment_policy_review_and_return_evidence(self):
        doc = diagram()
        doc["policy"] = dict(lead=MAIN, owners={CHILD: MAIN, NOTE: "author"})
        doc["nodes"].extend([node("author", -320), node(NOTE, 680)])
        doc["routes"].append(link("author", NOTE, task("单独核对")))
        one, two = doc["routes"][0]["tasks"]
        evidence = dict(thread=CHILD, key="b" * 28, caption="实机对照", modified=12345)
        first = dict(
            state="returned",
            stamp="12-26 11:00",
            note="第 8 帧被遮挡",
            version="A",
            owner="美术",
            by="总控",
            proof=evidence,
        )
        second = dict(first, state="verified", stamp="12-26 12:00", note="已复验", version="B")
        two["plan"] = dict(
            needs=[one["id"]],
            pace="serial",
            handoff="原图",
            signoff=True,
            reviewer="author",
            blocker="等待实机",
            records=[second, first],
        )
        saved = self.save(doc)
        self.assertEqual(saved["policy"], doc["policy"])
        self.assertEqual(saved["routes"], doc["routes"])
        self.assertEqual(self.office.flows.all(), [saved])
        self.assertNotIn("author", self.office.items)
        self.assertEqual(self.office.items[CHILD]["parent"], MAIN)
        for wrong in [
            dict(lead=OTHER, owners={}),
            dict(lead=MAIN, owners={CHILD: OTHER}),
            dict(lead=MAIN, owners={CHILD: CHILD}),
        ]:
            with self.assertRaises(ValueError):
                self.save(dict(saved, action="save", policy=wrong))
        self.assertEqual(self.office.flows.all(), [saved])

    def test_only_handoffs_must_be_acyclic(self):
        doc = diagram()
        doc["routes"].append(link(CHILD, MAIN, kind="report"))
        a, b = doc["routes"][0]["tasks"]
        b["plan"] = dict(needs=[a["id"]])
        for key in [b["id"], a["id"], "a" * 32]:
            a["plan"] = dict(needs=[key])
            with self.assertRaises(ValueError):
                self.save(doc)
        a["plan"] = dict(needs=[])
        self.assertEqual(len(self.save(doc)["routes"]), 2)

    def test_notify_and_asset_exchange_are_not_tasks(self):
        doc = diagram()
        doc["policy"] = dict(lead=MAIN, owners={NOTE: "author"})
        peer = {
            "id": uuid4().hex,
            "from": CHILD,
            "to": NOTE,
            "title": "确认尺寸",
            "code": "S3",
            "version": "v1",
            "ask": "尺寸",
            "reply": "原件",
            "example": False,
            "tasks": [task()],
        }
        doc["networks"] = dict(
            notify=dict(nodes=[node(CHILD), node(NOTE, 300)], links=[peer]),
            asset=dict(nodes=[node(CHILD), node(NOTE, 300)], links=[dict(peer, code="TEST-01")]),
        )
        saved = self.save(doc)
        self.assertEqual(saved["routes"], doc["routes"])
        self.assertEqual(saved["policy"], doc["policy"])
        self.assertEqual(len(saved["nodes"]), 2)
        self.assertNotIn("tasks", saved["networks"]["notify"]["links"][0])
        self.assertEqual(saved["networks"]["asset"]["links"][0]["code"], "TEST-01")
        self.assertEqual(self.office.items[NOTE]["parent"], MAIN)
        self.assertEqual(self.office.items[CHILD]["parent"], MAIN)
        for wrong in (MAIN, CHILD, OTHER):
            modified = deepcopy(saved)
            modified["networks"]["notify"]["links"][0]["to"] = wrong
            with self.assertRaises(ValueError):
                self.save(dict(modified, action="save"))
        again = self.save(dict(saved, action="save", networks={}))
        self.assertEqual(saved["routes"], again["routes"])
        self.assertEqual(saved["policy"], again["policy"])
        self.assertEqual(again["networks"], {})

    def test_exchange_sources_are_local_examples_and_unmatched_owners_stay_open(self):
        self.office.snapshot()
        (self.root / "索引.csv").write_text(
            "编号,名称,组别,状态\nA,卷件,道具,试件\nB,卷件,声音,待验\n", encoding="utf-8-sig"
        )
        (self.root / "记录.md").write_text(
            "## 已派发\n| [界面](专项回报/UI美术.md) | 说明 | 证据 |\n## 直接通报\n样例",
            encoding="utf8",
        )
        config = dict(
            file="记录.md",
            section="已派发",
            name="今日",
            sender="总控",
            titles={"UI美术": "画面"},
            exchange=dict(
                rules="记录.md",
                section="直接通报",
                index="索引.csv",
                album="旧稿.md",
                owners={"道具": "UI美术"},
                sources={"A": ["卷件", "图.png"]},
                notify=[["总控", "UI美术", "卷件", "A", "v1", "尺寸", "回复"]],
                asset=[],
            ),
        )
        f = roster_reference(self.dir, self.office.items, self.lib, config)
        self.assertEqual(len(f["reference"]["routes"]), 1)
        self.assertTrue(f["reference"]["networks"]["notify"]["links"][0]["example"])
        self.assertEqual([r["group"] for r in f["exchange"]["assets"]], [CHILD, ""])
        self.assertEqual(f["exchange"]["sources"]["A"]["name"], "图.png")
        self.assertFalse(self.office.flows.path.exists())

    def test_seat_binding_in_reviewer_and_rules(self):
        doc = diagram()
        self.office.refresh(True)
        doc["policy"] = dict(lead=MAIN, owners={"seat-slot": MAIN, NOTE: "seat-slot"})
        doc["routes"][0]["tasks"][0]["plan"] = dict(reviewer="seat-slot")
        self.office.flows.change(doc, self.office.items, {"slot": dict(name="待接入")})
        self.office.flows.bind("slot", NEW, "接入人")
        saved = self.office.flows.all()[0]
        self.assertEqual(saved["revision"], 2)
        self.assertEqual(saved["policy"]["owners"], {NEW: MAIN, NOTE: NEW})
        self.assertEqual(saved["routes"][0]["tasks"][0]["plan"]["reviewer"], NEW)

    def test_historical_checkpoint_is_exact_and_stays_out_of_saved_notes(self):
        self.office.snapshot()
        config = dict(
            file="记录.md",
            section="已派发",
            name="今日",
            sender="总控",
            titles={"UI美术": "交接界面"},
            direct=["UI美术"],
            steps={"UI美术": {"needs": ["不存在"], "pace": "parallel"}},
            checkpoints={"UI美术": [dict(marker="12:00 复核", contains="图.png", state="returned")]},
        )
        path = self.root / "记录.md"
        lines = "## 已派发\n| [界面](专项回报/UI美术.md) | 说明 | 证据 |\n"
        path.write_text(
            lines + "**12:00 复核** 无关\n**12:00 复核** [证据](图.png) [外部](https://example.org)\n",
            encoding="utf8",
        )
        data = roster_reference(self.dir, self.office.items, self.lib, config)
        ref = data["reference"]
        self.assertEqual(ref["policy"]["owners"], {CHILD: "author"})
        item = ref["routes"][0]["tasks"][0]
        self.assertEqual(item["state"], "returned")
        self.assertEqual(item["plan"]["needs"], [])
        files = data["entries"][item["id"]][0]["files"]
        self.assertEqual([a["name"] for a in files], ["图.png"])
        saved = self.save(dict(ref, id=uuid4().hex, action="save"))
        self.assertNotIn("图.png", json.dumps(saved, ensure_ascii=False))
        path.write_text(lines + "**12:00 复核** 另一个组\n", encoding="utf8")
        updated = roster_reference(self.dir, self.office.items, self.lib, config)
        self.assertEqual(updated["entries"], {})
        self.assertEqual(updated["reference"]["routes"][0]["tasks"][0]["state"], "recorded")
        self.assertEqual(self.office.flows.all(), [saved])

    def test_stage_reports_are_separate_from_formal_stop_reports(self):
        self.report.write_text(
            "【试算进展】2026-12-26 12:30 组名｜[试算](../图.png)\n"
            "【阶段交件】美术｜12:10 复看｜[交件](../旧稿.md)｜风险｜复验\n"
            "【停工回报】美术｜昨日已交｜说明｜待验｜总控\n",
            encoding="utf8",
        )
        self.office.snapshot(True)
        data = self.office.detail(CHILD)
        newest, stage, old = data["reports"]
        self.assertEqual(newest["kind"], "试算进展")
        self.assertIn("12:30", newest["title"])
        self.assertEqual(stage["kind"], "阶段交件")
        self.assertEqual(stage["risk"], "风险")
        self.assertEqual(old["kind"], "停工回报")
        self.assertEqual(old["title"], "昨日已交")
        self.assertNotEqual(newest["assets"], stage["assets"])
        self.assertEqual(self.office.items[CHILD]["reportKind"], "试算进展")

    def test_bad_link_does_not_replace_a_saved_graph(self):
        saved = self.save(diagram())
        for a, b in [(MAIN, MAIN), (MAIN, OTHER), (MAIN, CHILD)]:
            updated = deepcopy(saved)
            updated["routes"].append(link(a, b))
            with self.assertRaises(ValueError):
                self.save(dict(updated, action="save"))
        with self.assertRaises(ValueError):
            self.save(diagram(OTHER))
        modified = deepcopy(saved)
        modified["routes"][0]["tasks"][0]["state"] = "sent"
        with self.assertRaises(ValueError):
            self.save(dict(modified, action="save"))
        self.assertEqual(self.office.flows.all(), [saved])

    def test_missing_node_is_retained_but_cannot_be_added_from_outside_project(self):
        with closing(sqlite3.connect(self.state)) as db:
            self.insert(db, NEW)
            db.commit()
            saved = self.save(diagram(NEW))
            db.execute("UPDATE threads SET archived=1 WHERE id=?", (NEW,))
            db.commit()
        result = self.save(dict(saved, action="save", name="保留旧节点"))
        self.assertEqual(result["routes"], saved["routes"])
        self.assertEqual(result["nodes"], saved["nodes"])
        with self.assertRaises(ValueError):
            self.save(diagram(NEW))

    def test_reference_uses_named_rows_only_and_never_writes(self):
        self.office.snapshot()
        config = {
            "file": "记录.md",
            "section": "已派发",
            "sender": "总控",
            "name": "今日",
            "titles": {"UI美术": "交接界面"},
        }
        log = self.root / "记录.md"
        log.write_text(
            "## 已派发\n| [界面](专项回报/UI美术.md) | 说明 | 证据 |\n## 以后\n| [界面](专项回报/UI美术.md) | 以后 | 不计 |\n",
            encoding="utf8",
        )
        data = roster_reference(self.dir, self.office.items, self.lib, config)
        self.assertEqual(len(data["reference"]["routes"]), 1)
        r = data["reference"]["routes"][0]
        self.assertEqual((r["from"], r["to"]), (MAIN, CHILD))
        self.assertEqual(r["tasks"][0]["state"], "recorded")
        self.assertEqual(r["tasks"][0]["notes"], "说明")
        self.assertEqual(self.lib.find(data["source"]["key"])[0], log)
        self.assertFalse(self.office.flows.path.exists())

    def test_project_isolation_and_no_placeholder_collision(self):
        with closing(sqlite3.connect(self.state)) as db:
            other = self.root.parent / "其他"
            self.insert(db, NEW, cwd=other)
            db.executescript(
                "CREATE TABLE projects(id TEXT,name TEXT,position INTEGER);"
                "CREATE TABLE project_roots(project_id TEXT,path TEXT,position INTEGER);"
                "INSERT INTO projects VALUES ('b','其他',1);"
            )
            db.execute("INSERT INTO project_roots VALUES ('b',?,0)", (str(other),))
            db.commit()
        with Server(0, self.office) as server:
            second = server.workspace(path_key(other))
            saved = self.save(diagram())
            self.assertEqual(second.workflows()["saved"], [])
            with self.assertRaises(ValueError):
                self.save(diagram(), second)
            copy = self.save(dict(diagram(), id=saved["id"], nodes=[node(NEW)], routes=[]), second)
            self.assertEqual(len(copy["nodes"]), 1)
            self.assertEqual(self.office.flows.all(), [saved])
            self.assertFalse((other / "Saved").exists())

    def test_http_binding_keeps_assignment_and_never_sends(self):
        with Server(0, self.office) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()

            def request(path="/api/workflows", body=None, auth=True):
                port = server.server_port
                headers = {"X-Office": "local", "Origin": f"http://127.0.0.1:{port}"} if auth else {}
                payload = json.dumps(body, ensure_ascii=False).encode() if body else None
                with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=4)) as c:
                    c.request("POST" if body else "GET", path, payload, headers)
                    r = c.getresponse()
                    return r.status, json.loads(r.read())

            try:
                with patch.object(os, "startfile", create=True) as open_native:
                    self.assertEqual(request()[1]["saved"], [])
                    self.assertEqual(request(body=diagram(), auth=False)[0], 403)
                    values = dict(name="新工位", label="新", rank=0, zone="测试")
                    self.assertEqual(request("/api/reserve", values)[0], 200)
                    key = next(iter(request("/api/overview")[1]["plans"]))
                    doc = diagram("seat-" + key)
                    code, saved = request(body=doc)
                    self.assertEqual(code, 200)
                    self.assertEqual(request(body=doc)[0], 409)
                    with closing(sqlite3.connect(self.state)) as db:
                        self.insert(db, NEW)
                        db.commit()
                    request("/api/overview?refresh=1")
                    self.assertEqual(request("/api/seat/" + NEW, dict(values, plan=key))[0], 200)
                    updated = request()[1]["saved"][0]
                    self.assertEqual(updated["nodes"][1]["id"], NEW)
                    self.assertEqual(updated["routes"][0]["to"], NEW)
                    self.assertEqual(updated["routes"][0]["tasks"], saved["routes"][0]["tasks"])
                    self.assertEqual(updated["revision"], 2)
                    self.assertEqual(request(body=dict(saved, action="save"))[0], 409)
                    open_native.assert_not_called()
            finally:
                server.shutdown()
                thread.join(2)
