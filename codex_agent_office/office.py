"""Local browser UI and read-only Codex session API."""

import io
import json
import mimetypes
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
import traceback
from contextlib import ExitStack, closing
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

from .evidence import Library, SafePage, TYPES
from . import __version__
from .analyst import Analysis
from .project import HOME, ID, Directory, read_db, stamp
from .streams import Feed, clean, plain
from .meter import Meter, WINDOWS, start_at
from .seating import Seating
from .workspaces import Catalog, INBOX, DEMO, local_root, path_key
from .workflows import WorkspaceFlows, Conflict, roster_reference

BASE = Path(__file__).resolve().parent
PORT = 17646
APP = "codex-agent-office"
PUBLIC = {
    "index.html",
    "hub.html",
    "hub.css",
    "hub.js",
    "office.css",
    "room.js",
    "details.js",
    "office.js",
    "crest.svg",
    "usage.js",
    "usage.css",
    "projects.js",
    "projects.css",
    "workflow.css",
    "workflow.js",
    "graph.js",
    "intake.js",
    "intake.css",
    "analysis.js",
    "analysis.css",
    "assignments.js",
    "exchanges.js",
    "diagram.js",
}
MIME = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".m4a": "audio/mp4",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".html": "text/html; charset=utf-8",
}
CSP = "default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'"
PREVIEW = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin"


def serialize(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


class Office:
    def __init__(self, directory, library=None, *, local, clock=time.time):
        self.dir = directory
        self.storage = local
        self.seating = Seating(local)
        self.analysis = Analysis(local)
        self.flows = WorkspaceFlows(local)
        self.clock = clock
        self.meter = Meter(local, clock)
        self.lib = library or Library(
            [] if self.dir.key == INBOX else [self.dir.root], self.dir.home, self.dir.docs
        )
        self.feeds = {}
        self.rows = {}
        self.items = {}
        self.lock = threading.RLock()
        self.last_scan = -100
        self.last_directory = -100
        self.cache = {}
        self.seq = 0
        self.warning = ""
        self.start = time.time()

    def _history(self, stack):
        try:
            db = stack.enter_context(closing(read_db(self.dir.history)))
            # Some CLI versions do not maintain the optional item history.
            db.execute(
                "SELECT turn_id,status,started_at,completed_at,rollout_ordinal,thread_id FROM thread_turns LIMIT 0"
            )
            db.execute(
                "SELECT thread_id,item_type,turn_id,item_json,created_at_ms,rollout_ordinal FROM thread_items LIMIT 0"
            )
            return db
        except sqlite3.Error:
            return None

    def refresh(self, force=False):
        with self.lock, ExitStack() as stack:
            now = self.clock()
            mono = time.monotonic()
            if not force and mono - self.last_scan < 1.1:
                return
            self.last_scan = mono
            warnings = []
            read_directory = force or mono - self.last_directory >= 2 or not self.rows
            if read_directory:
                try:
                    if force and self.dir.catalog:
                        self.dir.catalog.refresh(True)
                    self.rows = self.dir.read()
                    if self.dir.catalog:
                        self.lib.boundaries = self.dir.catalog.nested(self.dir.key)
                    if self.dir.key == INBOX:
                        # A projectless thread can only supply its own local evidence.
                        self.lib.thread_roots = {
                            tid: (root,)
                            for tid, row in self.rows.items()
                            if (root := local_root(row["_cwd"]))
                            and root not in (Path.home(), self.dir.home, self.dir.root)
                        }
                    self.last_directory = mono
                    self.feeds = {k: self.feeds.get(k) or Feed(k) for k in self.rows}
                except (sqlite3.Error, OSError):
                    self.warning = "Codex 会话目录暂不可读，保留上次记录，稍后重试。"
                    return
            history = self._history(stack)
            source = self.dir.catalog.source if self.dir.catalog else "ready"
            if source == "missing":
                warnings.append("等待本机 Codex 会话，当前可预留工位。")
            elif source == "logs":
                warnings.append("仅有本地日志，按目录分组。置顶与自定义分区不可用。")
            elif not history and self.rows:
                warnings.append("历史库暂不可读，仅显示可用的本地事件。")
            items = {}
            for key, row in self.rows.items():
                feed = self.feeds[key]
                try:
                    feed.update(row, history, now)
                except (OSError, sqlite3.Error):
                    warnings.append(row["name"] + "暂时无法读取。")
                if read_directory and feed.request:
                    row["_request"] = feed.request["text"]
            if read_directory:
                self.seating.apply(self.rows, self.dir.name)
                self.analysis.decorate(self.rows)
            for key, row in self.rows.items():
                feed = self.feeds[key]
                data = feed.summary(row, now)
                # Keep both ends within this view, even if the same log mentions other projects.
                inbox = sorted(
                    (x for x in feed.inbox.values() if x["sender"] in self.rows and x["sender"] != key),
                    key=lambda x: x["ts"],
                    reverse=True,
                )
                latest = feed.request or {}
                if inbox and inbox[0]["ts"] > latest.get("ts", 0):
                    latest = inbox[0]
                data.update(
                    inbox=inbox,
                    request=latest.get("text", ""),
                    requestAt=latest.get("ts", 0),
                    requestedBy=latest.get("sender", ""),
                    lastUserRequest=feed.request if not row["parent"] else None,
                )
                path, log = self.lib.report(row)
                st = stamp(path)[0] if path else 0
                data["reports"] = len(log)
                data["reportTitle"] = log[0]["title"] if log else ""
                data["reportKind"] = log[0]["kind"] if log else ""
                data["revision"] = str(feed.version) + "-" + str(st) + "-" + data["status"] + self.analysis.revision
                items[key] = dict(**{k: v for k, v in row.items() if not k.startswith("_")}, **data)
            if self.items != items:
                self.seq += 1
                self.items = items
            self.warning = " ".join(dict.fromkeys(warnings))

    def snapshot(self, force=False):
        self.refresh(force)
        with self.lock:
            return dict(
                app=APP,
                project=dict(
                    key=self.dir.key,
                    name=self.dir.name,
                    path="" if self.dir.key in (INBOX, DEMO) else str(self.dir.root),
                ),
                seq=self.seq,
                boot=self.start,
                serverTime=time.time(),
                warning=self.warning,
                plans=self.seating.plans,
                sections=list(
                    dict.fromkeys(
                        [
                            *self.dir.config.get("sections", {}),
                            *(r["zone"] for r in self.rows.values() if r["kind"] == "root"),
                        ]
                    )
                ),
                threads=list(self.items.values()),
            )

    def usage(self, window):
        self.refresh()
        with self.lock:
            rows = [
                dict(r, status=self.items[k]["status"]) for k, r in self.rows.items() if k in self.items
            ]
        report = self.meter.query(rows, window)
        # The rollouts do not record files produced by every script or external
        # editor. A dated hand-off with a recently modified linked file is a
        # separate lead. Keep these checks out of the usage index and its cache.
        items = dict(report["items"])
        for row in rows:
            item = items[row["id"]]
            if item["review"] and row["report"]:
                clues = self.lib.activity(row, [], report["now"] - 1800, report["now"], limit=61)
                fresh = any(a["source"] == "本组回报" for a in clues)
                linked = sum(a["source"] == "回报关联" for a in clues)
                if fresh:
                    items[row["id"]] = dict(
                        item,
                        review="reported" if linked else "working",
                        recentReport=True,
                        linked=linked,
                    )
        return dict(report, items=items)

    def workflows(self):
        self.refresh()
        with self.lock:
            source = roster_reference(self.dir, self.items, self.lib, self.dir.config.get("workflow"))
            return dict(saved=self.flows.all(), **source)

    def proofs(self, key, window, interval=None):
        self.refresh()
        with self.lock:
            if key not in self.items:
                return None
            row = dict(self.rows[key], turn=self.items[key]["turn"])
            recent = list(self.feeds[key].events)
        events = self.meter.evidence(row, window, interval=interval)
        _, assets = self.lib.collect(dict(row, report=""), events)
        now = self.clock()
        since = start_at(window, now)
        if interval:
            since, now = interval["first"], interval["last"]
        related = self.lib.activity(row, recent, since, now)
        keys = {a["key"] for a in assets}
        related = [a for a in related if a["key"] not in keys]
        timeline = [
            dict(ts=e["ts"], kind=e["kind"], text=plain(e["text"])[:300], assets=e.get("assets", []))
            for e in events
        ]
        return dict(id=key, events=timeline, assets=assets, related=related)

    def detail(self, key, force=False):
        self.refresh()
        with self.lock, ExitStack() as stack:
            if key not in self.items:
                return None
            info = self.items[key]
            cached = self.cache.get(key)
            if (
                not force
                and cached
                and cached[0] == info["revision"]
                and time.monotonic() - cached[1] < 45
            ):
                return cached[2]
            row = self.rows[key]
            events = [dict(e) for e in self.feeds[key].timeline(self._history(stack))]
        records, assets = self.lib.collect(dict(row, turn=info["turn"]), events)
        # Only paths to verified project files are clickable. Raw tool payloads are never returned.
        events = [{k: v for k, v in e.items() if k != "files"} for e in events]
        result = dict(info=info, events=events, reports=records, assets=assets)
        with self.lock:
            if len(self.cache) > 22:
                self.cache.pop(next(iter(self.cache)))
            self.cache[key] = (info["revision"], time.monotonic(), result)
        return result


@lru_cache(maxsize=90)
def thumbnail(path, version):
    from PIL import Image, ImageOps

    with Image.open(path) as im:
        im.draft("RGB", (650, 400))
        im.thumbnail((760, 475), Image.Resampling.LANCZOS)
        thumb = ImageOps.exif_transpose(im).convert("RGB")
        output = io.BytesIO()
        thumb.save(output, format="JPEG", quality=86)
        return output.getvalue()


def byte_range(header, size):
    if not header:
        return 0, size - 1
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", header.strip())
    if not match or not any(match.groups()):
        raise ValueError
    a, b = match.groups()
    first = int(a) if a else max(size - int(b), 0)
    last = min(int(b), size - 1) if a and b else size - 1
    if first > last:
        raise ValueError
    return first, last


class Handler(BaseHTTPRequestHandler):
    server_version = "CodexLocalOffice"

    def log_message(self, *args):
        pass

    def headers_for(self, code, kind, length, policy=CSP, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", policy)
        self.send_header("Cache-Control", "no-store" if policy == CSP else "private, max-age=120")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def send(self, body, kind="application/json; charset=utf-8", code=200, policy=CSP):
        if not isinstance(body, bytes):
            body = serialize(body)
        self.headers_for(code, kind, len(body), policy)
        if self.command != "HEAD":
            self.wfile.write(body)

    def fail(self, code=404):
        self.send(
            dict(
                error={403: "访问被拒绝", 404: "记录或文件已不可用", 503: "读取暂时失败，请刷新"}.get(
                    code, "请求不正确"
                )
            ),
            code=code,
        )

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.route()
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, TimeoutError):
            return
        except Exception:
            if sys.stderr:
                traceback.print_exc()
            self.fail(503)

    def route(self):
        host = self.headers.get("Host", "")
        if host not in (
            "127.0.0.1:" + str(self.server.server_port),
            "localhost:" + str(self.server.server_port),
        ):
            return self.fail(403)
        url = urlsplit(self.path)
        q = parse_qs(url.query)
        part = url.path
        office = self.server.office
        prefix = ""
        if part.startswith("/p/"):
            scope = re.fullmatch(r"(/p/([a-z0-9]+))(/.*)", part)
            if not scope:
                return self.fail()
            prefix, key, part = scope.groups()
            office = self.server.workspace(key)
            if not office:
                return self.fail()
        if part == "/api/health" and self.command in ("GET", "HEAD"):
            return self.send(dict(app=APP, version=__version__, instance=self.server.instance))
        if part == "/api/projects" and self.command in ("GET", "HEAD"):
            if office and office.dir.key == DEMO:
                return self.send(self.demo_sidebar(office))
            snapshot = self.server.catalog.snapshot(q.get("refresh") == ["1"])
            if q.get("compact") == ["1"]:
                snapshot = {k: snapshot[k] for k in ("projects", "source")}
                snapshot["version"] = __version__
            return self.send(snapshot)
        if part.startswith("/api/") and not office and part not in ("/api/folders", "/api/stop"):
            return self.fail()
        if part == "/api/workflows" and self.command in ("GET", "HEAD"):
            return self.send(office.workflows())
        if part == "/api/analysis" and self.command in ("GET", "HEAD"):
            if office.dir.key in (DEMO, INBOX):
                return self.fail(403)
            office.refresh()
            return self.send(office.analysis.status(office))
        if self.command == "POST":
            if (
                self.headers.get("Origin") != "http://" + host
                or self.headers.get("X-Office") != "local"
            ):
                return self.fail(403)
            if part == "/api/stop":
                self.send({"ok": True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            if part == "/api/folders" and not prefix and self.server.catalog.standalone:
                try:
                    n = int(self.headers.get("Content-Length", 0))
                    if not 1 < n <= 16384:
                        return self.fail(400)
                    settings = json.loads(self.rfile.read(n))
                    if not isinstance(settings, dict):
                        return self.fail(400)
                    key = self.server.catalog.change(settings.get("action"), settings.get("value"))
                    return self.send(dict(key=key))
                except ValueError as exc:
                    return self.send(dict(error=str(exc)), code=400)
            if not office:
                return self.fail()
            if part == "/api/analysis":
                if office.dir.key in (DEMO, INBOX):
                    return self.fail(403)
                try:
                    n = int(self.headers.get("Content-Length", 0))
                    if not 1 < n <= 2 * 1024 * 1024:
                        return self.fail(400)
                    body = json.loads(self.rfile.read(n))
                    office.refresh()
                    return self.send(office.analysis.change(office, body))
                except ValueError as exc:
                    return self.send(dict(error=str(exc)), code=400)
            if part == "/api/workflows":
                try:
                    n = int(self.headers.get("Content-Length", 0))
                    if not 1 < n <= 2 * 1024 * 1024:
                        return self.send(dict(error="分工方案内容过大或为空"), code=400)
                    doc = json.loads(self.rfile.read(n))
                    office.refresh()
                    with office.lock:
                        result = office.flows.change(doc, office.items, office.seating.plans)
                    return self.send(result)
                except Conflict:
                    return self.send(
                        dict(error="其他窗口已更新此分工方案。可另存副本或重新载入。"), code=409
                    )
                except ValueError as exc:
                    return self.send(dict(error=str(exc)), code=400)
            m = re.fullmatch(r"/api/seat/(" + ID + r")", part)
            if m or part in ("/api/reserve", "/api/release", "/api/seats"):
                try:
                    n = int(self.headers.get("Content-Length", 0))
                    if not 1 < n <= (1024 * 1024 if part == "/api/seats" else 2048):
                        return self.fail(400)
                    settings = json.loads(self.rfile.read(n))
                    with office.lock:
                        if part == "/api/seats":
                            office.seating.adjust(office.rows, settings)
                        elif not m:
                            if part == "/api/reserve":
                                office.seating.reserve(settings)
                            elif isinstance(settings, dict):
                                office.seating.release(settings.get("plan"))
                            else:
                                return self.fail(400)
                            office.seq += 1
                            return self.send({"ok": True})
                        else:
                            if m[1] not in office.rows:
                                return self.fail()
                            office.seating.save(office.rows[m[1]], settings)
                            if settings.get("plan"):
                                office.flows.bind(
                                    settings["plan"],
                                    m[1],
                                    settings.get("name") or office.rows[m[1]]["name"],
                                )
                        office.seq += 1
                        office.cache.clear()
                        office.refresh(True)
                    return self.send({"ok": True})
                except ValueError:
                    return self.fail(400)
            if office.dir.key == DEMO:
                return self.fail(403)
            m = re.fullmatch(r"/api/open/(" + ID + r")", part)
            if m:
                tid = m[1]
                with office.lock:
                    # A sidebar shortcut may target a project we haven't opened.
                    # Confirm membership without loading other workspaces' messages.
                    if (
                        tid not in office.items
                        and tid not in self.server.catalog.members(office.dir.key)[1]
                    ):
                        return self.fail()
                os.startfile("codex://threads/" + tid)
                return self.send({"ok": True})
            m = re.fullmatch(r"/api/reveal/([0-9a-f]{28})", part)
            asset = office.lib.find(m[1]) if m else None
            if not asset:
                return self.fail()
            # Select a located file; do not execute it.
            subprocess.Popen(
                [str(Path(os.environ["SystemRoot"]) / "explorer.exe"), "/select,", str(asset[0])]
            )
            return self.send({"ok": True})
        if part == "/api/usage":
            window = q.get("window", ["1h"])[0]
            if window not in WINDOWS:
                return self.fail(400)
            return self.send(office.usage(window))
        m = re.fullmatch(r"/api/proofs/(" + ID + r")", part)
        if m:
            window = q.get("window", ["1h"])[0]
            if window not in WINDOWS:
                return self.fail(400)
            interval = None
            if "from" in q or "to" in q:
                try:
                    first, last = float(q["from"][0]), float(q["to"][0])
                except (ValueError, KeyError):
                    return self.fail(400)
                if not 0 <= first <= last <= time.time() + 1:
                    return self.fail(400)
                interval = dict(first=first, last=last)
            proofs = office.proofs(m[1], window, interval=interval)
            return self.send(proofs) if proofs else self.fail()
        if part == "/api/overview":
            return self.send(office.snapshot(q.get("refresh") == ["1"]))
        m = re.fullmatch(r"/api/thread/(" + ID + r")", part)
        if m:
            detail = office.detail(m[1], q.get("refresh") == ["1"])
            return self.send(detail) if detail else self.fail()
        m = re.fullmatch(r"/(media|thumb|preview)/([a-f0-9]{28})", part)
        if m and office:
            handle = office.lib.find(m[2])
            if not handle:
                return self.fail()
            path, tid = handle
            kind = TYPES[path.suffix.lower()]
            if m[1] == "preview":
                if kind not in ("text", "page"):
                    return self.fail(403)
                with path.open("rb") as f:
                    raw = f.read(1100000)
                text = raw.decode("utf-8-sig", "replace")
                if kind == "page":
                    reader = SafePage(office.lib, path, tid, prefix)
                    reader.feed(text)
                    reader.close()
                    return self.send(
                        "".join(reader.parts).encode("utf-8"),
                        "text/html; charset=utf-8",
                        policy=PREVIEW,
                    )
                return self.send(dict(text=clean(text), partial=path.stat().st_size > len(raw)))
            if kind not in ("image", "audio", "video"):
                return self.fail(403)
            if m[1] == "thumb" and kind == "image":
                try:
                    return self.send(thumbnail(path, stamp(path)), "image/jpeg", policy=PREVIEW)
                except (ImportError, AttributeError, OSError, ValueError):
                    pass
            return self.stream(path)
        landing = "index.html" if office else "hub.html"
        static = landing if part == "/" else part.removeprefix("/")
        if static not in PUBLIC:
            return self.fail()
        path = BASE / "static" / static
        return self.send(
            path.read_bytes(),
            MIME.get(path.suffix) or mimetypes.guess_type(static)[0] or "application/octet-stream",
        )

    def demo_sidebar(self, office):
        snap = office.snapshot()
        roots = [
            dict(
                id=r["id"],
                name=r["name"],
                updated=r["updated"],
                project=DEMO,
                pinned=False,
                section="",
                group="",
            )
            for r in snap["threads"]
            if not r["parent"]
        ]
        return dict(
            home="",
            source=DEMO,
            sections=[],
            threads=roots,
            projects=[
                dict(snap["project"], count=len(roots), kind=DEMO, last=0),
                dict(key=INBOX, name="项目外会话", path="", count=0, kind=INBOX),
            ],
        )

    def stream(self, path):
        size = path.stat().st_size
        header = self.headers.get("Range")
        try:
            start, end = byte_range(header, size)
        except ValueError:
            return self.headers_for(
                416, "text/plain", 0, extra={"Content-Range": "bytes */" + str(size)}
            )
        remaining = end - start + 1
        fields = {"Accept-Ranges": "bytes"}
        if header:
            fields["Content-Range"] = f"bytes {start}-{end}/{size}"
        mime = (
            MIME.get(path.suffix.lower())
            or mimetypes.guess_type(path.name)[0]
            or "application/octet-stream"
        )
        with path.open("rb") as f:
            self.headers_for(206 if header else 200, mime, remaining, PREVIEW, fields)
            if self.command == "HEAD":
                return
            f.seek(start)
            while remaining > 0:
                chunk = f.read(min(remaining, 262144))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)


class Server(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, port, office=None, data_root=None, home=HOME):
        super().__init__(("127.0.0.1", port), Handler)
        self.office = office
        self.guard = threading.Lock()
        self.demo = None
        if office:
            self.catalog = Catalog(office.dir)
            self.instances = {self.catalog.home_key: office}
            self.data_root = office.storage / "projects"
        else:
            self.catalog = Catalog(Directory(data_root, home), data_root.parent / "folders.json")
            self.instances = {}
            self.data_root = data_root
        self.instance = instance_key(self.catalog.base.home, self.data_root)

    def workspace(self, key):
        if key == DEMO and self.catalog.standalone:
            with self.guard:
                if not self.demo:
                    from .demo import Example

                    self.demo = Example()
                return self.demo.office
        entry = self.catalog.lookup(key)
        if not entry:
            return None
        with self.guard:
            if key not in self.instances:
                local = self.data_root / key
                root = Path(entry["path"]) if entry["path"] else local
                # Opt-in metadata lives in the user's private settings. Never
                # execute or load configuration from a newly opened checkout.
                profile = local / "profile.json"
                config = json.loads(profile.read_text(encoding="utf-8-sig")) if profile.exists() else {}
                directory = Directory(root, self.catalog.base.home, config=config)
                self.catalog.bind(directory, key)
                self.instances[key] = Office(directory, local=local)
            return self.instances[key]

    def server_close(self):
        for workspace in getattr(self, "instances", {}).values():
            workspace.analysis.cancel()
        super().server_close()
        if getattr(self, "demo", None):
            self.demo.close()
            self.demo = None

    def handle_error(self, request, client_address):
        if sys.stderr:
            super().handle_error(request, client_address)


def instance_key(home, data_root):
    return path_key(home) + path_key(data_root)
