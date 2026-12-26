"""Named, local workflow diagrams. Nothing here communicates with Codex."""

import csv
import io
import json
import re
import sqlite3
import time
from contextlib import closing
from graphlib import CycleError, TopologicalSorter
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from .evidence import links, resolve
from .project import ID, LINK, read_doc
from .streams import clean, plain

KINDS = ("assign", "collaborate", "review", "report")
STATES = ("recorded", "planned", "doing", "waiting", "review", "returned", "verified", "author", "done")
PRIORITIES = ("normal", "high", "urgent")
KEY = re.compile("[a-f0-9]{32}")
CHANNELS = ("notify", "asset")


class Conflict(Exception):
    """Another window has already saved or removed this version."""


def checkpoints(text, file, specs, library, tid):
    """Only cite marked decisions from the project log, never infer status from a live turn."""
    results = []
    for spec in specs:
        marker = "**" + spec["marker"] + "**"
        for line in text.splitlines():
            if not line.startswith(marker) or spec.get("contains", "") not in line:
                continue
            files = {}
            for caption, raw in links(line):
                item = library.register(resolve(raw, file.parent), tid)
                if item:
                    item.update(caption=clean(caption) or item["name"], source="原文证据")
                    files[item["key"]] = item
            results.append(
                dict(
                    title=spec["marker"],
                    note=plain(clean(line[len(marker) :])),
                    state=spec.get("state"),
                    files=sorted(files.values(), key=lambda a: -a["modified"]),
                )
            )
            break
    return results


def exchange_reference(root, config, reports, library, tid):
    """Illustrative connections, independent of task ownership and the reporting hierarchy."""
    if not config or "## " + config["section"] not in read_doc(root / config["rules"]):
        return {}, {}

    def document(title, path):
        item = library.register(root / path, tid)
        if item:
            item.update(caption=title, source="组间资料")
        return item

    guide = dict(
        rules=document("组间通报与资产取用", config["rules"]),
        album=document("项目图册", config["album"]),
        sources={k: document(*v) for k, v in config["sources"].items()},
        assets=[],
    )
    for row in csv.DictReader(io.StringIO(read_doc(root / config["index"]))):
        owner = row.get("组别") or ""
        group = reports.get(config["owners"].get(owner, owner))
        if row.get("编号"):
            guide["assets"].append(
                dict(
                    code=row["编号"],
                    title=row.get("名称", ""),
                    owner=owner,
                    group=group["id"] if group else "",
                    section=row.get("分册", ""),
                    stage=row.get("状态", ""),
                )
            )
    networks = {}
    for kind in CHANNELS:
        nodes, records = {}, []
        for a, b, title, code, version, ask, reply in config[kind]:
            if a not in reports or b not in reports:
                continue
            for role in (a, b):
                row = reports[role]
                nodes[row["id"]] = dict(id=row["id"], name=row["name"], x=0, y=0)
            key = uuid5(NAMESPACE_URL, "/".join((kind, a, b, code, title))).hex
            records.append(
                {
                    "id": key,
                    "from": reports[a]["id"],
                    "to": reports[b]["id"],
                    "title": title,
                    "code": code,
                    "version": version,
                    "ask": ask,
                    "reply": reply,
                    "example": True,
                }
            )
        networks[kind] = dict(nodes=list(nodes.values()), links=records)
    return networks, guide


def roster_reference(directory, items, library, config):
    """Read only explicit assignments under the configured heading, never infer from a spawn."""
    if not config or not directory.profile:
        return {}
    file = directory.root / config["file"]
    text = read_doc(file)
    section = text.partition("## " + config["section"])[2].partition("\n## ")[0]
    reports = {r["report"]: r for r in items.values() if r["report"]}
    sender = reports.get(config["sender"])
    if not sender or not section:
        return {}
    nodes, routes = {}, []

    def record(row, title, notes, accept=""):
        if not row or row == sender:
            return
        for person in [sender, row]:
            nodes[person["id"]] = dict(id=person["id"], name=person["name"], x=0, y=0)
        key = row["id"].replace("-", "")
        task = dict(
            id=key, title=title, notes=notes, accept=accept, state="recorded", priority="normal"
        )
        routes.append(
            {"id": key, "from": sender["id"], "to": row["id"], "kind": "assign", "tasks": [task]}
        )

    lines = section.splitlines()
    for line in lines:
        if not line.startswith("| ["):
            continue
        cells = [part.strip() for part in line.strip().strip("|").split("|")]
        if len(cells) != 3:
            continue
        link = LINK.search(cells[0])
        row = (
            items.get(link[1]) if link else reports.get(Path(cells[0].rstrip(")").split("(")[-1]).stem)
        )
        if row and row["report"] in config["titles"] and row["id"] not in nodes:
            record(row, config["titles"][row["report"]], cells[1], cells[2])
    for extra in config.get("extra", []):
        row = reports.get(extra["receiver"])
        if (
            row
            and row["id"] not in nodes
            and any(
                extra["marker"] in line and "codex://threads/" + row["id"] in line for line in lines
            )
        ):
            record(row, extra["title"], extra["notes"])
    if not routes:
        return {}
    policy = dict(
        lead=sender["id"],
        owners={reports[k]["id"]: "author" for k in config.get("direct", []) if k in reports},
    )
    # Handoffs are separate from assignment. Link only tasks present in this source.
    by_group = {items[r["to"]]["report"]: r["tasks"][0] for r in routes}
    for group, step in config.get("steps", {}).items():
        if group in by_group:
            by_group[group]["plan"] = {
                **step,
                "needs": [by_group[k]["id"] for k in step.get("needs", []) if k in by_group],
            }
    entries = {}
    for group, specs in config.get("checkpoints", {}).items():
        if group not in by_group:
            continue
        task = by_group[group]
        found = checkpoints(text, file, specs, library, sender["id"])
        if found:
            entries[task["id"]] = found
            if found[0]["state"] in STATES:
                task["state"] = found[0]["state"]
    networks, guide = exchange_reference(
        directory.root, config.get("exchange"), reports, library, sender["id"]
    )
    source = library.register(file, sender["id"])
    if source:
        source.update(caption=file.name, source="派工原文")
    return {
        "reference": dict(
            id="reference",
            revision=0,
            name=config["name"],
            nodes=list(nodes.values()),
            routes=routes,
            policy=policy,
            networks=networks,
            basis=True,
        ),
        "guidance": config.get("guidance", ""),
        "entries": entries,
        "exchange": guide,
        "source": source,
    }


def identifier(value):
    if not isinstance(value, str) or not KEY.fullmatch(value):
        raise ValueError("无效的工作流标识")
    return value


def field(obj, key, size, required=False):
    s = obj.get(key, "")
    if not isinstance(s, str) or len(s) > size or (required and not s.strip()):
        raise ValueError("请检查标题或说明长度")
    return s.strip()


def parts(obj, key):
    values = obj.get(key)
    if not isinstance(values, list) or not all(isinstance(item, dict) for item in values):
        raise ValueError("缺少工作流内容")
    return values


def policy_of(policy, people):
    """Local reporting preferences have no effect on Codex permissions."""
    if not isinstance(policy, dict) or not isinstance(policy.get("owners"), dict):
        raise ValueError("请检查派工范围")
    lead, owners = field(policy, "lead", 90), policy["owners"]
    if lead and lead not in people:
        raise ValueError("请重新选择统筹会话")
    for receiver, source in owners.items():
        if receiver not in people or receiver == "author" or not isinstance(source, str):
            raise ValueError("找不到接收会话")
        if source == receiver or (source != "open" and source not in people):
            raise ValueError("请检查指定派工人")
    return dict(lead=lead, owners=owners)


def review_record(entry):
    state = field(entry, "state", 16)
    if state not in ("review", "returned", "verified", "author", "done"):
        raise ValueError("请检查回报状态")
    result = dict(
        state=state,
        stamp=field(entry, "stamp", 32, True),
        version=field(entry, "version", 120),
        note=field(entry, "note", 2048, True),
        owner=field(entry, "owner", 256),
        by=field(entry, "by", 256),
    )
    if "proof" in entry:
        proof = entry["proof"]
        if not isinstance(proof, dict) or not re.fullmatch(ID, field(proof, "thread", 36)):
            raise ValueError("请重新选择交付证据")
        if not re.fullmatch("[0-9a-f]{28}", field(proof, "key", 28)) or not isinstance(
            proof.get("modified"), int
        ):
            raise ValueError("请重新选择交付证据")
        result["proof"] = dict(
            thread=proof["thread"],
            key=proof["key"],
            modified=proof["modified"],
            caption=field(proof, "caption", 360, True),
        )
    return result


def plan_of(p, people):
    if not isinstance(p, dict) or not isinstance(p.get("needs", []), list):
        raise ValueError("请检查交接顺序")
    reviewer, pace = field(p, "reviewer", 90), p.get("pace", "any")
    if reviewer and reviewer not in people:
        raise ValueError("请重新选择验收人")
    if pace not in ("any", "serial", "parallel"):
        raise ValueError("请检查资源安排")
    return dict(
        needs=list(dict.fromkeys(identifier(i) for i in p.get("needs", []))),
        handoff=field(p, "handoff", 1024),
        blocker=field(p, "blocker", 512),
        reviewer=reviewer,
        pace=pace,
        signoff=p.get("signoff") is True,
        records=[review_record(e) for e in parts(p, "records")] if "records" in p else [],
    )


def seats_of(graph, names):
    seats = {}
    for node in parts(graph, "nodes"):
        tid = node.get("id")
        if not isinstance(tid, str) or tid not in names or tid in seats:
            raise ValueError("会话已变更，请重新选择本项目的工位")
        x, y = node.get("x"), node.get("y")
        if not all(
            isinstance(v, int) and not isinstance(v, bool) and abs(v) <= 1_000_000 for v in [x, y]
        ):
            raise ValueError("请重新排列工位")
        seats[tid] = dict(id=tid, name=names[tid], x=x, y=y)
    return seats


def exchanges_of(graph, names):
    if not isinstance(graph, dict):
        raise ValueError("请检查组间记录")
    seats = seats_of(graph, names)
    records = {}
    for link in parts(graph, "links"):
        key = identifier(link.get("id"))
        a, b = link.get("from"), link.get("to")
        if key in records or not all(isinstance(v, str) and v in seats for v in [a, b]) or a == b:
            raise ValueError("通报或取件需要两个不同的会话")
        records[key] = {
            "id": key,
            "from": a,
            "to": b,
            "example": link.get("example") is True,
            "title": field(link, "title", 120, True),
            "code": field(link, "code", 160),
            "version": field(link, "version", 180),
            "ask": field(link, "ask", 2048),
            "reply": field(link, "reply", 2048),
        }
    return dict(nodes=list(seats.values()), links=list(records.values()))


def checked(doc, available, prior):
    """The persisted document contains layout, labels and manual tasks only."""
    clean = dict(name=field(doc, "name", 80, True), basis=doc.get("basis") is True, nodes=[], routes=[])
    names = {n["id"]: n["name"] for n in prior.get("nodes", [])}
    names.update(
        {n["id"]: n["name"] for graph in prior.get("networks", {}).values() for n in graph["nodes"]}
    )
    names.update({k: v["name"] for k, v in available.items()})
    names["author"] = "项目负责人"
    if "networks" in doc:
        nets = doc["networks"]
        if not isinstance(nets, dict):
            raise ValueError("请检查组间记录")
        clean["networks"] = {k: exchanges_of(nets[k], names) for k in CHANNELS if k in nets}
    old = prior.get("policy", {})
    people = set(names) | set(old.get("owners", {})) | set(old.get("owners", {}).values())
    people.add(old.get("lead", ""))
    people.update(
        t.get("plan", {}).get("reviewer", "") for r in prior.get("routes", []) for t in r["tasks"]
    )
    people.difference_update({"", "open"})
    if "policy" in doc:
        clean["policy"] = policy_of(doc["policy"], people)
    dependencies = {}
    ids = seats_of(doc, names)
    clean["nodes"] = list(ids.values())
    pairs, links, jobs = set(), set(), set()
    for route in parts(doc, "routes"):
        a, b = route.get("from"), route.get("to")
        key = identifier(route.get("id"))
        if not all(isinstance(v, str) and v in ids for v in [a, b]) or a == b:
            raise ValueError("请选择两个不同的会话")
        if key in links or (a, b) in pairs or route.get("kind") not in KINDS:
            raise ValueError("同一方向只需一条连线，可以继续添加任务")
        links.add(key)
        pairs.add((a, b))
        tasks = []
        for t in parts(route, "tasks"):
            task_id = identifier(t.get("id"))
            if task_id in jobs or t.get("state") not in STATES or t.get("priority") not in PRIORITIES:
                raise ValueError("请检查任务状态和优先级")
            jobs.add(task_id)
            tasks.append(
                dict(
                    id=task_id,
                    title=field(t, "title", 120, True),
                    notes=field(t, "notes", 4096),
                    accept=field(t, "accept", 2048),
                    state=t["state"],
                    priority=t["priority"],
                )
            )
            if "origin" in t:
                tasks[-1]["origin"] = field(t, "origin", 112, True)
            if "plan" in t:
                plan = plan_of(t["plan"], people)
                tasks[-1]["plan"] = plan
                dependencies[task_id] = plan["needs"]
        clean["routes"].append({"id": key, "from": a, "to": b, "kind": route["kind"], "tasks": tasks})
    if any(key not in jobs for keys in dependencies.values() for key in keys):
        raise ValueError("前置任务已移除，请检查交接顺序")
    try:
        TopologicalSorter(dependencies).prepare()
    except CycleError:
        raise ValueError("前置任务形成循环，请调整先后顺序") from None
    return clean


class WorkspaceFlows:
    """One local database per project, with optimistic revisions per diagram."""

    def __init__(self, folder):
        self.path = folder / "workflows.sqlite3"

    def all(self):
        if not self.path.exists():
            return []
        with closing(sqlite3.connect(self.path)) as db:
            return [
                dict(json.loads(body), id=key, revision=rev, updated=stamp)
                for key, rev, stamp, body in db.execute(
                    "SELECT id,revision,updated,body FROM flows ORDER BY updated DESC"
                )
            ]

    @staticmethod
    def _write(db, key, rev, doc):
        stamp = time.time()
        db.execute(
            "INSERT OR REPLACE INTO flows VALUES (?,?,?,?)",
            (key, rev + 1, stamp, json.dumps(doc, ensure_ascii=False)),
        )
        return dict(doc, id=key, revision=rev + 1, updated=stamp)

    def change(self, doc, items, plans):
        if not isinstance(doc, dict) or doc.get("action") not in ("save", "delete"):
            raise ValueError("请选择保存或删除")
        key = identifier(doc.get("id"))
        rev = doc.get("revision")
        if not isinstance(rev, int) or isinstance(rev, bool) or rev < 0:
            raise ValueError("缺少版本号")
        self.path.parent.mkdir(exist_ok=True, parents=True)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS flows(id TEXT PRIMARY KEY, revision INTEGER, updated REAL, body TEXT)"
            )
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT revision,body FROM flows WHERE id=?", (key,)).fetchone()
            if rev != (row[0] if row else 0):
                raise Conflict
            if doc["action"] == "delete":
                if not row:
                    raise Conflict
                db.execute("DELETE FROM flows WHERE id=?", (key,))
                return {"deleted": key}
            available = {**items, **{"seat-" + k: v for k, v in plans.items()}}
            clean = checked(doc, available, json.loads(row[1]) if row else {})
            return self._write(db, key, rev, clean)

    def bind(self, plan, tid, name):
        """Carry links over when an explicitly selected reservation becomes a real seat."""
        if not plan or not self.path.exists():
            return
        old = "seat-" + plan
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            for key, rev, body in db.execute("SELECT id,revision,body FROM flows").fetchall():
                if old not in body:
                    continue
                doc = json.loads(body)
                nodes = {n["id"]: n for n in doc["nodes"]}
                # Merging two nodes could change or lose tasks. Keep both for manual review.
                policy = doc.get("policy", {})
                owners = policy.get("owners", {})
                if (old in nodes and tid in nodes) or (old in owners and tid in owners):
                    continue
                if old in nodes:
                    nodes[old].update(id=tid, name=name)
                for network in doc.get("networks", {}).values():
                    peers = {n["id"]: n for n in network["nodes"]}
                    if old in peers and tid not in peers:
                        peers[old].update(id=tid, name=name)
                        for link in network["links"]:
                            for end in ("from", "to"):
                                if link[end] == old:
                                    link[end] = tid
                if policy.get("lead") == old:
                    policy["lead"] = tid
                if old in owners:
                    owners[tid] = owners.pop(old)
                for receiver in list(owners):
                    if owners[receiver] == old:
                        owners[receiver] = tid
                    if owners[receiver] == receiver:
                        del owners[receiver]
                for route in doc["routes"]:
                    for task in route["tasks"]:
                        if task.get("plan", {}).get("reviewer") == old:
                            task["plan"]["reviewer"] = tid
                    for end in ("from", "to"):
                        if route[end] == old:
                            route[end] = tid
                self._write(db, key, rev, doc)
