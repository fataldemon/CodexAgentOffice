"""Local usage evidence for this project. No account identifiers, prompts or tool payloads are cached."""

import json
import hashlib
import re
import sqlite3
import time
from collections import Counter, defaultdict
from contextlib import closing
from datetime import datetime
from threading import Lock, Thread

from .project import stamp
from .streams import to_ts, visible_text, item_event, clean

# Standard-speed equivalent only. No conversion to billed charges or allowance percentages.
REFERENCE = "https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business"
RATE_DATE = "2026-12-26"
RATES = {
    "gpt-6.3-astra": (200, 10, 1000),
    "gpt-6.2-astra": (200, 10, 1000),
    "gpt-6-astra": (250, 25, 1250),
    "gpt-6.2-sol": (50, 2.5, 250),
    "gpt-6.1-sol": (50, 2.5, 250),
    "gpt-6.1-terra": (25, 1.25, 125),
    "gpt-6-sol": (50, 5, 250),
    "gpt-6-luna": (2.5, 0.25, 12.5),
    "gpt-5.6-sol": (125, 12.5, 750),
    "gpt-5.6-terra": (50, 5, 300),
    "gpt-5.6-luna": (5, 0.5, 30),
    "gpt-5.3-codex": (43.75, 4.375, 350),
    "gpt-5.2": (43.75, 4.375, 350),
}
WINDOWS = {"30m": 1800, "1h": 3600, "5h": 18000, "today": 0, "24h": 86400, "7d": 604800, "all": 0}
SCHEMA = """
CREATE TABLE IF NOT EXISTS cursors(tid TEXT PRIMARY KEY, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS records(
 tid TEXT NOT NULL, pos INTEGER NOT NULL, ts REAL NOT NULL, tag TEXT NOT NULL,
 ref TEXT NOT NULL, model TEXT, fresh INTEGER, cached INTEGER, writes INTEGER, output INTEGER,
 total INTEGER, cost REAL, PRIMARY KEY(tid,pos,tag,ref)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS by_time ON records(ts);
"""
LINK = re.compile(
    r"!?\[[^\]\n]{0,165}\]\((?:<)?(?:[a-zA-Z]:[/\\]|/[a-zA-Z]:/|file:///|sandbox:|\.\.?/|[^):\n]{1,190}\.[A-Za-z0-9]{1,8}[#)])"
)
RELEVANT = re.compile(
    rb'"type"\s*:\s*"(token_count|turn_context|task_started|turn_started|item_completed|task_complete|agent_message|turn_aborted|task_failed)"'
)
OUTCOMES = re.compile(
    rb'"type"\s*:\s*"(?:AgentMessage|FileChange|ImageGeneration|agentMessage|fileChange|imageGeneration)"'
)
FAILED = re.compile(rb'"status"\s*:\s*"(?:failed|error|declined)"')


def price(model, fresh, cached, output):
    rates = RATES.get(model)
    return (fresh * rates[0] + cached * rates[1] + output * rates[2]) / 1_000_000 if rates else None


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:20]


def usable(obj):
    return isinstance(obj, int) and not isinstance(obj, bool) and obj >= 0


def quota_snapshot(limits, ts):
    if not isinstance(limits, dict) or limits.get("limit_id") not in (None, "codex"):
        return None
    windows = []
    for k in ("primary", "secondary"):
        w = limits.get(k) or {}
        if isinstance(w.get("used_percent"), (int, float)) and w.get("window_minutes"):
            windows.append(
                dict(used=w["used_percent"], minutes=w["window_minutes"], reset=w.get("resets_at"))
            )
    return dict(ts=ts, windows=windows) if windows else None


def split_counts(last):
    """Input includes cached tokens. Output already includes reasoning where applicable."""
    inp = last.get("input_tokens")
    cached = last.get("cached_input_tokens")
    writes = last.get("cache_write_input_tokens") or 0
    out = last.get("output_tokens")
    if not all(usable(x) for x in (inp, cached, writes, out)) or inp < cached + writes:
        return None
    if inp + out != last["total_tokens"]:
        return None
    return inp - cached - writes, cached, writes, out


class Parser:
    def __init__(self, tid, state):
        self.tid = tid
        self.s = state
        self.rows = []
        self.pos = 0
        self.ts = 0

    def emit(self, tag, ref="", model=None, inputs=None, total=None, cost=None):
        self.rows.append(
            (self.tid, self.pos, self.ts, tag, ref, model, *(inputs or (None,) * 4), total, cost)
        )

    def usage(self, p):
        limits = quota_snapshot(p.get("rate_limits"), self.ts)
        if limits:
            self.s["quota"] = limits
        info = p.get("info") or {}
        last = info.get("last_token_usage") or {}
        total = (info.get("total_token_usage") or {}).get("total_tokens")
        n = last.get("total_tokens")
        if not usable(total):
            return
        prev = self.s.get("prev")
        if prev == total:
            return
        self.s["prev"] = total
        if prev is not None and total < prev:
            self.s["resets"] = self.s.get("resets", 0) + 1
        if not usable(n) or not n or n > total:
            if total:
                self.emit("gap")
            return
        # A new thread may start with a very large inherited counter. Only debit the
        # latest individual request, never the first reported cumulative total.
        if prev is None:
            self.s["base"] = total - n
        elif total > prev and total - prev != n:
            self.emit("gap")
            if total - prev < n:
                return
        model = self.s.get("model") or self.s["default"]
        inputs = split_counts(last)
        cost = price(model, inputs[0], inputs[1], inputs[3]) if inputs else None
        self.emit("call", model=model, inputs=inputs, total=n, cost=cost)
        self.s["calls"] = self.s.get("calls", 0) + 1
        self.s["own"] = self.s.get("own", 0) + n

    def message(self, text, final):
        if not text or text.startswith("::browser-complete{"):
            return
        key = digest(text)
        if final and key != self.s.get("final"):
            self.emit("reply", key)
            self.s["final"] = key
        if LINK.search(text) and key != self.s.get("shared"):
            self.emit("share", key)
            self.s["shared"] = key

    def read(self, b, pos):
        head = b[:220]
        typ = RELEVANT.search(head)
        if not typ or not b.startswith(b"{"):
            return
        kind = typ[1]
        if kind == b"item_completed" and not OUTCOMES.search(b[:700]):
            if not FAILED.search(b[:1500]) and not FAILED.search(b[-450:]):
                return
        if len(b) > 3_000_000:
            return
        try:
            rec = json.loads(b)
            p = rec["payload"]
            if rec["type"] not in ("event_msg", "turn_context") or p.get("thread_id") not in (
                None,
                self.tid,
            ):
                return
            self.pos = pos
            self.ts = to_ts(rec.get("timestamp"))
            if not self.ts:
                return
            if rec["type"] == "turn_context":
                if p.get("model"):
                    self.s["model"] = p["model"]
                return
            if p["type"] == "token_count":
                self.usage(p)
            elif p["type"] in ("task_started", "turn_started"):
                self.s["final"] = self.s["shared"] = ""
            elif p["type"] == "task_complete":
                self.message((p.get("last_agent_message") or "").strip(), True)
            elif p["type"] == "agent_message":
                self.message(visible_text(p), p.get("phase") in ("final", "final_answer"))
            elif p["type"] == "item_completed":
                it = p.get("item") or {}
                t = it.get("type", "").lower()
                if it.get("status") in ("failed", "error", "declined"):
                    self.emit("error")
                elif t == "filechange":
                    files = it.get("changes") or {}
                    if not isinstance(files, dict):
                        files = [c.get("path") for c in files if isinstance(c, dict)]
                    for name in set(files):
                        if isinstance(name, str) and name:
                            normalized = name.replace("\\", "/").casefold()
                            flag = "report" if "/专项回报/" in normalized else "edit"
                            self.emit(flag, digest(normalized))
                elif t == "agentmessage":
                    self.message(visible_text(it), it.get("phase") in ("final_answer", "final"))
                elif t == "imagegeneration" and it.get("status") in (
                    "completed",
                    "success",
                    "succeeded",
                ):
                    self.emit("image")
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
            self.s["skipped"] = self.s.get("skipped", 0) + 1


def cursor(db, tid):
    row = db.execute("SELECT state FROM cursors WHERE tid=?", (tid,)).fetchone()
    return json.loads(row[0]) if row else {}


def write_cursor(db, parser):
    with db:
        db.executemany("INSERT OR IGNORE INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", parser.rows)
        db.execute("INSERT OR REPLACE INTO cursors VALUES (?,?)", (parser.tid, json.dumps(parser.s)))
    parser.rows.clear()


def index_file(db, row, chunk=12 * 1024 * 1024):
    """Persist the byte offset and derived records in the same transaction."""
    p = row["_file"]
    tid = row["id"]
    if not p or not p.is_file():
        return
    stat = p.stat()
    identity = digest(str(p) + "|" + str(stat.st_ino))
    saved = cursor(db, tid)
    if (
        saved.get("key") != identity
        or stat.st_size < saved["offset"]
        or (stat.st_size == saved["offset"] and stat.st_mtime_ns != saved["mtime"])
    ):
        with db:
            db.execute("DELETE FROM records WHERE tid=?", (tid,))
            db.execute("DELETE FROM cursors WHERE tid=?", (tid,))
        saved = {"key": identity, "offset": 0, "default": row.get("model") or ""}
    if stat.st_size == saved["offset"] and saved.get("complete"):
        return
    saved["mtime"] = stat.st_mtime_ns
    saved["complete"] = False
    saved.pop("trailing", None)
    saved["size"] = stat.st_size
    parser = Parser(tid, saved)
    offset = checkpoint = saved["offset"]
    with p.open("rb", buffering=1024 * 512) as f:
        f.seek(offset)
        while offset < stat.st_size:
            line = f.readline(4 * 1024 * 1024)
            if not line:
                break
            next_pos = offset + len(line)
            if not line.endswith(b"\n"):
                while len(line) == 4 * 1024 * 1024 and not line.endswith(b"\n"):
                    line = f.readline(4 * 1024 * 1024)
                    next_pos += len(line)
                if not line.endswith(b"\n"):
                    saved["trailing"] = True
                    break
            elif b'"event_msg"' in line[:130] or b'"turn_context"' in line[:130]:
                parser.read(line, offset)
            offset = next_pos
            if offset - checkpoint >= chunk:
                saved["offset"] = checkpoint = offset
                write_cursor(db, parser)
                time.sleep(0.012)
        saved["offset"] = offset
        saved["complete"] = offset >= stat.st_size
        write_cursor(db, parser)


def connect(path):
    path.parent.mkdir(exist_ok=True, parents=True)
    db = sqlite3.connect(path, timeout=4)
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(SCHEMA)
    return db


def index_all(rows, path, progress=False):
    unavailable = set()
    with closing(connect(path)) as db:
        for r in sorted(rows, key=lambda r: stamp(r["_file"])[1] if r["_file"] else 0):
            try:
                index_file(db, r)
                if progress:
                    info = cursor(db, r["id"])
                    print(
                        r["name"],
                        info.get("calls", "—"),
                        info.get("base", "—"),
                        info.get("own", "—"),
                        info.get("skipped", 0),
                        flush=True,
                    )
            except (OSError, sqlite3.Error) as exc:
                unavailable.add(r["id"])
                if progress:
                    print(type(exc).__name__, r["name"], flush=True)
    return unavailable


def start_at(window, now):
    if window == "today":
        return (
            datetime.fromtimestamp(now).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        )
    return now - WINDOWS[window] if WINDOWS[window] else 0


def stats():
    return dict(
        cost=0.0,
        requests=0,
        priced=0,
        tokens=0,
        fresh=0,
        cached=0,
        writes=0,
        output=0,
        replies=0,
        shares=0,
        edits=0,
        reports=0,
        images=0,
        errors=0,
        gaps=0,
        first=0,
        last=0,
        lastProof=0,
        spark=[0.0] * 12,
        models={},
    )


TAG_KEYS = {
    "reply": "replies",
    "share": "shares",
    "image": "images",
    "report": "reports",
    "edit": "edits",
    "error": "errors",
    "gap": "gaps",
}


def add_call(b, ts, model, amount, cost, counts, slot):
    b["requests"] += 1
    b["tokens"] += amount
    b["first"] = min(b["first"] or ts, ts)
    b["last"] = max(b["last"], ts)
    b["models"][model] = b["models"].get(model, 0) + 1
    if cost is not None:
        b["cost"] += cost
        b["spark"][slot] += cost
        b["priced"] += 1
    if counts[0] is not None:
        for k, v in zip(("fresh", "cached", "writes", "output"), counts):
            b[k] += v


def review(watch, now, active):
    """Review a continuously busy 30 minutes, never infer the value of the work."""
    if not active or watch["requests"] < 10 or watch["cost"] < 10 or watch["gaps"]:
        return ""
    if watch["last"] < now - 300 or watch["last"] - watch["first"] < 1200:
        return ""
    if not all(watch["bins"]) or watch["shares"] or watch["images"] or watch["replies"]:
        return ""
    return "working" if watch["edits"] or watch["reports"] else "check"


class Intervals:
    """Highest-cost sustained run between visible deliveries in the selected period."""

    def __init__(self):
        self.active = None
        self.best = None

    def finish(self):
        run = self.active
        self.active = None
        if not run or run["last"] - run["first"] < 1200 or run["requests"] < 10 or run["cost"] < 10:
            return
        if not self.best or self.best["cost"] < run["cost"]:
            self.best = dict(
                run, edits=len(run["edits"]), reports=len(run["reports"]), cost=round(run["cost"], 7)
            )

    def add(self, ts, tag, ref, cost):
        if tag in ("reply", "share", "image", "gap"):
            self.finish()
            if self.best and not self.best["followed"] and tag != "gap":
                self.best["followed"] = ts
            return
        if self.active and ts - self.active["last"] > 600:
            self.finish()
        if tag == "call":
            if not self.active:
                self.active = dict(
                    first=ts,
                    last=ts,
                    requests=0,
                    priced=0,
                    cost=0.0,
                    edits=set(),
                    reports=set(),
                    errors=0,
                    followed=0,
                )
            self.active["last"] = ts
            self.active["through"] = ts
            self.active["requests"] += 1
            if cost is not None:
                self.active["priced"] += 1
                self.active["cost"] += cost
        elif self.active and tag in ("edit", "report"):
            self.active["through"] = ts
            self.active[TAG_KEYS[tag]].add(ref)
        elif self.active and tag == "error":
            self.active["through"] = ts
            self.active["errors"] += 1


def collect(db, rows, window, now, unavailable=()):
    start = start_at(window, now)
    recent = now - 1800
    seen = {r["id"]: r for r in rows}
    results = {}
    limits = None
    states = {k: json.loads(raw) for k, raw in db.execute("SELECT tid,state FROM cursors") if k in seen}
    for key, row in seen.items():
        state = states.get(key, {})
        quota = state.get("quota")
        if quota and (not limits or quota["ts"] > limits["ts"]):
            limits = quota
        count = row.get("_counter")
        exists = bool(row.get("_file") and row["_file"].is_file())
        if state and not state.get("complete") and not (state.get("trailing") and state.get("calls")):
            src = "indexing"
        elif state.get("calls"):
            src = "events" if exists and key not in unavailable else "saved"
        elif exists and not state:
            src = "indexing"
        else:
            src = "index" if count else "empty"
        results[key] = dict(
            id=key,
            source=src,
            raw=count,
            base=state.get("base", 0),
            resets=state.get("resets", 0),
            skipped=state.get("skipped", 0),
            scope=stats(),
            watch=dict(**stats(), bins=[0, 0, 0]),
        )
    if not start:
        start = (
            db.execute(
                "SELECT min(ts) FROM records WHERE tid IN (" + ",".join("?" for _ in seen) + ")",
                list(seen),
            ).fetchone()[0]
            or now
        )
    widths = (max(1, (now - start) / 12), 150)
    touched = defaultdict(set)
    intervals = defaultdict(Intervals)
    sql = """SELECT tid,ts,tag,ref,model,fresh,cached,writes,output,total,cost FROM records
           WHERE ts>=? AND ts<=? ORDER BY ts, pos"""
    for tid, ts, tag, ref, model, fresh, cached, writes, out, total, cost in db.execute(
        sql, (min(start, recent), now)
    ):
        r = results.get(tid)
        if not r or r["source"] == "indexing":
            continue
        if ts >= start:
            intervals[tid].add(ts, tag, ref, cost)
        for i, (slot, since) in enumerate((("scope", start), ("watch", recent))):
            if ts < since:
                continue
            b = r[slot]
            if tag == "call":
                bucket = min(11, int((ts - since) / widths[i]))
                add_call(b, ts, model, total, cost, (fresh, cached, writes, out), bucket)
                if i:
                    b["bins"][bucket // 4] += 1
            else:
                if tag in ("reply", "share", "image", "edit", "report"):
                    b["lastProof"] = max(b["lastProof"], ts)
                if tag in ("edit", "report"):
                    touched[(tid, slot, tag)].add(ref)
                else:
                    b[TAG_KEYS[tag]] += 1
    for (tid, slot, tag), names in touched.items():
        results[tid][slot][TAG_KEYS[tag]] = len(names)
    for key, r in results.items():
        intervals[key].finish()
        r["interval"] = intervals[key].best
        r["review"] = review(
            r["watch"], now, seen[key].get("status") == "active" and r["source"] == "events"
        )
        for b in (r["scope"], r["watch"]):
            b["cost"] = round(b["cost"], 7)
            b["spark"] = [round(c, 7) for c in b["spark"]]
    by_kind = Counter()
    for key, r in results.items():
        if r["source"] in ("events", "saved"):
            by_kind[seen[key]["kind"]] += r["scope"]["cost"]
    return dict(
        window=window,
        since=start,
        now=now,
        quota=limits,
        items=results,
        byKind=dict(by_kind),
        cost=round(sum(by_kind.values()), 7),
        rateDate=RATE_DATE,
        sourceUrl=REFERENCE,
        rates=RATES,
    )


class Meter:
    def __init__(self, root, clock=time.time):
        self.clock = clock
        self.path = root / "usage-v1.sqlite3"
        self.lock = Lock()
        self.worker = None
        self.cache = {}
        self.last_run = -100
        self.warning = ""
        self.unavailable = set()
        self.read_lock = Lock()

    def _run(self, rows):
        try:
            failed = index_all(rows, self.path)
            self.unavailable = (self.unavailable - {r["id"] for r in rows}) | failed
            self.warning = "个别日志暂不可读，保留已索引的用量。" if self.unavailable else ""
        except (OSError, sqlite3.Error):
            self.unavailable = self.unavailable | {r["id"] for r in rows}
            self.warning = "用量记录暂时不可读，保留已索引的用量。"

    def evidence(self, row, window, limit=16, interval=None):
        """Re-read only public evidence in the selected period, using recorded offsets."""
        path = row["_file"]
        if not self.path.is_file() or not path or not path.is_file():
            return []
        tid = row["id"]
        now = self.clock()
        since = start_at(window, now)
        if interval:
            since, now = interval["first"], interval["last"]
        with closing(sqlite3.connect(self.path, timeout=1)) as db:
            info = cursor(db, tid)
            if info.get("key") != digest(str(path) + "|" + str(path.stat().st_ino)):
                return []
            offsets = list(
                db.execute(
                    """SELECT pos,ts FROM records WHERE tid=? AND ts>=? AND ts<=?
                AND tag IN ('reply','share','edit','report','image') GROUP BY pos,ts ORDER BY ts DESC LIMIT ?""",
                    (tid, since, now, limit),
                )
            )
        events = []
        with path.open("rb") as file:
            for pos, ts in offsets:
                file.seek(pos)
                try:
                    rec = json.loads(file.readline(3_000_000))
                    if to_ts(rec["timestamp"]) != ts or rec.get("type") != "event_msg":
                        continue
                    p = rec["payload"]
                    turn = p.get("turn_id", "")
                    if p["type"] == "task_complete":
                        entry = dict(
                            kind="final",
                            ts=ts,
                            turn=turn,
                            text=clean(p.get("last_agent_message"))[:18000],
                        )
                    elif p["type"] in ("agent_message", "item_completed"):
                        item = p.get("item") or p
                        if item.get("type", "").lower().replace("_", "") not in (
                            "agentmessage",
                            "filechange",
                            "imagegeneration",
                        ):
                            continue
                        entry = item_event(item, ts, turn, str(pos))
                    else:
                        continue
                    if entry:
                        events.append(entry)
                except (ValueError, KeyError, TypeError, AttributeError):
                    continue
        return events

    def query(self, rows, window):
        if window not in WINDOWS:
            raise ValueError("未知时段")
        now = time.monotonic()
        with self.lock:
            if not self.path.exists():
                with closing(connect(self.path)):
                    pass
            if (not self.worker or not self.worker.is_alive()) and now - self.last_run >= 1.5:
                self.last_run = now
                with closing(sqlite3.connect(self.path, timeout=1)) as db:
                    saved = {
                        tid: json.loads(state)
                        for tid, state in db.execute("SELECT tid,state FROM cursors")
                    }
                changed = []
                pending = 0
                for row in rows:
                    state = saved.get(row["id"], {})
                    mtime, size = stamp(row["_file"]) if row["_file"] else (0, 0)
                    if size and (state.get("offset") != size or state.get("mtime") != mtime):
                        changed.append(row)
                        pending += (
                            size - state.get("offset", 0) if size > state.get("offset", 0) else size
                        )
                if pending > 8 * 1024 * 1024:
                    self.worker = Thread(target=self._run, args=(changed,), daemon=True)
                    self.worker.start()
                elif changed:
                    self._run(changed)
        with self.read_lock:
            cached = self.cache.get(window)
            if (
                cached
                and now - cached[0] < 1.5
                and cached[1]["items"].keys() == {r["id"] for r in rows}
            ):
                return cached[1]
            with closing(sqlite3.connect(self.path, timeout=1)) as db:
                db.execute("BEGIN")
                report = collect(db, rows, window, self.clock(), self.unavailable)
            report["warning"] = self.warning
            self.cache[window] = (now, report)
            return report
