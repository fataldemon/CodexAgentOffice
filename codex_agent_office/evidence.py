"""Resolve files only from this project's published messages and its hand-off notes."""

import hashlib
import html
import os
import re
from html.parser import HTMLParser
from pathlib import Path
from threading import RLock
from urllib.parse import unquote

from .project import read_doc, native, stamp
from .streams import clean, plain

MEDIA = {
    "image": "png jpg jpeg webp gif avif",
    "video": "mp4 webm mov",
    "audio": "wav mp3 ogg m4a",
    "text": "md txt csv json py js ts cpp cc c h hpp cs lua ini usf glsl shader ps1 css xml toml yml yaml inl patch",
    "page": "html htm",
    "file": "pdf xlsx docx xls blend fbx glb gltf uasset umap zip 7z exr tga obj pptx cmd bat uproject svg walk",
}
TYPES = {"." + ext: k for k, v in MEDIA.items() for ext in v.split()}
URL = re.compile(r"!?\[([^\]\n]{0,165})\]\((?:<([^>\n]+)>|((?:[^()\n]|\([^()\n]*\))+))\)")
REPORT = re.compile(
    r"(?m)^[^\n【]{0,8}【(停工回报|阶段回报|阶段交件|在制同步|联调同步|试算进展|复现定位|在制定位|显卡错峰|时段预告|制作中|收件中)】[^\n]*"
)
SKIP = {
    ".git",
    ".aws",
    ".ssh",
    ".codex",
    ".env",
    ".vscode",
    ".idea",
    ".venv",
    "node_modules",
    "__pycache__",
}


def links(text):
    for m in URL.finditer(text):
        raw = (m[2] or m[3]).strip()
        if re.match(r"^(https?|codex|mailto|data|javascript|ftp):", raw, re.I):
            continue
        yield m[1][:95], raw


def resolve(raw, base):
    name = unquote(raw.split("#")[0].split("?")[0]).strip().strip("<>")
    if name.startswith("file:///"):
        name = name[8:]
    if name.startswith("sandbox:"):
        name = name[8:]
    if re.match(r"^/[a-zA-Z]:/", name):
        name = name[1:]
    name = re.sub(r":\d+(?::\d+)?$", "", name)
    if not name or name.startswith(("\\\\", "//")) or "\0" in name or not base:
        return None
    p = Path(name)
    if ":" in str(p)[len(p.drive) :]:
        return None
    return Path(os.path.abspath(base / p))


def reports(path):
    text = read_doc(path)
    marks = list(REPORT.finditer(text))
    items = []
    for i, m in enumerate(marks):
        body = text[0 if not i else m.start() : marks[i + 1].start() if i + 1 < len(marks) else None]
        fields = m[0].split("】", 1)[1].split("｜")
        # Short progress entries may begin with the timestamp instead of a team name.
        offset = 0 if len(fields) == 1 or re.search(r"\d{1,2}:\d\d", fields[0]) else 1
        title = fields[offset].strip()
        parts = [plain(clean(s)) for s in fields[offset + 1 :]]
        items.append(
            dict(
                kind=m[1],
                title=plain(clean(title)),
                done=parts[0] if parts else "",
                risk=parts[1] if len(parts) > 1 else "",
                next="｜".join(parts[2:]),
                _links=list(links(body)),
            )
        )
    return items


class Library:
    def __init__(self, roots, home, docs):
        self.roots = tuple(x.resolve() for x in roots)
        self.vis = (home / "visualizations").resolve()
        self.generated = (home / "generated_images").resolve()
        self.docs = docs
        self.paths = {}
        self.thread_roots = {}
        self.boundaries = ()
        self.memo = {}
        self.lock = RLock()

    def allowed(self, p, tid):
        if p is None or p.suffix.lower() not in TYPES:
            return False
        parts = p.parts
        if p.is_relative_to(self.generated):
            generated = p.relative_to(self.generated).parts
            return len(generated) == 2 and generated[0] == tid and TYPES[p.suffix.lower()] == "image"
        if p.is_relative_to(self.vis):
            parts = p.relative_to(self.vis).parts
        if any(part.lower() in SKIP or part.lower().startswith(".env") for part in parts):
            return False
        if re.search(
            r"(?i)(^|[.\-_])(credentials?|auth|passwd|passwords?|tokens?|secrets?|api[_-]?keys?|cookies?)([.\-_]|$)",
            p.name,
        ):
            return False
        if any(p.is_relative_to(base) for base in self.boundaries):
            return False
        if any(p.is_relative_to(base) for base in self.roots + self.thread_roots.get(tid, ())):
            return True
        # Additional proof captured in a per-thread visualization directory.
        return p.is_relative_to(self.vis) and tid in p.relative_to(self.vis).parts

    def register(self, p, tid):
        if not self.allowed(p, tid):
            return None
        try:
            p = p.resolve(strict=True)
            if not self.allowed(p, tid) or not p.is_file():
                return None
            stat = p.stat()
        except (OSError, ValueError, RuntimeError):
            return None
        token = hashlib.sha256((tid + "\n" + str(p)).encode("utf8")).hexdigest()[:28]
        with self.lock:
            self.paths[token] = (p, tid)
        return dict(
            key=token,
            name=p.name,
            path=str(p),
            kind=TYPES[p.suffix.lower()],
            size=stat.st_size,
            modified=stat.st_mtime,
        )

    def find(self, token):
        with self.lock:
            v = self.paths.get(token)
        if not v:
            return None
        p, tid = v
        try:
            if p.resolve(strict=True) == p and self.allowed(p, tid) and p.is_file():
                return p, tid
        except (OSError, ValueError, RuntimeError):
            pass
        return None

    def report(self, row):
        name = row["report"]
        if not name:
            return None, []
        path = self.docs / (name + ".md")
        st = stamp(path)
        if self.memo.get(name, (None,))[0] != st:
            self.memo[name] = (st, reports(path))
        return path, self.memo[name][1]

    def activity(self, row, events, since, now, limit=10):
        """File timestamps are leads for review, never authorship or completion."""
        tid = row["id"]
        path, notes = self.report(row)
        updated = path and since <= stamp(path)[0] / 1e9 <= now
        files = {}

        def include(raw, label, base, source):
            try:
                f = self.register(resolve(raw, base), tid)
            except (ValueError, RuntimeError, OSError):
                return
            if f and since <= f["modified"] <= now:
                files.setdefault(
                    f["key"],
                    dict(**f, source=source, caption=clean(label)[:95] or f["name"], ts=f["modified"]),
                )

        if updated:
            include(str(path), "本组专项回报", path.parent, "本组回报")
        if notes:
            for label, raw in notes[0]["_links"][:60]:
                include(raw, label, path.parent, "回报关联")
        for event in events:
            if event["kind"] == "view" and since <= event["ts"] <= now:
                for name in event.get("files", []):
                    include(native(name), "", row["_cwd"], "查看过的图片")
        return sorted(files.values(), key=lambda f: -f["modified"])[:limit]

    def collect(self, row, events):
        tid = row["id"]
        path, notes = self.report(row)
        assets = {}
        cache = {}

        def add(raw, label, base, origin, ts=0):
            key = (str(base), raw)
            if key not in cache:
                try:
                    p = resolve(raw, base)
                    cache[key] = self.register(p, tid)
                except (OSError, ValueError, RuntimeError):
                    cache[key] = None
            a = cache[key]
            if not a:
                return None
            k = a["key"]
            if k not in assets:
                assets[k] = dict(
                    **a, caption=clean(label)[:100] or a["name"], source=origin, ts=ts or a["modified"]
                )
            return k

        # Recent, explicitly shared links take precedence over implementation traces.
        for e in events:
            if e["kind"] in ("message", "final"):
                keys = []
                for label, raw in links(e["text"]):
                    key = add(
                        raw,
                        label,
                        row["_cwd"],
                        "会话交付" if e["kind"] == "final" else "进度附件",
                        e["ts"],
                    )
                    if key and key not in keys:
                        keys.append(key)
                if keys:
                    e["assets"] = keys
        records = []
        for i, n in enumerate(notes):
            record = {k: v for k, v in n.items() if not k.startswith("_")}
            keys = []
            for caption, raw in n["_links"][:60]:
                key = add(raw, caption, path.parent, "专项回报" if i == 0 else "历次回报")
                if key and key not in keys:
                    keys.append(key)
            records.append(dict(**record, assets=keys))
        if path:
            add(str(path), "完整专项回报", path.parent, "专项原文")
        for e in events:
            if e["kind"] in ("change", "view"):
                origin = (
                    "查看过的图片"
                    if e["kind"] == "view"
                    else "本轮改动"
                    if e["turn"] == row.get("turn")
                    else "历史改动"
                )
                keys = []
                for raw in e.get("files", []):
                    key = add(native(raw), "", row["_cwd"], origin, e["ts"])
                    if key and key not in keys:
                        keys.append(key)
                        if e["kind"] == "change" and "change" not in assets[key]:
                            assets[key]["change"] = origin
                            assets[key]["changeTime"] = e["ts"]
                            if assets[key]["source"] == "查看过的图片":
                                assets[key]["source"] = origin
                if keys:
                    e["assets"] = keys

        # Preview the version on disk. Sharing an old file again must not promote
        # it above a newer one, even when both were posted on the same day.
        ordered = sorted(
            assets.values(), key=lambda f: (-f["modified"], -f["ts"], f["name"].casefold())
        )
        position = {a["key"]: i for i, a in enumerate(ordered)}
        for entry in [*events, *records]:
            if entry.get("assets"):
                entry["assets"].sort(key=position.__getitem__)
        return records, ordered


class SafePage(HTMLParser):
    """Static, script-free HTML preview. No network, forms or active embedded documents."""

    omit = {
        "iframe",
        "object",
        "script",
        "svg",
        "form",
        "template",
        "audio",
        "video",
        "noscript",
        "canvas",
        "title",
    }
    keep = set(
        "div section header footer article nav aside main figure figcaption picture img p span table tr thead tbody td th tfoot ul ol li dl dt dd h1 h2 h3 h4 h5 h6 blockquote pre code br hr em strong small i u b s sub sup details summary a style label time button".split()
    )

    def __init__(self, lib, path, tid, prefix=""):
        super().__init__(convert_charrefs=True)
        self.prefix = prefix
        self.lib, self.base, self.tid = lib, path.parent, tid
        self.parts = [
            '<!doctype html><meta charset="UTF-8"><style>:root{--scale:.5}body{font:16px/1.6 system-ui;margin:18px}img{max-width:100%}pre{white-space:pre-wrap}</style>'
        ]
        self.skip = []
        self.in_style = False

    def resource(self, raw, base, kind):
        if not raw or re.match(r"^(?:[a-z]+:|//|\\\\)", raw, re.I):
            return None
        try:
            path = resolve(raw, base)
            if path is None or TYPES.get(path.suffix.lower()) != kind:
                return None
            return self.lib.register(path, self.tid)
        except (OSError, RuntimeError, ValueError):
            return None

    def css(self, text, base):
        def url(m):
            resource = self.resource(m[1].strip().strip("'\""), base, "image")
            return 'url("' + self.prefix + "/media/" + resource["key"] + '")' if resource else "none"

        text = re.sub(r"url\(([^)\n]*)\)", url, text, flags=re.I)
        return re.sub(r"@import[^;]*;", "", text, flags=re.I).replace("<", r"\3c ")

    def handle_starttag(self, tag, attrs):
        if tag in self.omit:
            self.skip.append(tag)
        if not self.skip and tag == "link":
            info = dict(attrs)
            href = info.get("href") or ""
            if info.get("rel") == "stylesheet" and href.split("?")[0].lower().endswith(".css"):
                asset = self.resource(href, self.base, "text")
                if asset and asset["size"] <= 300000:
                    path = Path(asset["path"])
                    self.parts.append("<style>" + self.css(read_doc(path), path.parent) + "</style>")
            return
        if self.skip or tag not in self.keep:
            return
        self.in_style = tag == "style"
        values = []
        for key, value in attrs:
            if not value:
                continue
            if tag == "img" and key == "src":
                f = self.resource(value, self.base, "image")
                if f:
                    values.append('src="' + self.prefix + "/media/" + f["key"] + '"')
            elif key in ("class", "id", "alt", "colspan", "rowspan", "style"):
                style = self.css(value, self.base) if key == "style" else value
                values.append(key + '="' + html.escape(style, quote=True) + '"')
        self.parts.append("<" + tag + " " + " ".join(values) + ">")

    def handle_endtag(self, tag):
        if self.skip:
            if tag == self.skip[-1]:
                self.skip.pop()
        elif tag in self.keep:
            self.parts.append("</" + tag + ">")
            self.in_style = False

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(self.css(data, self.base) if self.in_style else html.escape(data))
