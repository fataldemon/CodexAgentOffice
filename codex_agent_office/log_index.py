"""Read session metadata on machines which have rollouts but no state database."""

import json
import re
import sqlite3
import time

from .project import ID, stamp
from .streams import clean, to_ts


def metadata(path):
    """Keep identifiers and grouping metadata, never instructions or transcript text."""
    with path.open("rb") as raw:
        line = raw.readline(1024 * 1024)
    if not line.endswith(b"\n"):
        return
    event = json.loads(line)
    if event.get("type") != "session_meta":
        return
    payload = event["payload"]
    tid = payload.get("id") or payload.get("session_id")
    cwd = payload.get("cwd")
    if not isinstance(tid, str) or not re.fullmatch(ID, tid) or not isinstance(cwd, str):
        return
    parent = payload.get("attached_thread_parent_id")
    source = payload.get("source")
    if isinstance(source, dict) and "subagent" in source:
        spawn = source.get("subagent", {}).get("thread_spawn", {})
        if not isinstance(spawn, dict) or not spawn.get("parent_thread_id"):
            return
        source = json.dumps(
            {"subagent": {"thread_spawn": {"parent_thread_id": spawn["parent_thread_id"]}}}
        )
    elif isinstance(source, str) and "subagent" in source:
        return
    else:
        source = "local"
    return (
        tid,
        cwd,
        str(path),
        source,
        parent,
        clean(payload.get("agent_nickname")),
        clean(payload.get("agent_role")),
        clean(payload.get("agent_path")),
        to_ts(payload.get("timestamp") or event.get("timestamp")),
    )


class LogIndex:
    """A transient catalog with the same columns used by the read-only SQLite adapter."""

    def __init__(self, home):
        self.home = home
        self.cache = {}
        self.names = {}
        self.names_stamp = None
        self.last = -100

    def refresh(self, force=False):
        now = time.monotonic()
        if not force and now - self.last < 5:
            return
        root = self.home / "sessions"
        found = {}
        if root.is_dir():
            base = root.resolve()
            for log in root.glob("????/??/??/rollout-*.jsonl"):
                try:
                    sig = stamp(log)
                    if not sig[1]:
                        continue
                    saved = self.cache.get(log)
                    if saved and sig[1] >= saved[0][1] and sig[0] >= saved[0][0]:
                        row = saved[1]
                    else:
                        if not log.resolve().is_relative_to(base):
                            continue
                        row = metadata(log)
                    if row:
                        found[log] = (sig, row)
                except (OSError, ValueError, AttributeError, TypeError, KeyError):
                    continue
        self.cache = found
        index = self.home / "session_index.jsonl"
        version = stamp(index)
        if self.names_stamp != version:
            names = {}
            try:
                with index.open("rb") as raw:
                    for line in raw:
                        try:
                            obj = json.loads(line)
                            if isinstance(obj.get("thread_name"), str):
                                names[obj["id"]] = clean(obj["thread_name"])[:160]
                        except (ValueError, AttributeError, TypeError, KeyError):
                            continue
            except OSError:
                pass
            self.names, self.names_stamp = names, version
        self.last = now

    def connect(self):
        db = sqlite3.connect(":memory:")
        db.execute("""CREATE TABLE threads(
            id TEXT PRIMARY KEY, cwd TEXT, rollout_path TEXT, source TEXT, attached_thread_parent_id TEXT,
            agent_nickname TEXT, agent_role TEXT, agent_path TEXT, created_at REAL, updated_at REAL,
            title TEXT, archived INTEGER DEFAULT 0)""")
        db.executemany(
            "INSERT OR REPLACE INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,0)",
            [
                (*row, sig[0] / 1e9, self.names.get(row[0], ""))
                for sig, row in sorted(self.cache.values(), key=lambda item: item[0])
            ],
        )
        return db
