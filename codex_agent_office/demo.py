"""An opt-in, ephemeral workspace. These are invented local events, not live sessions."""

import json
import sqlite3
import tempfile
import time
from contextlib import closing
from pathlib import Path
from uuid import UUID

from .office import Office
from .project import Directory
from .workspaces import DEMO

# Team, parent row, type, event text, output file, is still active in the example.
TEAM = [
    ("项目统筹", None, "root", "首页原型已交，等路线数据到齐后一起复核。", "交付清单.md", True),
    ("页面设计", None, "root", "完成新版首页，给行程卡增加了步行时间。", "海岸线.html", False),
    ("路线数据", None, "root", "正在核对三段公交路线的换乘时间。", None, True),
    ("发布检查", None, "root", "已完成手机布局复核，尚缺离线地图。", "检查记录.md", False),
    ("界面文案", 1, "agent", "精简了手机版标题和说明文字。", "文案.md", False),
    ("时刻核对", 2, "agent", "已核对两条线路，正在确认最后一班车。", None, True),
    ("数据清理", 2, "agent", "合并了重复站名，导出清单。", "车站.csv", False),
    ("周末版讨论", 0, "side", "先保留一日路线，周末版另排。", None, False),
]
FILES = {
    "交付清单.md": "# 青屿旅行 · 试运行\n\n- [x] 首页与文案\n- [ ] 路线数据\n- [ ] 离线地图复核\n",
    "文案.md": "# 出发吧，沿着海岸线\n\n从老渡口到灯塔，步行 42 分钟。沿途有三处休息点。",
    "车站.csv": "顺序,站点,步行分钟\n01,老渡口,12\n02,风铃巷,18\n03,灯塔,12\n",
    "检查记录.md": "# 测试清单\n\n- 窄屏卡片通过\n- 标题换行通过\n- 离线地图待复验\n",
    "海岸线.html": """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <body style="margin:0;background:#e7eee8;color:#143d44;font:18px system-ui">
    <main style="max-width:670px;margin:auto;padding:9% 6%">
    <b style="color:#247b73">青屿旅行　 /　散步手册 01</b>
    <h1 style="font-size:clamp(30px,6vw,64px)">沿着海岸线</h1>
    <p>从老渡口到灯塔　·　步行 42 分钟</p>
    <section style="margin:42px 0;padding:28px;border-radius:18px;color:white;background:#146863">
    <b>01　老渡口</b><p>沿着木栈道走，经过潮水退去的浅滩。</p></section>
    <h3>02　风铃巷</h3><p>买一杯柠檬茶，到海边的长椅坐坐。</p>
    <h3>03　灯塔</h3><p>登上最后一级台阶，看渔船回港。</p></main></body></html>""",
}


def uid(i):
    return str(UUID(int=100 + i))


def events(i, now):
    _, _, _, note, filename, active = TEAM[i]
    start = now - 1100 + i * 10
    yield dict(timestamp=start, type="turn_context", payload={"model": "gpt-6.3-astra"})

    def event(ts, kind, **fields):
        return dict(type="event_msg", timestamp=ts, payload=dict(type=kind, turn_id="trial", **fields))

    yield event(start, "task_started")
    # Illustrate three different messages. None of them become planned work by default.
    contacts = {
        0: (1, "首页预览已经交付，等你复核。"),
        1: (0, "请核对行程卡上每段步行时间的单位。"),
        2: (1, "页面已预留夜班时刻的位置，数据更新后可以直接放入。"),
    }
    if i in contacts:
        sender, text = contacts[i]
        yield event(
            start + 1,
            "item_completed",
            item=dict(
                type="functionCallOutput",
                name="send_message_to_thread",
                namespace="codex_app",
                id=f"demo-contact-{i}",
                output=f"<codex_delegation><source_thread_id>{uid(sender)}</source_thread_id>"
                f"<input>{text}</input></codex_delegation>",
            ),
        )
    if i == 3:
        yield event(start + 1, "user_message", message="请补充小屏幕下的地图检查记录。")
    for n in range(i + 2):
        counts = dict(input_tokens=8000, cached_input_tokens=2600, output_tokens=400, total_tokens=8400)
        yield event(
            start + n * 74 + 10,
            "token_count",
            info=dict(total_token_usage=dict(total_tokens=8400 * (n + 1)), last_token_usage=counts),
        )
    end = now - 15 - i * 14
    if filename:
        note += f" [{filename}]({filename})"
        yield event(end - 1, "item_completed", item=dict(type="FileChange", changes={filename: {}}))
    yield event(
        end,
        "item_completed",
        item=dict(type="AgentMessage", text=note, phase="commentary" if active else "final_answer"),
    )
    if not active:
        yield event(end + 1, "task_complete", last_agent_message=note)


def starter():
    positions = [(0, 0), (350, -150), (350, 150), (720, 0)]

    def node(i):
        x, y = positions[i]
        return dict(id=uid(i), x=x, y=y)

    def assignment(i, title, state, accept, needs=()):
        task = dict(
            id=UUID(int=i).hex,
            title=title,
            state=state,
            priority="normal",
            accept=accept,
            plan=dict(needs=[UUID(int=j).hex for j in needs], reviewer=uid(0), handoff=accept),
        )
        return {
            "id": UUID(int=i + 10).hex,
            "from": uid(0),
            "to": uid(i),
            "kind": "assign",
            "tasks": [task],
        }

    def exchange(i, a, b, title, ask, reply):
        link = {
            "id": UUID(int=i + 20).hex,
            "from": uid(a),
            "to": uid(b),
            "example": True,
            "title": title,
            "ask": ask,
            "reply": reply,
            "version": "v1",
        }
        return dict(nodes=[node(a), node(b)], links=[link])

    return dict(
        action="save",
        id=UUID(int=500).hex,
        name="青屿旅行 · 首页交付",
        revision=0,
        policy=dict(lead=uid(0), owners={}),
        nodes=[node(i) for i in range(4)],
        routes=[
            assignment(1, "首页原型", "review", "预览新版行程卡"),
            assignment(2, "站点与班次", "doing", "核对末班车"),
            assignment(3, "发布前复核", "waiting", "核对手机布局与离线地图", [1, 2]),
        ],
        networks=dict(
            notify=exchange(1, 1, 2, "卡片里的步行时间", "统一按分钟显示。", "已补齐三段时长。"),
            asset=exchange(2, 3, 2, "车站清单", "核对地图站名。", "已提供车站.csv。"),
        ),
    )


class Example:
    def __init__(self):
        self.temp = tempfile.TemporaryDirectory(prefix="agent-office-demo-")
        base = Path(self.temp.name)
        root, home = base / "青屿旅行", base / "sample"
        root.mkdir()
        home.mkdir()
        for name, text in FILES.items():
            (root / name).write_text(text, encoding="utf8")
        now = int(time.time())
        with closing(sqlite3.connect(home / "state_1.sqlite")) as db:
            db.executescript("""
                CREATE TABLE threads(id TEXT PRIMARY KEY,source TEXT,cwd TEXT,archived INTEGER,
                    rollout_path TEXT,agent_nickname TEXT,attached_thread_parent_id TEXT,
                    updated_at INTEGER,title TEXT,model TEXT);
                CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT);
            """)
            for i, (name, parent, kind, *_) in enumerate(TEAM):
                log = home / f"{i}.jsonl"
                log.write_text(
                    "".join(json.dumps(e, separators=(",", ":")) + "\n" for e in events(i, now)),
                    encoding="utf8",
                )
                db.execute(
                    "INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (
                        uid(i),
                        "subagent" if kind == "agent" else "cli",
                        str(root),
                        0,
                        str(log),
                        name if kind == "agent" else None,
                        uid(parent) if kind == "side" else None,
                        now - 14 * i,
                        name,
                        "gpt-6.3-astra",
                    ),
                )
                if kind == "agent":
                    db.execute("INSERT INTO thread_spawn_edges VALUES (?,?)", (uid(parent), uid(i)))
            db.commit()
        with closing(sqlite3.connect(home / "thread_history_1.sqlite")) as db:
            db.executescript("""
                CREATE TABLE thread_turns(thread_id, turn_id, status, started_at, completed_at, rollout_ordinal);
                CREATE TABLE thread_items(thread_id, turn_id, item_type, created_at_ms, item_json, rollout_ordinal);
            """)
        directory = Directory(root, home)
        directory.key, directory.name = DEMO, "示例 · 青屿旅行"
        self.office = Office(directory, local=base / "settings", clock=lambda: now)
        for i, row in enumerate(self.office.seating.apply(directory.read()).values()):
            if row["kind"] == "root":
                self.office.seating.save(row, dict(zone="上线准备", rank=i, label=row["name"]))
        self.office.refresh()
        self.office.flows.change(starter(), self.office.items, {})

    def close(self):
        self.temp.cleanup()
