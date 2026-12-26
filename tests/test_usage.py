"""Usage and onboarding use separate temporary project, cache and Codex directories."""

import json
import os
import sqlite3
import time
import unittest
from contextlib import closing
from datetime import datetime

import test_office as fixture
from test_office import MAIN, CHILD, NOTE, NEW, event, item
from codex_agent_office.meter import Meter, collect, connect, cursor, index_file, price, start_at
from codex_agent_office.office import Office
from codex_agent_office.project import Directory
from codex_agent_office.seating import PENDING


def reading(ts, total, n=10200, cached=8000, writes=0, model=None):
    rate = dict(
        limit_id="codex",
        primary=dict(used_percent=8, window_minutes=10080, resets_at=ts + 9000),
        credits={"balance": "hidden"},
        plan_type="hidden",
    )
    info = dict(
        total_token_usage=dict(total_tokens=total),
        last_token_usage=dict(
            input_tokens=n - 200,
            cached_input_tokens=cached,
            cache_write_input_tokens=writes,
            output_tokens=200,
            reasoning_output_tokens=60,
            total_tokens=n,
        ),
    )
    return event(ts, "token_count", info=info, rate_limits=rate)


def context(ts, model):
    return (
        json.dumps(
            {"type": "turn_context", "timestamp": ts, "payload": {"model": model}},
            separators=(",", ":"),
        )
        + "\n"
    ).encode()


class UsageTests(unittest.TestCase):
    setUp = fixture.ProjectFixture.setUp
    insert = fixture.ProjectFixture.insert

    def data(self, raw):
        self.rollout.write_bytes(raw)
        row = self.dir.read()[MAIN]
        row.update(model="gpt-6.3-astra", status="active")
        return row

    def test_price_uses_uncached_cached_and_output_once(self):
        t = int(time.time()) - 5
        row = self.data(reading(t, 10200, writes=100))
        result = Meter(self.root).query([row], "1h")
        stats = result["items"][MAIN]["scope"]
        self.assertEqual(
            (stats["fresh"], stats["cached"], stats["writes"], stats["output"]), (1900, 8000, 100, 200)
        )
        self.assertAlmostEqual(stats["cost"], 0.66)
        self.assertIsNone(price("unknown", 1, 2, 3))
        self.assertNotIn("hidden", json.dumps(result))
        self.assertEqual(result["quota"]["windows"][0]["used"], 8)

    def test_fork_baseline_duplicate_snapshot_and_model_change(self):
        t = 1798234500
        row = self.data(
            reading(t, 2000000000 + 10200)
            + reading(t + 1, 2000000000 + 10200)
            + context(t + 2, "gpt-6.2-sol")
            + reading(t + 3, 2000000000 + 20400)
        )
        with closing(connect(self.root / "use.db")) as db:
            index_file(db, row, chunk=512)
            index_file(db, row)
            self.assertEqual(cursor(db, MAIN)["base"], 2000000000)
            r = collect(db, [row], "all", t + 10)["items"][MAIN]
            self.assertEqual(r["scope"]["requests"], 2)
            self.assertEqual(r["scope"]["tokens"], 20400)
            self.assertAlmostEqual(r["scope"]["cost"], 0.68 + 0.17)
            self.assertEqual(len(r["scope"]["models"]), 2)

    def test_partial_tail_resume_reset_and_truncation(self):
        t = 1798234500
        last = reading(t + 4, 20400)
        row = self.data(reading(t, 10200) + last[:-3])
        with closing(connect(self.root / "use.db")) as db:
            index_file(db, row)
            self.assertFalse(cursor(db, MAIN)["complete"])
            so_far = collect(db, [row], "1h", t + 1)
            self.assertEqual(so_far["items"][MAIN]["scope"]["requests"], 1)
            self.assertEqual(so_far["cost"], 0.68)
            with self.rollout.open("ab") as f:
                f.write(last[-3:] + reading(t + 7, 10200))
            index_file(db, row)
            self.assertEqual(cursor(db, MAIN)["resets"], 1)
            self.assertEqual(collect(db, [row], "all", t + 10)["items"][MAIN]["scope"]["requests"], 3)
            self.rollout.write_bytes(reading(t + 8, 10200))
            index_file(db, row)
            self.assertEqual(cursor(db, MAIN)["own"], 10200)
            self.assertEqual(collect(db, [row], "all", t + 10)["items"][MAIN]["scope"]["requests"], 1)

    def test_no_pricing_when_missing_breakdown_or_rate(self):
        t = 1798234500
        row = self.data(
            event(
                t,
                "token_count",
                info=dict(
                    total_token_usage=dict(total_tokens=10000),
                    last_token_usage=dict(total_tokens=10000),
                ),
            )
            + context(t + 1, "future-model")
            + reading(t + 2, 20200)
        )
        with closing(connect(self.root / "use.db")) as db:
            index_file(db, row)
            r = collect(db, [row], "all", t + 10)["items"][MAIN]
            self.assertEqual(r["scope"]["priced"], 0)
            self.assertEqual(r["scope"]["tokens"], 20200)
            self.assertFalse(r["review"])

    def test_window_start_and_unavailable_history(self):
        now = datetime(2026, 12, 26, 0, 5).timestamp()
        self.assertEqual(start_at("today", now), now - 300)
        row = self.data(reading(now - 450, 10200) + reading(now - 280, 20400))
        child = dict(self.dir.read()[CHILD], _counter=91234567, status="idle")
        with closing(connect(self.root / "use.db")) as db:
            index_file(db, row)
            r = collect(db, [row, child], "today", now)
            self.assertEqual(r["items"][CHILD]["source"], "index")
            self.assertEqual(r["items"][CHILD]["raw"], 91234567)
            self.assertEqual(r["items"][MAIN]["scope"]["requests"], 1)
            self.assertEqual(r["cost"], 0.68)

    def test_continuous_consumption_needs_recent_evidence(self):
        now = 1798234500
        calls = b"".join(reading(now - 1700 + i * 100, 10200 * (i + 1)) for i in range(17))
        row = self.data(
            item(now - 2000, "AgentMessage", text="以前交了 [图](图.png)", phase="final_answer") + calls
        )
        with closing(connect(self.root / "use.db")) as db:

            def result():
                index_file(db, row)
                return collect(db, [row], "all", now)["items"][MAIN]

            r = result()
            self.assertEqual(r["review"], "check")
            self.assertEqual(r["scope"]["replies"], 1)
            self.assertEqual(r["watch"]["replies"], 0)
            row["status"] = "idle"
            self.assertEqual(result()["review"], "")
            row["status"] = "active"
            with self.rollout.open("ab") as f:
                f.write(item(now - 80, "FileChange", status="failed", changes={"fail.md": {}}))
            self.assertEqual(result()["review"], "check")
            with self.rollout.open("ab") as f:
                f.write(
                    item(now - 76, "FileChange", changes={"x.md": {}})
                    + item(now - 75, "FileChange", changes={"x.md": {}})
                )
            self.assertEqual(result()["watch"]["edits"], 1)
            self.assertEqual(result()["review"], "working")
            with self.rollout.open("ab") as f:
                f.write(item(now - 50, "AgentMessage", text="已完成 [演示](film.mp4)"))
            self.assertEqual(result()["review"], "")
            self.assertEqual(result()["watch"]["shares"], 1)

    def test_short_burst_or_old_requests_are_not_continuous(self):
        now = 1798234500
        for age in (65, 1600):
            row = self.data(b"".join(reading(now - age + i, 10200 * (i + 1)) for i in range(25)))
            with closing(connect(self.root / str(age))) as db:
                index_file(db, row)
                self.assertFalse(collect(db, [row], "30m", now)["items"][MAIN]["review"])

    def test_review_past_run_keeps_file_changes_and_followup(self):
        now = int(time.time())
        first = now - 3200
        events = [
            context(first - 5, "gpt-6.3-astra"),
            item(first - 2, "FileChange", changes={"旧稿.md": {}}),
        ]
        for i in range(17):
            events.append(reading(first + i * 100, 10200 * (i + 1)))
            if i in (6, 8):
                events.append(item(first + i * 100 + 2, "FileChange", changes={"图.png": {}}))
        events.append(
            item(now - 1000, "AgentMessage", phase="final_answer", text="后续 [视频](film.mp4)")
        )
        self.data(b"".join(events))
        result = self.office.usage("1h")["items"][MAIN]
        span = result["interval"]
        self.assertEqual(span["first"], first)
        self.assertEqual(span["followed"], now - 1000)
        self.assertEqual(span["requests"], 17)
        self.assertEqual(span["edits"], 1)
        self.assertFalse(result["review"])
        self.assertIsNone(self.office.usage("30m")["items"][MAIN]["interval"])
        proof = self.office.proofs(MAIN, "1h", span)
        self.assertEqual([f["name"] for f in proof["assets"]], ["图.png"])
        self.assertTrue(all(first <= e["ts"] <= span["last"] for e in proof["events"]))

    def test_idle_time_or_delivery_splits_historical_run(self):
        now = int(time.time())
        for mid, idle in ((b"", 700), (item(now - 1680, "AgentMessage", text="[图](图.png)"), 0)):
            first = b"".join(reading(now - 2500 - idle + i * 100, 10200 * (i + 1)) for i in range(9))
            second = b"".join(reading(now - 1600 + i * 100, 10200 * (i + 10)) for i in range(8))
            row = self.data(first + mid + second)
            with closing(connect(self.root / str(idle))) as db:
                index_file(db, row)
                r = collect(db, [row], "1h", now)["items"][MAIN]
                self.assertEqual(r["scope"]["requests"], 17)
                self.assertIsNone(r["interval"])

    def test_new_session_in_subfolder_auto_arrival_and_seat_persistence(self):
        before = self.office.snapshot()
        sub = self.root / "Tools"
        with closing(sqlite3.connect(self.state)) as db:
            self.insert(db, NEW, cwd=sub)
            db.commit()
        after = self.office.snapshot(True)
        self.assertGreater(after["seq"], before["seq"])
        self.assertEqual(self.office.rows[NEW]["zone"], PENDING)
        self.office.seating.save(
            self.office.rows[NEW], dict(zone="新分区", name="工具组", label="工具", rank=1)
        )
        again = Office(Directory(self.root, self.home, self.docs), self.lib, local=self.office.storage)
        again.snapshot()
        self.assertEqual(again.rows[NEW]["name"], "工具组")
        self.assertEqual(again.rows[NEW]["zone"], "新分区")
        again.seating.save(again.rows[NEW], {})
        again.snapshot(True)
        self.assertEqual(again.rows[NEW]["zone"], PENDING)
        self.assertEqual(again.rows[CHILD]["parent"], MAIN)
        self.assertEqual(again.rows[NOTE]["parent"], MAIN)

    def test_group_moves_with_children_without_rewriting_codex(self):
        self.office.snapshot()
        self.office.seating.save(self.office.rows[MAIN], dict(zone="实机", label="主组"))
        self.office.seating.save(self.office.rows[CHILD], dict(zone="擅自变组", name="子组"))
        self.office.snapshot(True)
        self.assertEqual(self.office.rows[CHILD]["zone"], "实机")
        self.assertEqual(self.office.rows[NOTE]["zone"], "实机")
        self.assertEqual(self.dir.read()[CHILD]["name"], "UI美术")
        self.assertEqual(self.office.rows[CHILD]["name"], "子组")

    def test_proofs_do_not_include_old_files_or_commands(self):
        t = int(time.time())
        self.data(
            item(t - 4000, "AgentMessage", text="旧交付 [文稿](旧稿.md)")
            + item(t - 100, "CommandExecution", command="sensitive-argument")
            + item(t - 60, "FileChange", changes={"图.png": {}})
            + item(t - 30, "AgentMessage", text="新交付 [短片](film.mp4)", phase="final_answer")
            + event(t - 27, "task_complete", last_agent_message="新交付 [短片](film.mp4)")
        )
        self.office.usage("1h")
        pr = self.office.proofs(MAIN, "1h")
        self.assertEqual(len(pr["events"]), 2)
        self.assertEqual({a["name"] for a in pr["assets"]}, {"图.png", "film.mp4"})
        self.assertNotIn("sensitive-argument", json.dumps(pr))

    def test_unfinished_backfill_excludes_partial_records_and_retries(self):
        t = 1798234500
        row = self.data(reading(t, 10200))
        with closing(connect(self.root / "use.db")) as db:
            index_file(db, row)
            initial = cursor(db, MAIN)
            initial["complete"] = False
            db.execute("UPDATE cursors SET state=? WHERE tid=?", (json.dumps(initial), MAIN))
            partial = collect(db, [row], "all", t + 10)
            self.assertEqual(partial["items"][MAIN]["source"], "indexing")
            self.assertEqual(partial["cost"], 0)
            self.assertEqual(partial["items"][MAIN]["scope"]["requests"], 0)
            index_file(db, row)
            result = collect(db, [row], "all", t + 10, {MAIN})
            self.assertEqual(result["cost"], 0.68)
            self.assertEqual(result["items"][MAIN]["source"], "saved")

    def test_dated_report_and_nearby_file_do_not_become_authored_edits(self):
        t = int(time.time())
        calls = b"".join(reading(t - 1690 + i * 100, 10200 * (i + 1)) for i in range(17))
        self.data(
            event(t - 1710, "task_started", turn_id="a")
            + context(t - 1700, "gpt-6.3-astra")
            + calls
            + item(t - 55, "ImageView", path="图.png")
        )
        old = t - 2000
        os.utime(self.root / "旧稿.md", (old, old))
        path = self.docs / "总控.md"
        path.write_text(
            "【停工回报】总控｜进行中｜[片段](../film.mp4) [旧的](../旧稿.md)｜待看｜总控",
            encoding="utf8",
        )
        flagged = self.office.usage("30m")["items"][MAIN]
        self.assertEqual(flagged["review"], "reported")
        self.assertEqual(flagged["linked"], 1)
        self.assertEqual(flagged["watch"]["edits"], 0)
        proof = self.office.proofs(MAIN, "30m")
        self.assertEqual(
            [(f["name"], f["source"]) for f in proof["related"] if f["source"] == "回报关联"],
            [("film.mp4", "回报关联")],
        )
        self.assertTrue(any(f["source"] == "查看过的图片" for f in proof["related"]))
        self.assertFalse(proof["events"])
        os.utime(path, (old, old))
        self.assertEqual(self.office.usage("30m")["items"][MAIN]["review"], "check")

    def test_new_child_edge_outranks_workspace_and_no_fake_empty_title_ids(self):
        with closing(sqlite3.connect(self.state)) as db:
            self.insert(db, NEW, cwd=self.root / "Tools")
            self.insert(db, str(fixture.UUID(int=4000)), cwd=self.root.parent / "项目副本")
            db.execute("INSERT INTO thread_spawn_edges VALUES (?,?)", (CHILD, NEW))
            db.commit()
        self.office.snapshot(True)
        self.assertEqual(self.office.rows[NEW]["parent"], CHILD)
        self.assertEqual(self.office.rows[NEW]["kind"], "agent")
        self.assertTrue(self.office.rows[NEW]["name"].endswith(NEW[-6:]))
        self.assertNotIn(str(fixture.UUID(int=4000)), self.office.rows)

    def test_reservation_does_not_create_threads_or_consume_usage(self):
        before = self.office.snapshot()
        seats = self.office.seating
        slot = seats.reserve(dict(name="声音制作", zone="影音", rank=1))
        other = seats.reserve(dict(name="声音制作", zone="影音", rank=2))
        self.assertEqual(self.office.snapshot(True)["threads"], before["threads"])
        self.assertNotIn(slot, self.office.usage("1h")["items"])
        with closing(sqlite3.connect(self.state)) as db:
            self.insert(db, NEW)
            db.commit()
        again = Office(self.dir, self.lib, local=self.office.storage)
        again.snapshot()
        self.assertEqual(again.rows[NEW]["zone"], PENDING)
        seat = again.seating
        fields = dict(seat.plans[slot], plan=slot)
        with self.assertRaises(ValueError):
            seat.save(again.rows[CHILD], fields)
        seat.save(again.rows[NEW], fields)
        again.snapshot(True)
        self.assertEqual(again.rows[NEW]["name"], "声音制作")
        self.assertEqual(again.rows[NEW]["rank"], 1)
        self.assertEqual(list(again.seating.plans), [other])
        with self.assertRaises(ValueError):
            seat.save(again.rows[MAIN], fields)
        seat.release(other)
        final = Office(self.dir, self.lib, local=self.office.storage).snapshot()
        self.assertFalse(final["plans"])
        self.assertEqual(self.dir.read()[NEW]["zone"], PENDING)


if __name__ == "__main__":
    unittest.main()
