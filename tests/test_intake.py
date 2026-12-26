"""Synthetic takeover checks. No real project names, logs or Codex account needed."""

import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from codex_agent_office.seating import Seating
from codex_agent_office.streams import Feed, received
from codex_agent_office.office import Server
from test_office import MAIN, CHILD, NOTE, NEW, item, event, T
import test_standalone as standalone
import test_workflows as plans


def desktop(tid, title, created=1, parent="", kind="root"):
    return dict(
        id=tid,
        title=title,
        name=title or "新会话",
        label="",
        parent=parent,
        kind=kind,
        rank=99,
        created=created,
        zone="待分组",
        report="",
        role="",
    )


def message(sender, text):
    return dict(
        name="send_message_to_thread",
        namespace="codex_app",
        output=f"<codex_delegation>\n<source_thread_id>{sender}</source_thread_id>\n"
        f"<input>{text}</input>\n</codex_delegation>",
    )


class Labels(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.storage = Path(temp.name)
        self.seats = Seating(self.storage)

    def test_no_profile_has_distinct_roles_and_title_evidence(self):
        names = [
            "试用应用｜制作商品配图",
            "试用应用｜整理订单导出",
            "试用应用｜排查支付失败",
            "【交付组】准备提审",
            "试用应用｜制作商品配图",
            "review mobile layout",
        ]
        rows = self.seats.apply(
            {str(i): desktop(str(i), n, i) for i, n in enumerate(names)}, "试用应用"
        )
        labels = [r["label"] for r in rows.values()]
        self.assertEqual(labels[:4], ["商品配图", "订单导出", "支付失败", "交付组"])
        self.assertEqual(len(labels), len(set(labels)))
        self.assertEqual(rows["3"]["labelSource"], "标题标签")
        self.assertEqual(rows["0"]["title"], names[0])
        self.assertFalse(self.seats.path.exists())

    def test_consecutive_verbs_keep_the_object(self):
        rows = self.seats.apply(
            {MAIN: desktop(MAIN, "商城｜优化搜索结果"), CHILD: desktop(CHILD, "商城｜检查设计规范")}
        )
        self.assertEqual(rows[MAIN]["label"], "搜索结果")
        self.assertEqual(rows[CHILD]["label"], "设计规范")

    def test_conversational_titles_do_not_end_at_a_modifier_or_polite_trailer(self):
        titles = [
            "查找 Web 可用的 SVG 字体",
            "之前会议里讨论的订单结算规则的原文在哪里 帮我找一下",
            "评估与最终版本的匹配度",
            "查找《产品手册：初版》更新说明",
            "检查顾客邮箱的有效期",
            "请你编写第二份配送报告",
        ]
        rows = self.seats.apply({str(i): desktop(str(i), t) for i, t in enumerate(titles)})
        self.assertEqual(
            [r["label"] for r in rows.values()],
            [
                "Web SVG 字体",
                "订单结算规则",
                "最终版本的匹配度",
                "更新说明",
                "顾客邮箱的有效期",
                "配送报告",
            ],
        )

    def test_untitled_agent_path_and_unnamed_work(self):
        rows = self.seats.apply(
            {
                MAIN: dict(desktop(MAIN, ""), _request="帮我整理订单导出"),
                CHILD: dict(desktop(CHILD, "mobile_layout", parent=MAIN, kind="agent"), name="Mike"),
                NEW: desktop(NEW, "New chat"),
            }
        )
        self.assertEqual(rows[MAIN]["label"], "订单导出")
        self.assertEqual(rows[MAIN]["labelSource"], "近期请求")
        self.assertEqual(rows[CHILD]["label"], "mobileLayout")
        self.assertEqual(rows[CHILD]["labelSource"], "Agent 职责")
        self.assertIn(NEW[-4:], rows[NEW]["label"])

    def test_batch_preserves_manual_names_rank_plans_and_inheritance(self):
        def load():
            return Seating(self.storage).apply(
                {
                    MAIN: desktop(MAIN, "【原组】标题"),
                    CHILD: desktop(CHILD, "review", parent=MAIN, kind="agent"),
                }
            )

        rows = load()
        self.seats.save(rows[MAIN], {"name": "本机名字", "rank": 3, "label": "用户简称"})
        plan = self.seats.reserve(dict(name="后续安排", zone="准备", rank=1))
        self.seats.adjust(load(), {MAIN: {"zone": "第一组"}, CHILD: {"label": "复核代表"}})
        r = load()
        self.assertEqual(
            (r[MAIN]["label"], r[MAIN]["name"], r[MAIN]["rank"]), ("用户简称", "本机名字", 3)
        )
        self.assertEqual((r[CHILD]["zone"], r[CHILD]["label"]), ("第一组", "复核代表"))
        self.assertIn(plan, Seating(self.storage).plans)
        prior = self.seats.path.read_bytes()
        for bad in [
            {NEW: {"label": "跨项目"}},
            {CHILD: {"zone": "越权改组"}},
            {MAIN: {"name": "改名"}},
        ]:
            with self.assertRaises(ValueError):
                self.seats.adjust(r, {MAIN: {"label": "前一项"}, **bad})
            self.assertEqual(self.seats.path.read_bytes(), prior)


class Takeover(unittest.TestCase):
    setUp = standalone.StandaloneTests.setUp
    log = standalone.StandaloneTests.log
    request = standalone.StandaloneTests.request
    serve = standalone.StandaloneTests.serve

    def test_log_only_real_sender_inside_workspace_and_no_automatic_paperwork(self):
        self.log(MAIN)
        self.log(NEW, cwd=str(self.root / "another"))
        path = self.log(NOTE, attached_thread_parent_id=MAIN)
        # The standalone fixture dates session_meta at runtime, so use the same clock for events.
        start = json.loads(path.read_text(encoding="utf8").splitlines()[0])["timestamp"]
        with path.open("ab") as f:
            f.write(item(start - 30, "functionCallOutput", **message(MAIN, "来自分叉前")))
            f.write(
                item(
                    start + 3, "functionCallOutput", **message(MAIN, "请核对\n交付表 password=redacted")
                )
            )
            f.write(item(start + 4, "functionCallOutput", **message(NEW, "other-project")))
            f.write(item(start + 5, "functionCallOutput", **message(NOTE, "self-link")))
        space = self.server.workspace(self.key)
        rows = {r["id"]: r for r in space.snapshot()["threads"]}
        actual = rows[NOTE]
        self.assertEqual(len(actual["inbox"]), 1)
        self.assertEqual(actual["requestedBy"], MAIN)
        self.assertIn("请核对 交付表", actual["request"])
        for secret in ("redacted", "other-project", "self-link", "codex_delegation", "NEVER COPY"):
            self.assertNotIn(secret, str(rows))
        self.assertEqual(space.workflows(), {"saved": []})
        self.assertFalse((self.data / self.key / "seats.json").exists())
        with path.open("ab") as f:
            f.write(
                event(
                    start + 7,
                    "user_message",
                    message="# Files mentioned by the user:\n\n## My request:\n检查价格",
                )
            )
        updated = next(t for t in space.snapshot(True)["threads"] if t["id"] == NOTE)
        self.assertEqual(updated["request"], "检查价格")
        self.assertEqual(updated["requestedBy"], "")
        self.assertEqual(updated["inbox"], actual["inbox"])

    def test_history_is_bounded_sanitized_and_deduplicated(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute(
                "CREATE TABLE thread_items(thread_id,rollout_ordinal,created_at_ms,item_type,item_json)"
            )

            def push(n, data):
                db.execute(
                    "INSERT INTO thread_items VALUES(?,?,?,?,?)",
                    (CHILD, n, (T + n) * 1000, data["type"], json.dumps(data)),
                )

            old = dict(type="functionCallOutput", id="old", **message(MAIN, "past"))
            push(2, old)
            push(604, dict(type="userMessage", text="核对用户端回归"))
            for i in range(605, 621):
                push(i, {**old, "id": str(i), **message(MAIN, "最新" + str(i))})
            feed = Feed(CHILD)
            feed.context(db)
            feed.context(db)
            self.assertEqual(len(feed.inbox), 12)
            self.assertNotIn("past", str(feed.inbox))
            self.assertEqual(feed.request["text"], "核对用户端回归")
            for wrong in [
                {"type": "commandExecution"},
                {"name": "other"},
                {"namespace": "unknown"},
                {"output": "test " + old["output"]},
            ]:
                self.assertIsNone(received({**old, **wrong}, T))

    def test_only_local_reviewed_edits_persist_and_reload(self):
        self.log(MAIN)
        self.log(
            CHILD,
            agent_path="/root/test",
            source={"subagent": {"thread_spawn": {"parent_thread_id": MAIN}}},
        )
        self.serve()
        base = "/p/" + self.key + "/api/"
        self.request(base + "overview")
        edits = {MAIN: {"label": "发布检查", "zone": "上线准备"}}
        self.request(base + "seats", edits, 403, local=False)
        self.request(base + "seats", {**edits, NEW: {"zone": "不在本项目"}}, 400)
        self.assertFalse((self.data / self.key / "seats.json").exists())
        self.request(base + "seats", edits)
        doc = plans.diagram()
        doc["routes"][0]["tasks"][0]["origin"] = "author>" + MAIN + "@1700000000000"
        saved = self.request(base + "workflows", doc)
        again = Server(0, data_root=self.data, home=self.home)
        self.addCleanup(again.server_close)
        space = again.workspace(self.key)
        snap = {r["id"]: r for r in space.snapshot()["threads"]}
        self.assertEqual(snap[MAIN]["label"], "发布检查")
        self.assertEqual(snap[CHILD]["zone"], "上线准备")
        self.assertEqual(snap[MAIN]["labelSource"], "手动设置")
        self.assertEqual(
            space.workflows()["saved"][0]["routes"][0]["tasks"][0]["origin"],
            saved["routes"][0]["tasks"][0]["origin"],
        )
