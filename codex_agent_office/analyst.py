"""One explicit, preview-bound analysis at a time per project. No agent dispatch."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
from uuid import uuid4

from .briefing import PROTECTED, SCHEMA, encode, prepare
from .roles import short


def executable():
    # Only a native executable, never a project-local wrapper, shell command or browser path.
    name = "codex.exe" if os.name == "nt" else "codex"
    for folder in os.get_exec_path():
        base = Path(folder.strip('"'))
        if not base.is_absolute() or base == Path.cwd():
            continue
        binary = base / name
        if binary.is_file() and os.access(binary, os.X_OK):
            return binary.resolve()
    return None


def command(binary, schema, output):
    return [
        str(binary),
        "exec",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "--ignore-user-config",
        "--no-read-memories",
        "--no-subagents",
        "--web-search",
        "disabled",
        "--disable",
        "shell_tool",
        "--disable",
        "unified_exec",
        "--disable",
        "apps",
        "--disable",
        "hooks",
        "--disable",
        "multi_agent_v2",
        "--disable",
        "view_image",
        "--disable",
        "image_generation",
        "--disable",
        "goals",
        "-c",
        "project_doc_max_bytes=0",
        "--color",
        "never",
        "--output-schema",
        str(schema),
        "--output-last-message",
        str(output),
        "-",
    ]


def parse_reply(raw):
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        raise ValueError("请提供完整的分析 JSON，原有结果未改动。") from None


class Analysis:
    def __init__(self, folder):
        self.path = folder / "analysis.json"
        self.lock = threading.RLock()
        self.pending = None
        self.job = {}
        self.process = None
        self.revision = ""
        self.enabled = True
        self.records = {}
        try:
            stored = json.loads(self.path.read_text(encoding="utf-8"))
            self.records = stored["records"]
            self.enabled = stored["labels"]
            self.revision = stored["revision"]
        except FileNotFoundError:
            pass

    def decorate(self, rows):
        # Preserve explicit titles, local corrections and project-provided labels.
        usable = {
            k: rec
            for k, rec in self.records.items()
            if k in rows and all(not i["sender"] or i["sender"] in rows for i in rec["evidence"])
        }
        protected = {k for k, row in rows.items() if row["labelSource"] in PROTECTED}
        used = {
            row["label"].casefold()
            for k, row in rows.items()
            if k in protected or not usable.get(k, {}).get("label")
        }
        for k, row in sorted(rows.items(), key=lambda kv: (kv[1]["created"], kv[0])):
            note = usable.get(k)
            if not note:
                continue
            row["insight"] = {f: note[f] for f in ("label", "duty", "tags", "recent", "at", "updated")}
            if not self.enabled or k in protected or not note["label"]:
                continue
            label = note["label"]
            suffix = 1
            while label.casefold() in used:
                suffix += 1
                label = short(note["label"], 11 - len(str(suffix))) + "·" + str(suffix)
            used.add(label.casefold())
            row["label"] = row["defaultLabel"] = label
            row["labelSource"] = row["defaultLabelSource"] = "Codex 分析"

    def status(self, office):
        with self.lock:
            binary = executable()
            rows = office.items
            records = {}
            for k, rec in self.records.items():
                if k not in rows:
                    continue
                # A participant may have been moved to a different project since analysis.
                proof = [i for i in rec["evidence"] if not i["sender"] or i["sender"] in rows]
                if len(proof) != len(rec["evidence"]):
                    continue
                records[k] = dict(
                    rec,
                    relations=[
                        r for r in rec["relations"] if r["from"] in rows or r["from"] == "author"
                    ],
                )
            return dict(
                records=records,
                labels=self.enabled,
                revision=self.revision,
                cli=str(binary or ""),
                job=dict(self.job),
            )

    def publish(self, office, records, enabled):
        # Commit a complete result atomically. Never touch seats.json or a workflow.
        revision = uuid4().hex
        body = dict(records=records, revision=revision, labels=enabled)
        self.path.parent.mkdir(exist_ok=True, parents=True)
        temp = self.path.with_suffix(".new")
        temp.write_text(encode(body), encoding="utf8")
        temp.replace(self.path)
        self.enabled, self.revision, self.records = enabled, revision, records
        office.last_scan = office.last_directory = -100
        office.cache.clear()

    def finish(self, office, packet, results, origin):
        now = time.time()
        with office.lock, self.lock:
            if self.pending is not packet or self.job.get("state") == "cancelling":
                return
            if not packet.ids.keys() <= office.items.keys():
                raise ValueError("分析期间会话目录发生变化，请重新选择。")
            records = dict(self.records)
            sampled = {k: [] for k in packet.ids}
            for proof in packet.evidence.values():
                sampled[proof["target"]].append(proof)
            for tid in packet.ids:
                if tid in packet.empty and records.get(tid, {}).get("duty"):
                    # Missing logs must not erase a prior summary.
                    continue
                data = results.get(tid) or dict(
                    label="", tags=[], duty="", recent="", relations=[], evidence=[]
                )
                # An omitted sender is outside the scope of this review. An older
                # excerpt can also fall out of the bounded window between reviews.
                # Neither case authorizes silently erasing a link or resending its text.
                prior = []
                for link in records.get(tid, {}).get("relations", []):
                    if link["from"] not in packet.ids and link["from"] != "author":
                        prior.append(link)
                    elif link["proof"] not in sampled[tid]:
                        phase = "history" if link["phase"] == "history" else "uncertain"
                        prior.append(dict(link, phase=phase, retained=True))
                data = dict(data, relations=data["relations"] + prior)
                records[tid] = dict(data, at=now, updated=packet.rows[tid]["updated"], method=origin)
            self.publish(office, records, self.enabled)
            self.pending = None
            self.job = dict(state="done", count=len(results), missing=len(packet.empty))

    def change(self, office, body):
        if not isinstance(body, dict):
            raise ValueError("请先选择分析范围。")
        act = body.get("action")
        if act == "preview":
            with self.lock:
                self.idle()
            packet = prepare(office, body.get("ids"))
            with self.lock:
                self.idle()
                self.pending = packet
                self.job = {}
                return packet.preview()
        if act == "cancel":
            self.cancel()
            return self.status(office)
        with office.lock, self.lock:
            self.idle()
            if act in ("labels", "clear"):
                if body.get("revision") != self.revision:
                    raise ValueError("分析结果已变化，请重新打开。")
                if act == "labels":
                    self.publish(office, self.records, body.get("enabled") is True)
                else:
                    self.publish(office, {}, self.enabled)
                    self.job = {}
                    self.pending = None
                return self.status(office)
            packet = self.pending
            if (
                not packet
                or body.get("packet") != packet.token
                or not packet.ids.keys() <= office.items.keys()
            ):
                raise ValueError("材料已失效，请重新预览本项目的会话。")
            if act == "import":
                data = packet.validate(parse_reply(body.get("text")))
                self.finish(office, packet, data, "import")
            elif act == "run" and body.get("confirmUsage") is True:
                binary = executable()
                if not binary or str(binary) != body.get("cli"):
                    raise ValueError("找不到预览时的 Codex CLI，可复制材料到现有对话后导入。")
                groups = list(packet.groups())
                if not groups:
                    raise ValueError("选中的会话还没有可读正文。")
                self.job = dict(state="running", step=1, total=len(groups), started=time.time())
                threading.Thread(
                    target=self.run, args=(office, packet, groups, binary, self.job), daemon=True
                ).start()
            else:
                raise ValueError("需要确认分析范围及用量。")
            return self.status(office)

    def idle(self):
        if self.job.get("state") in ("running", "cancelling"):
            raise ValueError("本项目正在分析中。")

    def cancel(self):
        with self.lock:
            if self.job.get("state") == "running":
                self.job["state"] = "cancelling"
                if self.process and self.process.poll() is None:
                    self.process.terminate()

    def run(self, office, packet, groups, binary, job):
        results = {}
        error = ""
        try:
            for pos, aliases in enumerate(groups, 1):
                with self.lock:
                    if self.job["state"] == "cancelling":
                        return
                    self.job["step"] = pos
                body = self.invoke(binary, office.dir.home, packet.prompt(aliases))
                results.update(packet.validate(body, aliases))
            office.refresh()
            self.finish(office, packet, results, "cli")
        except ValueError as exc:
            error = str(exc)
        except subprocess.TimeoutExpired:
            error = "本批分析超时。可缩小范围再试，先前结果保留。"
        except (OSError, subprocess.SubprocessError, RuntimeError):
            error = "无法运行 Codex 或保存结果。请核对 CLI 登录、版本和本机目录。"
        finally:
            with self.lock:
                if self.job is job:
                    self.process = None
                if job is self.job and job["state"] == "cancelling":
                    self.job = dict(state="cancelled")
                elif job is self.job and job["state"] == "running":
                    self.job = dict(state="failed", error=error or "未得到完整结果，先前分析保留。")

    def invoke(self, binary, home, prompt):
        # Pass the snapshot by stdin. The ephemeral CLI runs outside all project folders.
        with tempfile.TemporaryDirectory(prefix="office-analysis-") as tmp:
            schema, output = Path(tmp) / "schema.json", Path(tmp) / "answer.json"
            schema.write_text(encode(SCHEMA), encoding="utf8")
            env = {
                k: v for k, v in os.environ.items() if not k.upper().startswith(("CODEX_", "OPENAI_"))
            }
            env["CODEX_HOME"] = str(home)
            with self.lock:
                if self.job["state"] == "cancelling":
                    raise ValueError("已取消")
                p = self.process = subprocess.Popen(
                    command(binary, schema, output),
                    cwd=tmp,
                    env=env,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            try:
                _, err = p.communicate(prompt.encode("utf8"), timeout=600)
            except subprocess.TimeoutExpired:
                p.kill()
                p.communicate()
                raise
            finally:
                with self.lock:
                    if self.process is p:
                        self.process = None
            if p.returncode or not output.exists():
                # stderr may echo the prompt, identity or tool output. Never return or store it.
                message = err.lower()
                if b"unexpected argument" in message or b"unknown feature" in message:
                    raise ValueError("本机 CLI 不支持所需的隔离选项，请更新或复制材料到 Codex。")
                if any(
                    x in message for x in [b"quota", b"usage limit", b"rate limit", b"429 too many"]
                ):
                    raise ValueError("Codex 用量受限。没有自动重试或改用其他账户。")
                raise ValueError("未收到 Codex 的结果。请核对本机 Codex CLI 登录和网络，或手动导入。")
            return parse_reply(output.read_text(encoding="utf8"))
