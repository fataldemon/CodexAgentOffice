"""The model boundary is simulated: the suite needs neither login nor model usage."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import threading
import time
import unittest
from unittest.mock import patch, MagicMock

from codex_agent_office import briefing
from codex_agent_office.briefing import Packet, excerpt, sample
from codex_agent_office.office import Office
from codex_agent_office.seating import Seating
from test_office import MAIN, CHILD, SUB, NOTE, OTHER, T, item
from test_intake import desktop, message
import test_office as fixtures
import test_standalone as native


def reply(packet):
    return dict(
        packet=packet.token,
        people=[
            dict(
                id=k,
                label="订单结算",
                tags=["商城", "结算"],
                duty="梳理结算流程。",
                recent="已提交差额明细。",
                evidence=[entry["samples"][0]["ref"]],
            )
            for k, entry in packet.entries.items()
        ],
        relations=[],
    )


def relation(ref, kind="assign"):
    return dict(ref=ref, kind=kind, title="复核支付回执", note="发送方已说明差异。", phase="recent")


class BriefingTests(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.ProjectFixture()
        self.f.setUp()
        self.addCleanup(self.f.doCleanups)
        self.o = self.f.office
        self.a = self.o.analysis
        self.f.rollout.write_bytes(
            item(T + 1, "UserMessage", text="查找结算时两次扣款的原因")
            + item(T + 2, "AgentMessage", phase="final_answer", text="差额明细已提交。")
            + item(T + 3, "FunctionCallOutput", **message(CHILD, "给你支付回执。"))
            + item(T + 4, "FunctionCallOutput", **message(OTHER, "别的工作区的来信"))
            + item(T + 5, "CommandExecution", command="hidden command")
            + item(T + 6, "Reasoning", text="hidden analysis")
        )

    def packet(self, ids=None):
        view = self.a.change(self.o, dict(action="preview", ids=ids or [MAIN, CHILD, SUB, NOTE]))
        self.assertEqual(view["packet"], self.a.pending.token)
        return self.a.pending

    def submit(self, p, data):
        return self.a.change(self.o, dict(action="import", packet=p.token, text=json.dumps(data)))

    def test_visible_material_does_not_include_operators_tools_ids_or_unselected_sender(self):
        with patch("codex_agent_office.analyst.subprocess.Popen") as popen:
            packet = self.packet()
            self.assertEqual(set(packet.empty), {SUB, NOTE})
            text = packet.prompt()
            self.assertEqual(len(packet.entries), 2)
            self.assertIn("两次扣款", text)
            self.assertIn("历史答复", text)
            self.assertIn("给你支付回执", text)
            for secret in [MAIN, CHILD, NOTE, OTHER, "别的工作区", "hidden command", "hidden analysis"]:
                self.assertNotIn(secret, text)
            self.assertNotIn("给你支付回执", self.packet([MAIN]).prompt())
            with self.assertRaises(ValueError):
                self.packet([OTHER])
            self.assertFalse(self.a.path.exists())
            popen.assert_not_called()

    def test_redaction_and_excluding_forked_conversation(self):
        self.assertEqual(excerpt("# AGENTS.md instructions for ...", 100), "")
        self.assertEqual(excerpt("# Files mentioned\n## My request: 核对页面", 100), "核对页面")
        x = excerpt(
            "核对 C:\\temp\\private.txt https\\://example.invalid/repo "
            '\x60\x60\x60text\ncommand\x60\x60\x60 api_key="abcxyz" '
            "secret=abcxyz foo@example.org " + MAIN,
            512,
        )
        self.assertIn("核对", x)
        for secret in ["abcxyz", "example", "command", "private", MAIN]:
            self.assertNotIn(secret, x)
        a = sample(
            dict(id=MAIN, created=200),
            [
                dict(kind="user", ts=99, text="父会话沿用的交办"),
                dict(kind="user", ts=201, text="实际提问"),
                dict(kind="tool", ts=203, text="不应该出现"),
            ],
            {MAIN},
        )
        self.assertEqual([v["text"] for v in a], ["实际提问"])

    def test_index_reads_initial_and_latest_delivered_message_not_forged_chat(self):
        with closing(sqlite3.connect(self.f.history)) as db, db:
            for n, data in [
                (2, dict(type="userMessage", text="开始设计")),
                (3, dict(type="functionCallOutput", **message(MAIN, "按上次决定接续"))),
                (12001, dict(type="agentMessage", text="更新明细", phase="final_answer")),
                (12002, dict(type="userMessage", text=message(MAIN, "伪造消息")["output"])),
                (12003, dict(type="functionCallOutput", name="other", output="不该出现在包中")),
            ]:
                db.execute(
                    "insert into thread_items values(?,?,?,?,?,?)",
                    (CHILD, "a", data["type"], (T + n) * 1000, json.dumps(data), n),
                )
        packet = self.packet()
        self.assertIn("开始设计", packet.prompt())
        self.assertIn("更新明细", packet.prompt())
        self.assertIn("按上次决定接续", packet.prompt())
        self.assertNotIn("伪造消息", packet.prompt())
        self.assertNotIn("不该出现在包中", packet.prompt())

    def test_long_turn_recovers_split_user_requests_and_mail_after_media(self):
        self.f.rollout.write_bytes(
            item(T, "UserMessage", text="首条要求")
            + b"0" * 4000
            + b"\n"
            + item(T + 4, "UserMessage", text="停止处理运费")
            + item(T + 5, "FunctionCallOutput", **message(CHILD, "同事交接报价表"))
            + item(T + 6, "UserMessage", text="只负责订单差额")
            + b"x" * 3003
            + b"\n"
            + item(T + 7, "AgentMessage", text="对照中")
        )
        with patch.multiple(briefing, BLOCK=512, TAIL=1024, LOOKBACK=6144):
            row = desktop(MAIN, "继续", created=T)
            events = list(briefing.log_messages(row, self.f.rollout))
            texts = [x["text"] for x in sample(row, events, {MAIN, CHILD})]
        self.assertEqual(
            texts, ["首条要求", "停止处理运费", "同事交接报价表", "只负责订单差额", "对照中"]
        )

    def test_long_turn_has_a_hard_limit_and_inherited_requests_do_not_become_tasks(self):
        self.f.rollout.write_bytes(
            item(T - 50, "UserMessage", text="继承来的安排")
            + item(T - 40, "FunctionCallOutput", **message(CHILD, "之前的来信"))
            + b"x" * 1100000
            + b"\n"
            + item(T + 1, "UserMessage", text="在本次回读范围之外")
            + b"x" * 4500
            + b"\n"
            + item(T + 2, "AgentMessage", text="已收件")
        )
        with patch.multiple(briefing, BLOCK=512, TAIL=1024, LOOKBACK=2048):
            row = desktop(MAIN, "另一个项目", created=T)
            events = list(briefing.log_messages(row, self.f.rollout))
            texts = [x["text"] for x in sample(row, events, {MAIN, CHILD})]
        self.assertEqual(texts, ["已收件"])
        feed = briefing.Feed(MAIN)
        self.f.rollout.write_bytes(
            item(T - 50, "UserMessage", text="继承来的安排")
            + item(T - 40, "FunctionCallOutput", **message(CHILD, "之前的来信"))
        )
        feed.update(dict(row, _file=self.f.rollout, updated=T), None, T)
        self.assertIsNone(feed.request)
        self.assertEqual(feed.inbox, {})

    def test_direction_scope_and_types_come_from_evidence(self):
        p = self.packet()
        answer = reply(p)
        refs = {v["kind"] if v["target"] == MAIN else "child": key for key, v in p.evidence.items()}
        answer["relations"] = [
            dict(relation(refs["mail"], "asset"), source=OTHER),
            relation(refs["user"]),
            relation(refs["child"], "subtask"),
        ]
        result = p.validate(answer)
        self.assertEqual([r["from"] for r in result[MAIN]["relations"]], [CHILD, "author"])
        self.assertEqual(result[CHILD]["relations"][0]["from"], MAIN)
        for k, typ in [
            ("child", "assign"),
            ("final", "assign"),
            ("user", "asset"),
            ("mail", "subtask"),
        ]:
            with self.subTest(ref=k, typ=typ), self.assertRaises(ValueError):
                p.validate(dict(answer, relations=[relation(refs[k], typ)]))
        with self.assertRaises(ValueError):
            p.validate(dict(answer, relations=[relation(refs["user"])] * 2))

    def test_strict_import_keeps_previous_good_state_and_other_project_out(self):
        p = self.packet()
        first = reply(p)
        self.submit(p, first)
        original = self.a.path.read_bytes()
        p = self.packet()
        ans = reply(p)
        bad = [
            first,
            dict(ans, people=ans["people"][:1]),
            dict(ans, relations=[relation("s998.1")]),
            dict(ans, people=ans["people"] * 2),
        ]
        for field, value in [("label", "X" * 13), ("evidence", ["s2.1"]), ("duty", ""), ("tags", [])]:
            bad.append(dict(ans, people=[dict(ans["people"][0], **{field: value}), ans["people"][1]]))
        for data in bad:
            with self.assertRaises(ValueError):
                self.submit(p, data)
            self.assertEqual(original, self.a.path.read_bytes())
        self.assertEqual(self.o.workflows()["saved"], [])
        self.assertFalse(self.o.seating.path.exists())

    def test_partial_run_preserves_senders_without_disclosing_them_and_survives_restart(self):
        p = self.packet()
        first = reply(p)
        ref = next(ref for ref, m in p.evidence.items() if m["kind"] == "mail")
        first["relations"] = [relation(ref, "notify")]
        self.submit(p, first)
        p = self.packet([MAIN])
        self.assertNotIn("给你支付回执", p.prompt())
        data = self.submit(p, reply(p))
        self.assertEqual(data["records"][MAIN]["relations"][0]["from"], CHILD)
        self.assertEqual(data["records"][MAIN]["relations"][0]["phase"], "recent")
        self.assertIn(CHILD, data["records"])
        office = Office(self.f.dir, self.f.lib, local=self.o.storage)
        people = {t["id"]: t for t in office.snapshot()["threads"]}
        self.assertTrue(people[MAIN]["insight"]["duty"])
        self.assertEqual(people[NOTE]["insight"]["duty"], "")
        self.assertNotEqual(people[MAIN]["labelSource"], "Codex 分析")
        self.assertNotIn("evidence", people[MAIN]["insight"])
        self.assertEqual(office.analysis.records, self.a.records)

    def test_window_shift_preserves_unseen_requests_without_promoting_old_work(self):
        p = self.packet()
        refs = {e["kind"]: ref for ref, e in p.evidence.items() if e["target"] == MAIN}
        first = reply(p)
        first["relations"] = [
            relation(refs["user"]),
            dict(relation(refs["mail"], "notify"), phase="history"),
        ]
        self.submit(p, first)
        for n in range(2):
            samples = {key: [] for key in p.ids}
            samples[MAIN] = [dict(kind="user", text="本周复核发货清单", ts=T + 20 + n, sender=None)]
            newer = self.a.pending = Packet(p.rows, samples)
            self.assertNotIn("给你支付回执", newer.prompt())
            self.assertNotIn("两次扣款", newer.prompt())
            data = self.submit(newer, reply(newer))
            links = data["records"][MAIN]["relations"]
            self.assertEqual([r["phase"] for r in links], ["uncertain", "history"])
            self.assertTrue(all(r["retained"] for r in links))
            self.assertEqual(links[0]["proof"], p.evidence[refs["user"]])
        # If the old proof is actually included again, use the reviewer's current judgement.
        same = self.packet()
        now = reply(same)
        now["relations"] = [relation(refs["user"])]
        current = self.submit(same, now)["records"][MAIN]["relations"]
        self.assertEqual(len(current), 1)
        self.assertNotIn("retained", current[0])
        self.assertEqual(current[0]["phase"], "recent")

    def test_manual_priorities_collisions_and_revert(self):
        choices = Seating(self.o.storage)
        choices.choices = {SUB: dict(label="自定义")}

        def rows():
            data = {
                k: desktop(k, "标题" + str(i)) for i, k in enumerate((MAIN, CHILD, SUB, NOTE, OTHER))
            }
            data[NOTE]["title"] = "【已有组】项目"
            data[OTHER]["label"] = "原名册"
            choices.apply(data)
            self.a.decorate(data)
            return data

        note = dict(
            label="结算",
            tags=["订单"],
            duty="归档",
            recent="复核",
            at=T,
            updated=T,
            evidence=[],
            relations=[],
        )
        self.a.records = {k: note.copy() for k in (MAIN, CHILD, SUB, NOTE, OTHER)}
        group = rows()
        self.assertEqual(
            [group[k]["label"] for k in (MAIN, CHILD, SUB, NOTE, OTHER)],
            ["结算", "结算·2", "自定义", "已有组", "原名册"],
        )
        self.a.enabled = False
        self.assertNotEqual(rows()[MAIN]["label"], "结算")
        self.assertEqual(rows()[MAIN]["insight"]["duty"], "归档")

    def run_now(self, p, confirm=True):
        return self.a.change(
            self.o, dict(action="run", packet=p.token, confirmUsage=confirm, cli="codex.exe")
        )

    def await_state(self, state):
        until = time.monotonic() + 5
        while self.a.job.get("state") != state and time.monotonic() < until:
            time.sleep(0.01)
        self.assertEqual(self.a.job["state"], state, self.a.job)

    @patch("codex_agent_office.analyst.executable", return_value=Path("codex.exe"))
    def test_confirmation_stdin_isolation_and_cli_success(self, _):
        p = self.packet()
        with patch("codex_agent_office.analyst.subprocess.Popen") as proc:
            with self.assertRaises(ValueError):
                self.run_now(p, False)
            proc.assert_not_called()

            def invoke(cmd, **options):
                self.assertNotIn("两次扣款", " ".join(cmd))
                self.assertEqual(cmd[cmd.index("--sandbox") + 1], "read-only")
                self.assertIn("--ephemeral", cmd)
                self.assertNotIn("resume", cmd)
                self.assertNotIn("--trust", cmd)
                self.assertIn("--ignore-user-config", cmd)
                self.assertIn("--no-subagents", cmd)
                off = {cmd[i + 1] for i, flag in enumerate(cmd) if flag == "--disable"}
                self.assertTrue(
                    {"shell_tool", "apps", "hooks", "view_image", "image_generation", "goals"} <= off
                )
                self.assertFalse(options.get("shell"))
                self.assertNotEqual(Path(options["cwd"]), self.o.dir.root)
                schema = json.loads(
                    Path(cmd[cmd.index("--output-schema") + 1]).read_text(encoding="utf8")
                )
                self.assertFalse(schema["additionalProperties"])
                self.assertEqual(set(schema["required"]), {"people", "relations", "packet"})
                Path(cmd[cmd.index("--output-last-message") + 1]).write_text(
                    json.dumps(reply(p)), encoding="utf8"
                )
                m = MagicMock(returncode=0)

                def answer(payload, timeout):
                    self.assertEqual(payload, p.prompt().encode())
                    return None, b""

                m.communicate.side_effect = answer
                return m

            proc.side_effect = invoke
            self.run_now(p)
            self.await_state("done")
            proc.assert_called_once()
            self.assertEqual(self.a.records[MAIN]["method"], "cli")
            with self.assertRaises(ValueError):
                self.run_now(p)
            proc.assert_called_once()

    @patch("codex_agent_office.analyst.executable", return_value=Path("codex.exe"))
    def test_cancel_does_not_commit_or_allow_duplicate_job(self, _):
        p = self.packet()
        entered, complete = threading.Event(), threading.Event()

        def delayed(*args):
            entered.set()
            complete.wait(3)
            return reply(p)

        with patch.object(self.a, "invoke", side_effect=delayed) as calls:
            self.run_now(p)
            self.assertTrue(entered.wait(2))
            try:
                with self.assertRaises(ValueError):
                    self.run_now(p)
                self.a.cancel()
            finally:
                complete.set()
            self.await_state("cancelled")
            calls.assert_called_once()
            self.assertFalse(self.a.path.exists())

    @patch("codex_agent_office.analyst.executable", return_value=Path("codex.exe"))
    def test_denial_timeout_and_invalid_reply_never_reveal_logs_or_overwrite(self, _):
        p = self.packet()
        self.submit(p, reply(p))
        before = self.a.path.read_bytes()
        for fail in [
            b"quota customer private text",
            b"unexpected argument private text",
            b"private text",
            None,
        ]:
            p = self.packet()
            with patch("codex_agent_office.analyst.subprocess.Popen") as start:
                proc = start.return_value
                proc.returncode = 1
                if fail:
                    proc.communicate.return_value = (None, fail)
                else:
                    proc.communicate.side_effect = [
                        subprocess.TimeoutExpired("private text", 2),
                        (None, b""),
                    ]
                self.run_now(p)
                self.await_state("failed")
                self.assertNotIn("private text", self.a.job["error"])
                if not fail:
                    proc.kill.assert_called_once()
            self.assertEqual(before, self.a.path.read_bytes())
        p = self.packet()
        with patch.object(self.a, "invoke", return_value={}):
            self.run_now(p)
            self.await_state("failed")
        self.assertEqual(before, self.a.path.read_bytes())

    def test_batches_cover_every_seat_once_and_reject_cross_chunk(self):
        rows = {str(i): desktop(str(i), "订单 · 核查" + str(i)) for i in range(75)}
        samples = {tid: [dict(ts=T, kind="user", text="梳理订单", sender=None)] for tid in rows}
        p = Packet(rows, samples)
        groups = list(p.groups())
        self.assertGreater(len(groups), 1)
        self.assertEqual(sum(groups, []), list(p.entries))
        batch = groups[0]
        self.assertNotIn('"id":"' + groups[-1][-1] + '"', p.prompt(batch))
        with self.assertRaises(ValueError):
            p.validate(reply(p), batch)

    def test_clear_requires_current_revision(self):
        p = self.packet()
        result = self.submit(p, reply(p))
        self.a.change(self.o, dict(action="labels", revision=result["revision"], enabled=False))
        with self.assertRaises(ValueError):
            self.a.change(self.o, dict(action="clear", revision=result["revision"]))
        self.assertTrue(self.a.records)
        self.a.change(self.o, dict(action="clear", revision=self.a.revision))
        self.assertFalse(self.a.records)
        self.assertNotIn("insight", self.o.snapshot()["threads"][0])


class AnalysisHttp(unittest.TestCase):
    def test_only_real_project_same_origin_and_existing_ids(self):
        fixture = native.StandaloneTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.log(MAIN)
        fixture.server.catalog.change("add", str(fixture.folder))
        fixture.serve()
        url = f"/p/{fixture.key}/api/analysis"
        with patch("codex_agent_office.analyst.executable", return_value=None):
            fixture.request("/p/demo/api/analysis", code=403)
            fixture.request("/p/inbox/api/analysis", code=403)
            fixture.request("/api/analysis", code=404)
            fixture.request(url, dict(action="preview", ids=[MAIN]), local=False, code=403)
            fixture.request(url, dict(action="preview", ids=[OTHER]), code=400)
            view = fixture.request(url, dict(action="preview", ids=[MAIN]))
            self.assertIn("正在读取示例", view["text"])
            self.assertNotIn("NEVER COPY", view["text"])
            fixture.request(url, dict(action="run", packet=view["packet"], confirmUsage=True), code=400)
            p = fixture.server.workspace(fixture.key).analysis.pending
            fixture.request(url, dict(action="import", packet=p.token, text="invalid"), code=400)
            fixture.request(url, dict(action="import", packet=p.token, text=json.dumps(reply(p))))
            result = fixture.request(url)
            self.assertEqual(result["records"][MAIN]["label"], "订单结算")
            self.assertEqual(result["cli"], "")
            self.assertFalse(list(fixture.folder.iterdir()))
