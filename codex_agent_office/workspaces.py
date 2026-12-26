"""Local Codex project and sidebar index. Reads metadata only until a workspace is opened."""

import hashlib
import json
import os
import sqlite3
import time
from collections import Counter
from contextlib import closing
from pathlib import Path
from threading import RLock

from .project import native, read_db, roster
from .streams import clean
from .log_index import LogIndex

INBOX = "inbox"
DEMO = "demo"


def path_key(root):
    value = os.path.normcase(os.path.normpath(native(root)))
    return hashlib.sha256(value.encode("utf8")).hexdigest()[:20]


def local_root(value):
    if not value:
        return None
    value = native(value)
    if value.startswith(("\\\\", "//")):
        return None
    path = Path(value)
    if not path.is_absolute() or path.parent == path:
        return None
    return Path(os.path.normpath(value))


def projects(db):
    present = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not {"projects", "project_roots"} <= present:
        return []
    # A project may mount the primary folder of another project for collaboration.
    # Use its first root for membership, not every readable or writable folder.
    result = []
    cols = {
        t: {row[1] for row in db.execute(f"PRAGMA table_info({t})")}
        for t in ("projects", "project_roots")
    }
    if not {"id", "name"} <= cols["projects"] or not {"project_id", "path"} <= cols["project_roots"]:
        return []
    order = [
        "p.position" if "position" in cols["projects"] else "p.id",
        "r.position" if "position" in cols["project_roots"] else "r.path",
    ]
    ids = set()
    for pid, name, path in db.execute(
        """SELECT p.id,p.name,r.path FROM projects p
        JOIN project_roots r ON p.id=r.project_id ORDER BY """
        + ",".join(order)
    ):
        if pid in ids:
            continue
        ids.add(pid)
        root = local_root(path)
        if root:
            result.append((pid, root, clean(name) or root.name))
    return result


def project_folder(value):
    if not isinstance(value, str):
        raise ValueError("请选择本机文件夹。")
    root = local_root(value.strip().strip('"'))
    if root and root.is_dir():
        root = local_root(root.resolve())
        if root:
            return root
    raise ValueError("找不到这个本机项目。请粘贴文件夹完整路径，不能使用盘符根目录或网络地址。")


class Catalog:
    def __init__(self, base, folders=None):
        self.base = base
        self.folders = folders
        self.standalone = folders is not None
        self.home_key = "" if self.standalone else path_key(base.root)
        self.source = "ready"
        self.logs = LogIndex(base.home)
        self.lock = RLock()
        self.last = -100
        self.entries = {}
        self.membership = {}
        self.sections = []
        self.sidebar = []
        if not self.standalone:
            self.bind(base, self.home_key)

    def manual(self):
        if not self.standalone or not self.folders.is_file():
            return {}
        paths = json.loads(self.folders.read_text(encoding="utf-8-sig"))
        return {path_key(path): path for item in paths if (path := local_root(item))}

    def change(self, action, value):
        """Register or forget a shortcut. Never create, move or delete a project."""
        with self.lock:
            paths = self.manual()
            if action == "add":
                folder = project_folder(value)
                key = path_key(folder)
                self.refresh(True)
                if key in self.entries:
                    return key
                paths[key] = folder
            elif action == "forget" and isinstance(value, str) and value in paths:
                key = value
                paths.pop(key)
            else:
                raise ValueError("只能移除手动添加的目录。")
            self.folders.parent.mkdir(exist_ok=True, parents=True)
            temp = self.folders.with_suffix(".new")
            temp.write_text(
                json.dumps(list(map(str, paths.values())), ensure_ascii=False, indent=2),
                encoding="utf8",
            )
            temp.replace(self.folders)
            self.refresh(True)
            return key

    def bind(self, directory, key):
        directory.key = key
        directory.catalog = self

    def refresh(self, force=False):
        with self.lock:
            if not force and time.monotonic() - self.last < 1.6:
                return
            self.base.locate()
            try:
                if self.base.state.is_file():
                    with closing(read_db(self.base.state)) as db:
                        self.read(db)
                    self.source = "ready"
                else:
                    self.logs.refresh(force)
                    with closing(self.logs.connect()) as db:
                        self.read(db)
                    self.source = "logs" if self.logs.cache else "missing"
            except sqlite3.Error:
                if not self.standalone:
                    raise
                self.source = "unavailable" if self.base.state.exists() else "missing"
                # Do not discard known workspaces if Codex is upgrading its index.
                if not self.entries or self.source == "missing":
                    self.read(None)
            self.last = time.monotonic()

    def read(self, db):
        entries = {}
        owners = {}
        primary = {}
        for pid, root, name in projects(db) if db else ():
            key = path_key(root)
            owners[pid] = key
            primary[root] = key
            entries.setdefault(key, dict(key=key, name=name, path=str(root), kind="project"))
        for key, folder in self.manual().items():
            primary[folder] = key
            entries.setdefault(key, dict(key=key, name=folder.name, path=str(folder), kind="manual"))
        if not self.standalone:
            root = self.base.root
            primary[root] = self.home_key
            entries.setdefault(
                self.home_key,
                dict(key=self.home_key, name=self.base.name, path=str(root), kind="project"),
            )
        if self.base.profile:
            entries[self.home_key]["name"] = self.base.name
        entries[INBOX] = dict(key=INBOX, name="项目外会话", path="", kind="inbox")

        tables = (
            {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if db
            else set()
        )
        fields = {r[1] for r in db.execute("PRAGMA table_info(threads)")} if db else set()
        sections = (
            dict(db.execute("SELECT id,name FROM thread_sections"))
            if "thread_sections" in tables
            else {}
        )
        wanted = "id cwd project_id name title updated_at recency_at created_at thread_section_id section_position is_pinned".split()
        query = "SELECT " + ",".join(c if c in fields else "NULL" for c in wanted)
        query += " FROM threads WHERE archived=0 AND source NOT LIKE '%subagent%'"
        if "attached_thread_parent_id" in fields:
            query += " AND attached_thread_parent_id IS NULL"
        if "thread_spawn_edges" in tables:
            query += " AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges e WHERE e.child_thread_id=threads.id)"
        known = roster(self.base.docs) if self.base.profile else {}
        members = {key: {} for key in entries}
        sidebar = []
        for tid, cwd, pid, name, title, updated, recent, created, sid, pos, pin in (
            db.execute(query) if db else ()
        ):
            path = local_root(cwd)
            # Prefer an explicit Codex project. Without one, the closest registered
            # ancestor wins, so nested repositories don't double-count threads.
            key = owners.get(pid)
            if tid in known:
                key = self.home_key
            elif not key and path:
                key = next((primary[p] for p in (path, *path.parents) if p in primary), None)
            # CLI-only databases have no project registry. Group their sessions
            # by working folder until the user registers a common parent.
            if (
                not key
                and path
                and self.standalone
                and not owners
                and path not in (Path.home(), self.base.home)
                and not path.is_relative_to(self.base.home)
            ):
                key = path_key(path)
                entries.setdefault(key, dict(key=key, name=path.name, path=str(path), kind="directory"))
                members.setdefault(key, {})
            key = key or INBOX
            section = sections.get(sid) or ""
            pinned = bool(pin or section.casefold() in ("pinned", "置顶"))
            if pinned:
                section = "置顶"
            value = dict(
                id=tid,
                name=clean(name or known.get(tid) or title or "新会话 · " + tid[-6:])[:120],
                group=known.get(tid) or "",
                project=key,
                updated=recent or updated or created or 0,
                section=section,
                pinned=pinned,
                order=pos if pos is not None else 2**53 - 1,
            )
            members[key][tid] = value
            sidebar.append(value)
        for key, entry in entries.items():
            entry["count"] = len(members[key])
            entry["last"] = max((r["updated"] for r in members[key].values()), default=0)
        groups = Counter(t["section"] for t in sidebar if t["section"] and not t["pinned"])
        self.sections = [dict(name=k, count=v) for k, v in groups.items()]
        self.entries = entries
        self.membership = members
        self.sidebar = sorted(sidebar, key=lambda t: -t["updated"])

    def members(self, key):
        self.refresh()
        with self.lock:
            if key not in self.entries:
                raise FileNotFoundError("项目已移出本机目录")
            return self.entries[key], self.membership[key]

    def nested(self, key):
        with self.lock:
            paths = [Path(e["path"]) for e in self.entries.values() if e["path"] and e["key"] != key]
            if key == INBOX:
                return tuple(paths)
            root = Path(self.entries[key]["path"])
            return tuple(p for p in paths if p.is_relative_to(root))

    def snapshot(self, force=False):
        self.refresh(force)
        with self.lock:
            return dict(
                home=self.home_key,
                projects=list(self.entries.values()),
                sections=self.sections,
                threads=self.sidebar,
                source=self.source,
            )

    def lookup(self, key):
        self.refresh()
        with self.lock:
            return self.entries.get(key)
