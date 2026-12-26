"""Per-thread cursors. Only public messages, tool summaries and result paths leave here."""

import json
import re
import sqlite3
from collections import deque
from datetime import datetime

from .project import ID, stamp

SIZE = 384 * 1024
MAX_READ = 4 * 1024 * 1024
END = {
    "task_complete": "idle",
    "turn_aborted": "interrupted",
    "task_failed": "failed",
    "task_started": "active",
    "turn_started": "active",
}
STATUSES = {
    "completed": "idle",
    "inProgress": "active",
    "interrupted": "interrupted",
    "failed": "failed",
    "cancelled": "interrupted",
}
# Do not retain raw tools, commands, hidden reasoning or operator prompts.
DISPLAY = {
    "usermessage",
    "agentmessage",
    "filechange",
    "commandexecution",
    "mcptoolcall",
    "imageview",
    "collabagenttoolcall",
    "websearch",
    "dynamictoolcall",
    "imagegeneration",
    "agenttoolcall",
    "plan",
    "functioncall",
}
PUBLIC_SQL = "'userMessage','agentMessage','fileChange','imageView'"
MASK = re.compile(
    r"(?i)\b(authorization|api[ _-]?key|access[ _-]?token|password|密码)\s*[:=：]\s*(?:bearer\s+)?[^\s,，]+|(?:sk-|gh[pousr]_)[A-Za-z0-9_-]{20,}"
)


def clean(value):
    return MASK.sub("[已隐藏]", str(value or "")).strip()


def plain(value):
    return re.sub(
        r"\s+",
        " ",
        re.sub(r"!?\[([^\]]*)\]\([^)]+\)", r"\1", value).replace("**", "").replace(chr(96), ""),
    ).strip()


def to_ts(value):
    if isinstance(value, (int, float)):
        return value / 1000 if value > 1e11 else value
    try:
        return datetime.fromisoformat((value or "").replace("Z", "+00:00")).timestamp()
    except (ValueError, AttributeError):
        return 0


def visible_text(it):
    value = it.get("text") or it.get("message")
    if not isinstance(value, str):
        value = "\n".join(
            s.get("text", "")
            for s in it.get("content") or []
            if isinstance(s, dict)
            and s.get("type", "").lower() in ("text", "input_text", "output_text")
        )
    value = clean(value)
    if value.startswith(
        (
            "::browser-complete{",
            "<environment_context>",
            "<permissions instructions>",
            "<turn_aborted>",
            "<INSTRUCTIONS>",
            "# AGENTS.md instructions",
            "<subagent_notification>",
            "<developer_instructions>",
            "<system-reminder>",
            "<collaboration_mode>",
        )
    ):
        return ""
    return value[:18000]


def item_event(it, ts, turn, uid=""):
    typ = it.get("type", "").lower().replace("_", "")
    if typ not in DISPLAY:
        return None
    e = dict(id=it.get("id") or uid or str(ts), ts=ts, turn=turn, kind="tool")
    if typ in ("agentmessage", "usermessage", "plan"):
        text = visible_text(it)
        if not text:
            return None
        e.update(
            kind="user"
            if typ == "usermessage"
            else "final"
            if it.get("phase") in ("final_answer", "final")
            else "message",
            text=text,
        )
    elif typ == "filechange":
        ch = it.get("changes", {})
        files = list(ch) if isinstance(ch, dict) else [c.get("path") for c in ch if isinstance(c, dict)]
        files = [s for s in files if isinstance(s, str)]
        if not files:
            return None
        e.update(
            kind="change",
            text="修改 " + str(len(files)) + " 个文件 · " + files[0].replace("\\", "/").split("/")[-1],
            files=files[:32],
        )
    elif typ == "imageview":
        if not it.get("path"):
            return None
        e.update(
            kind="view",
            text="查看图片 · " + str(it["path"]).replace("\\", "/").split("/")[-1],
            files=[it["path"]],
        )
    elif typ == "commandexecution":
        commands = it.get("parsed_cmd") or []
        label = "执行本地命令"
        if commands and isinstance(commands[0], dict):
            entry = commands[0]
            label = {"read": "读取文件", "search": "检索项目", "list_files": "查看目录"}.get(
                entry.get("type"), label
            )
            if label != "执行本地命令" and entry.get("name"):
                label += " · " + str(entry["name"])[:85]
        e["text"] = label
    elif typ == "mcptoolcall":
        tool = str(it.get("tool") or it.get("server") or "MCP")[:90]
        e["text"] = {
            "update_up_next": "更新下次检查",
            "read_thread": "核对会话",
            "list_threads": "查看会话目录",
            "send_message_to_thread": "发送会话消息",
            "wait_threads": "等待会话回报",
            "execute_blender_code": "处理 Blender 场景",
            "view_image": "检查图像",
        }.get(tool, "调用工具 · " + tool)
    else:
        e["text"] = {
            "websearch": "查询资料",
            "collabagenttoolcall": "协调子 Agent",
            "agenttoolcall": "协调子 Agent",
            "imagegeneration": "生成图像",
        }.get(typ, "使用工具")
    if it.get("status") in ("failed", "error", "declined"):
        e["error"] = True
        e.pop("files", None)
        if typ == "filechange":
            e["text"] = "文件更改未应用"
    return e


ENVELOPE = re.compile(
    r"<codex_delegation>\s*<source_thread_id>("
    + ID
    + r")</source_thread_id>\s*<input>(.*?)</input>\s*</codex_delegation>",
    re.S,
)


def brief(text):
    return plain(text.rsplit("## My request:", 1)[-1])[:260]


def received(item, ts):
    """Recognize only a delivered Codex message, never a mention in a chat or command."""
    if (
        item.get("type", "").replace("_", "").lower() != "functioncalloutput"
        or item.get("name") != "send_message_to_thread"
        or item.get("namespace") != "codex_app"
    ):
        return None
    value = item.get("output")
    match = ENVELOPE.fullmatch(value.strip()) if isinstance(value, str) else None
    if match and (text := brief(clean(match[2]))):
        return dict(sender=match[1], text=text, ts=ts)
    return None


def history_entries(db, tid, before=None, limit=50):
    """Use the per-thread index. Each request walks only a bounded number of item rows."""
    if not db:
        return [], None
    sql = "SELECT rollout_ordinal,created_at_ms,turn_id,item_type,CASE WHEN length(item_json)<2000000 THEN item_json END FROM thread_items WHERE thread_id=?"
    args = [tid]
    if before is not None:
        sql += " AND rollout_ordinal<?"
        args.append(before)
    sql += " AND item_type IN (" + PUBLIC_SQL + ") ORDER BY rollout_ordinal DESC LIMIT ?"
    out = []
    last = None
    for order, ms, turn, typ, blob in db.execute(sql, [*args, limit]):
        last = order
        if not blob:
            continue
        try:
            it = json.loads(blob)
            event = item_event(it, to_ts(ms), turn, str(order))
        except (TypeError, ValueError, AttributeError):
            continue
        if event:
            out.append(event)
    return out, last


def db_turn(db, tid):
    if db:
        return db.execute(
            "SELECT turn_id,status,started_at,completed_at FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1",
            [tid],
        ).fetchone()


class Feed:
    def __init__(self, tid):
        self.id = tid
        self.offset = 0
        self.signature = None
        self.turn = ""
        self.started = 0
        self.when = 0
        self.status = "unknown"
        self.events = deque(maxlen=150)
        self.version = 0
        self.from_disk = False
        self.from_history = False
        self.running = None
        self.last_visible = None
        self.request = None
        self.inbox = {}
        self.indexed_turn = None

    def receive(self, item, ts):
        note = received(item, ts)
        if not note:
            return
        key = item.get("id") or (note["sender"], ts)
        self.inbox[key] = note
        if len(self.inbox) > 12:
            del self.inbox[min(self.inbox, key=lambda k: self.inbox[k]["ts"])]

    def context(self, db):
        # Bounded, per-thread lookups also cover a long turn or a missing JSONL.
        sql = """SELECT item_type,created_at_ms,item_json FROM thread_items
            WHERE thread_id=? AND rollout_ordinal >= (
                SELECT max(rollout_ordinal)-512 FROM thread_items WHERE thread_id=?)
            AND item_type IN ('functionCallOutput','userMessage')
            AND length(item_json)<65536 ORDER BY rollout_ordinal DESC LIMIT 32"""
        for kind, ts, blob in db.execute(sql, (self.id, self.id)):
            try:
                item = json.loads(blob)
                if kind == "userMessage":
                    self.remember_request(visible_text(item), to_ts(ts))
                else:
                    self.receive(item, to_ts(ts))
            except (ValueError, TypeError, AttributeError):
                continue

    def remember_request(self, text, ts):
        if text and (not self.request or self.request["ts"] < ts):
            self.request = dict(text=brief(text), ts=ts)

    def push(self, e):
        if e["kind"] == "user":
            self.remember_request(e["text"], e["ts"])
        if e["kind"] in ("message", "final", "user"):
            self.last_visible = e
        self.events.append(e)

    def set_turn(self, key, status, when, started):
        self.turn = key
        self.status = status
        self.when = when
        self.started = started
        self.from_history = False
        self.running = None

    def read_line(self, b):
        if not b.startswith(b"{") or b'"event_msg"' not in b[:130]:
            return
        if any(
            skip in b[:350]
            for skip in (
                b'"type":"Reasoning"',
                b'"type":"token_count"',
                b'"type":"raw_response_completed"',
            )
        ):
            return
        # Images/tool outputs can occupy megabytes on a single line.
        if len(b) > 1600000:
            return
        try:
            rec = json.loads(b)
            p = rec["payload"]
            typ = p["type"]
            if typ not in END and typ not in (
                "item_completed",
                "agent_message",
                "user_message",
                "item_started",
            ):
                return
            if p.get("thread_id") and p["thread_id"] != self.id:
                return
            ts = to_ts(rec.get("timestamp"))
            if not ts:
                return
            key = p.get("turn_id") or self.turn
            if typ in END:
                status = END[typ]
                if typ == "task_complete" and p.get("error"):
                    status = "failed"
                start = to_ts(p.get("started_at")) or (self.started if self.turn == key else 0)
                if status == "active":
                    start = start or ts
                self.set_turn(key, status, ts, start)
                if typ == "task_complete" and isinstance(p.get("last_agent_message"), str):
                    msg = clean(p["last_agent_message"])[:18000]
                    if msg and (not self.last_visible or self.last_visible["text"] != msg):
                        self.push(dict(id="final-" + str(ts), kind="final", text=msg, ts=ts, turn=key))
                return
            it = p.get("item") or p
            tag = it.get("type", "").lower().replace("_", "")
            if tag == "functioncalloutput" and typ == "item_completed":
                self.receive(it, ts)
                return
            if typ == "item_started":
                if tag in (
                    "commandexecution",
                    "mcptoolcall",
                    "websearch",
                    "collabagenttoolcall",
                    "imagegeneration",
                ):
                    self.set_turn(key, "active", ts, self.started if self.turn == key else 0)
                    self.running = item_event(it, ts, key)
                return
            # An item timestamp is still a heartbeat, even if its text is never exposed.
            if key and key != self.turn:
                self.started = 0
            self.set_turn(key, "active", ts, self.started)
            if tag not in DISPLAY:
                return
            event = item_event(it, ts, key)
            if event:
                self.push(event)
        except (ValueError, KeyError, TypeError, AttributeError):
            return

    def scan(self, path, signature, fresh):
        size = signature[1]
        with path.open("rb") as f:
            start = max(0, size - SIZE) if fresh else max(self.offset, size - MAX_READ)
            if fresh:
                # Expand the tail window only if large media obscured the recent messages.
                for _ in range(3):
                    f.seek(start)
                    buf = f.read(size - start)
                    if not start or b'"AgentMessage"' in buf or b'"task_complete"' in buf:
                        break
                    start = max(0, size - (size - start) * 2)
                else:
                    f.seek(start)
                    buf = f.read(size - start)
            else:
                f.seek(start)
                buf = f.read(size - start)
            if start and (fresh or start != self.offset):
                boundary = buf.find(b"\n")
                if boundary < 0:
                    self.offset = start
                    return
                start += boundary + 1
                buf = buf[boundary + 1 :]
            end = buf.rfind(b"\n") + 1
            if not end:
                return
            for b in buf[:end].splitlines():
                self.read_line(b)
            self.offset = start + end
            self.from_disk = True

    def update(self, row, db, now):
        path = row["_file"]
        sig = stamp(path) if path else (0, 0)
        # Resumed agents can have newer history but keep their old rollout path.
        indexed = db_turn(db, self.id) if db else None
        sig = (*sig, str(path), row["updated"], indexed)
        if sig == self.signature:
            return
        changed = not self.signature or sig[:3] != self.signature[:3]
        fresh = changed and (
            self.signature is None or sig[1] <= self.offset or self.signature[2] != sig[2]
        )
        if fresh:
            self.events.clear()
            self.last_visible = None
            self.request = self.indexed_turn = None
            self.inbox.clear()
            self.offset = 0
            self.from_disk = False
            self.set_turn("", "unknown", 0, 0)
        if changed and sig[1]:
            self.scan(path, sig, fresh)
        if db:
            if self.indexed_turn != (indexed or ()):
                self.context(db)
                self.indexed_turn = indexed or ()
            if indexed:
                key, state, start, stop = indexed
                t = to_ts(stop or start)
                same_end = self.turn == key and stop and self.status == "active" and t >= self.when - 1
                if not self.when or t > self.when + 1 or same_end:
                    self.set_turn(key, STATUSES.get(state, "unknown"), t, to_ts(start))
                    self.from_history = True
                elif self.turn == key and not self.started:
                    self.started = to_ts(start)
            if self.from_history or not self.last_visible or self.last_visible["turn"] != self.turn:
                saved, _ = history_entries(db, self.id, limit=16)
                for event in saved:
                    if self.from_history and self.turn == event["turn"]:
                        self.when = max(self.when, event["ts"])
                    if event["kind"] in ("user", "message", "final"):
                        if not self.last_visible or self.last_visible["ts"] < event["ts"]:
                            self.last_visible = event
                        break
        # A copied prefix from before the fork is context, not this seat's assignment.
        if row.get("created"):
            earliest = row["created"] - 2
            if self.request and self.request["ts"] < earliest:
                self.request = None
            self.inbox = {k: m for k, m in self.inbox.items() if m["ts"] >= earliest}
        self.version += 1
        self.signature = sig

    def summary(self, row, now):
        state = self.status
        if state == "active" and now - self.when > 600:
            state = "quiet"
        if row["archived"]:
            state = "archived"
        latest = self.last_visible
        task = plain(latest["text"])[:185] if latest else ""
        if latest and latest["turn"] != self.turn:
            task = ""
        recent = self.running or (
            self.events[-1] if self.events and self.events[-1]["turn"] == self.turn else None
        )
        return dict(
            status=state,
            last=self.when or row["updated"],
            started=self.started,
            summary=task,
            recent=plain(recent["text"])[:120] if recent else "",
            operation=self.running["text"] if self.running else "",
            data="history"
            if self.from_history
            else "events"
            if self.from_disk and self.when
            else "none",
            turn=self.turn,
            version=self.version,
        )

    def timeline(self, db):
        history = []
        if db:
            try:
                history, _ = history_entries(db, self.id, limit=55)
            except sqlite3.Error:
                pass
        unique = {}
        for e in [*history, *self.events]:
            unique[e["id"]] = e
        return sorted(unique.values(), key=lambda e: e["ts"], reverse=True)
