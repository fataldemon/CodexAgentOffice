"""Project directory, reports and Codex parent/child associations. Read only."""

import json
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path

HOME = Path(os.getenv("CODEX_HOME", Path.home() / ".codex"))
ID = r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}"
LINK = re.compile(r"codex://threads/(" + ID + r")")
ENTRY = re.compile(r"\[查看回报\]\(([^/\\:)]+)\.md\)")


def read_db(path):
    return sqlite3.connect(
        path.absolute().as_uri() + "?mode=ro", uri=True, timeout=0.35, isolation_level=None
    )


def latest_db(home, base):
    files = [p for p in home.glob(base + "_*.sqlite") if p.stem.split("_")[-1].isdigit()]
    return max(files, key=lambda p: int(p.stem.split("_")[-1]), default=home / (base + "_0.sqlite"))


def native(path):
    return str(path).removeprefix("\\\\?\\")


def stamp(path):
    try:
        stat = path.stat()
        return (stat.st_mtime_ns, stat.st_size)
    except OSError:
        return (0, 0)


def read_doc(path):
    try:
        return path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return ""


def roster(docs):
    md = read_doc(docs / "README.md")
    dirs = {}
    for line in md.splitlines():
        link = LINK.search(line)
        row = ENTRY.search(line)
        if link and row:
            dirs[link[1]] = row[1]
        elif link and "[总控会话]" in line:
            dirs[link[1]] = "总控"
    return dirs


def params(values):
    return "(" + ",".join("?" for _ in values) + ")"


def load_threads(db, root, known, *, only_ids=None, profile=None):
    """Registered threads plus interactive workspace threads, then recursive descendants.

    The same project used different checkouts over time. Child edges outrank cwd.
    Codex's own guardian assessments do not represent team members.
    """
    profile = profile or {}
    order = {
        name: (zone, i)
        for zone, names in profile.get("sections", {}).items()
        for i, name in enumerate(names)
    }
    labels = profile.get("labels", {})
    db.row_factory = sqlite3.Row
    fields = {r[1] for r in db.execute("PRAGMA table_info(threads)")}
    columns = "id rollout_path cwd source updated_at created_at archived agent_nickname agent_path agent_role model name title attached_thread_parent_id tokens_used".split()
    cols = ",".join(k if k in fields else "NULL AS " + k for k in columns)

    def rows(where, args):
        return db.execute("SELECT " + cols + " FROM threads WHERE " + where, args)

    wd = native(root.resolve())
    names = (wd, "\\\\?\\" + wd)
    result = {}

    def add(r, parent="", kind="root"):
        key = r["id"]
        if not isinstance(key, str) or key in result or not re.fullmatch(ID, key):
            return
        path = (r["agent_path"] or "").strip("/").split("/")[-1]
        report = known.get(key, "")
        if profile and kind == "agent" and result[parent]["report"] == profile.get("lead", "总控"):
            report = profile.get("subreports", {}).get(path, "")
        zone, idx = order.get(report, ("待分组", 99)) if profile else ("待分组", 99)
        title = (r["name"] or r["title"] or "").strip()
        fallback = "新会话 · " + key[-6:]
        name = report or (path if kind == "agent" else title[:55]) or r["agent_nickname"] or fallback
        if kind == "agent" and not report:
            name = (
                labels.get(path)
                or path.replace("_", " ")
                or r["agent_role"]
                or r["agent_nickname"]
                or fallback
            )
        short = profile.get("short", {}).get(report) or labels.get(path) or ""
        result[key] = dict(
            id=key,
            parent=parent,
            kind=kind,
            name=name,
            label=short,
            title=title[:160] if kind != "agent" else path,
            zone=zone,
            rank=idx,
            nickname=r["agent_nickname"] or "",
            role=r["agent_role"] or "",
            archived=bool(r["archived"]),
            model=r["model"] or "",
            report=report,
            _counter=r["tokens_used"],
            created=r["created_at"] or 0,
            updated=r["updated_at"] or 0,
            _file=Path(r["rollout_path"]) if r["rollout_path"] else None,
            _cwd=Path(native(r["cwd"] or root)),
        )

    # New interactive threads may be created from a subdirectory inside the project.
    # Use a component boundary so a similarly named repository cannot be picked up.
    tables = {r[0] for r in db.execute("select name from sqlite_master where type='table'")}
    root_only = (
        " AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges e WHERE e.child_thread_id=threads.id)"
        if "thread_spawn_edges" in tables
        else ""
    )
    prefixes = [x.rstrip("/\\") + os.sep for x in names]
    matches = " OR ".join("substr(cwd,1,?) = ? COLLATE NOCASE" for _ in prefixes)
    candidates = (
        rows(
            "(archived=0 AND (cwd COLLATE NOCASE IN (?,?) OR "
            + matches
            + ") AND source NOT LIKE '%subagent%'"
            + root_only
            + ") OR id IN "
            + params(known),
            [*names, *(a for x in prefixes for a in (len(x), x)), *known],
        )
        if only_ids is None
        else rows("id IN " + params(only_ids), list(only_ids))
    )
    for r in candidates:
        if not r["attached_thread_parent_id"] or r["id"] in known:
            add(r)
    batch = set(result)
    while batch:
        before = set(result)
        # Bound parameter counts and use the indexed parent columns.
        chunk = list(batch)[:350]
        if "attached_thread_parent_id" in fields:
            for r in rows(
                "attached_thread_parent_id IN " + params(chunk) + " AND source NOT LIKE '%subagent%'",
                chunk,
            ):
                add(r, r["attached_thread_parent_id"], "attached")
        edges = {}
        if "thread_spawn_edges" in tables:
            edges = {
                c: p
                for p, c in db.execute(
                    "SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges WHERE parent_thread_id IN "
                    + params(chunk),
                    chunk,
                )
            }
        # source also stores the parent when an older spawn edge is unavailable.
        for c, src in db.execute(
            "SELECT id,source FROM threads WHERE source LIKE '{%thread_spawn%' AND json_valid(source) AND json_extract(source,'$.subagent.thread_spawn.parent_thread_id') IN "
            + params(chunk),
            chunk,
        ):
            edges.setdefault(c, json.loads(src)["subagent"]["thread_spawn"]["parent_thread_id"])
        if edges:
            for r in rows("id IN " + params(edges), list(edges)):
                add(r, edges[r["id"]], "agent")
        batch = (batch - set(chunk)) | (set(result) - before)
    return result


class Directory:
    def __init__(self, root, home=HOME, docs=None, *, config=None):
        self.root, self.home = root, home
        self.config = config or {}
        self.docs = docs or root / self.config.get("reports", ".agent-office/reports")
        self.profile = docs is not None or bool(self.config)
        self.catalog = None
        self.key = ""
        self.name = self.config.get("name") or root.name
        self.locate()

    def locate(self):
        # A first Codex session or an app upgrade may create a new database.
        self.state = latest_db(self.home, "state")
        self.history = latest_db(self.home, "thread_history")

    def read(self):
        self.locate()
        if self.catalog:
            self.catalog.refresh()
        logs = self.catalog and self.catalog.source in ("logs", "missing")
        with closing(self.catalog.logs.connect() if logs else read_db(self.state)) as db:
            known = roster(self.docs) if self.profile else {}
            known.update(self.config.get("roster", {}))
            ids = None
            sidebar = {}
            if self.catalog:
                project, sidebar = self.catalog.members(self.key)
                self.name = self.config.get("name") or project["name"]
                if self.catalog.standalone:
                    # Never pull other projects into view based on links in a document.
                    known = {k: v for k, v in known.items() if k in sidebar}
                ids = set(sidebar) | set(known)
            rows = load_threads(db, self.root, known, only_ids=ids, profile=self.config)
            for key, row in rows.items():
                row["pinned"] = sidebar.get(key, {}).get("pinned", False)
                row["section"] = sidebar.get(key, {}).get("section", "")
                section = row["section"]
                if (
                    not row["parent"]
                    and row["zone"] == "待分组"
                    and section
                    and not row["pinned"]
                    and len(section) <= 24
                    and section not in ("live", "team")
                    and not section.startswith("team/")
                ):
                    row["zone"] = section
            return rows
