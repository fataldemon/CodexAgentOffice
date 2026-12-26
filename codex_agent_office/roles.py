"""Suggest short, distinct desk labels from this project's own directory only."""

import re
from collections import Counter

SEPARATOR = re.compile(r"\s*(?:[|｜·:：/／—]|[-–]\s)\s*")
BADGE = re.compile(r"^\s*[\[【(（]([^】\])）\n]{1,32})[】\])）]\s*")
VERB = re.compile(
    r"^(?:查找|查看|排查|查询|统计|寻找|定位|检查|评估|设计|"
    r"了解|定调|编写|搜索|请问|制作|规划|实现|修复|开发|优化|完善|添加|整理|搭建|处理|"
    r"(?:build|review|fix|create|implement|update|check)\s+)\s*",
    re.I,
)
GENERIC = {
    "项目",
    "任务",
    "会话",
    "新会话",
    "新建会话",
    "继续",
    "好的",
    "可以",
    "确认",
    "agent",
    "root",
    "new thread",
    "new chat",
    "untitled",
    "ok",
    "continue",
}
LABEL_MAX = 12
REQUEST = re.compile(r"^(?:(?:能不能|能否|帮我|请你|请|负责|继续|我想要?|我要|麻烦你?)\s*)+")
TRAILER = re.compile(
    r"(?:[，,。！？!?\s]*)(?:帮我|请你|麻烦你?)(?:找|看|查|确认)(?:一下|一找|一看|一查)?[吧吗呢呀啊。！？!?]*$"
)


def topic(text):
    """Extract the subject of a conversational request before applying the desk width."""
    text = TRAILER.sub("", text).strip(" ，、,。！？!?")
    text = REQUEST.sub("", text) or text
    # Strip one action only. In "优化搜索结果", 搜索 modifies 结果.
    text = VERB.sub("", text, count=1).strip() or text
    text = re.sub(r"^(?:与|和|关于|有关|第[一二三四五六七八九十\d]+[个份张版])(?=.{3})", "", text)
    text = re.sub(r"\s*(?:可用的|适用的|相关的|对应的)\s*", " ", text).strip()
    if len(text) > 8 and text.count("的") >= 2:
        subjects = [p.strip() for p in text.split("的")[1:-1] if 3 <= len(p.strip()) <= 8]
        if subjects:
            return max(subjects, key=len)
    text = re.split(r"(?:相当|非常|实在|特别)(?:好|差|有|像|不错)", text, 1)[0] or text
    if "的" in text and len(text) > 8:
        leaf = text.split("的")[-1]
        if 3 <= len(leaf) <= 8:
            return leaf
    return text


def short(text, width=12):
    """One CJK character uses about the horizontal space of two Latin characters."""
    out = ""
    for char in text.strip():
        width -= 1 if char.isascii() else 2
        if width < 0:
            break
        out += char
    if len(out) < len(text):
        # Prefer a complete topic to half of the next one.
        head = re.split(r"[，、,。]|[与和及]", out, maxsplit=1)[0]
        if len(head) >= 2 and head != out:
            out = head
        elif text.isascii() and " " in out and not text[len(out)].isspace():
            out = out.rsplit(" ", 1)[0]
    return out.rstrip(" -_·，。,:：/、")


def parts(row):
    if row.get("report"):
        return [row["name"]]
    if row["kind"] == "agent":
        return [row["title"] or row["role"] or row["name"]]
    title = BADGE.sub("", row["title"] or row["name"])
    # A colon inside a work's name is not a project separator.
    title = re.sub(r"《([^》]+)》(?=.{3})", "", title) or title
    return [v for v in SEPARATOR.split(title) if v]


def ideas(row, common):
    title = row["title"] or row["name"]
    chunks = parts(row)
    source = "项目名册" if row.get("report") else "Agent 职责" if row["kind"] == "agent" else "会话标题"
    if (
        not row.get("report")
        and row["kind"] != "agent"
        and (
            not row["title"]
            or title.casefold() in GENERIC
            or title.startswith(("# Files mentioned", "# AGENTS.md"))
        )
    ):
        chunks = [row.get("_request", "")]
        source = "近期请求"
    if len(chunks) > 1 and (
        chunks[0].casefold() in common or len(chunks[0]) > 6 or re.match(r"^[^｜|:：]+?\s+·\s+", title)
    ):
        chunks = chunks[1:] + chunks[:1]
    for part in chunks:
        text = part
        if not row.get("report") and row["kind"] != "agent":
            text = topic(text)
            text = next(
                (
                    text[len(p) :].strip()
                    for p in common
                    if text.casefold().startswith(p) and len(text) > len(p) + 2
                ),
                text,
            )
        text = re.sub(r"^(?:[A-Z][\w.+-]*\d+(?:\.\d+)*|v\d+(?:\.\d+)*)\s+(?=\S)", "", text)
        text = text.replace("_", " ")
        if not text or text.casefold() in GENERIC or (len(chunks) > 1 and text.casefold() in common):
            continue
        if row["kind"] == "agent" and len(text) > LABEL_MAX:
            words = text.split()
            if not words:
                continue
            compact = words[0] + "".join(w.capitalize() for w in words[1:])
            if len(compact) <= LABEL_MAX:
                yield compact, source
            elif len(words) > 1 and len(words[-1]) <= LABEL_MAX - 2:
                yield "".join(w[0] for w in words[:-1])[:2].upper() + "·" + words[-1], source
        if len(short(text)) < len(text):
            for term in re.split(r"\s+|[，、。]|(?:集成|实现|开发|优化|适配|管理)", text):
                if (
                    3 <= len(term) <= 6
                    and not term.isascii()
                    and not term.endswith(("的", "与", "和", "及"))
                ):
                    yield term, source
            text = re.sub(r"^(?:[一二三四五六七八九十\d]+(?:分钟|小时|秒))(?=.{3})", "", text)
        if not text or text in {"一下", "可用的", "找一下", "看一下"}:
            continue
        if len(text) > 8 and not text.isascii():
            for phrase in re.split(r"[，、。：,]|[与和及]", text):
                if 3 <= len(phrase) <= 8 and not phrase.endswith("的"):
                    yield phrase, source
        yield text, source
        # Keep alternatives for repeated topic prefixes, including names with no delimiter.
        for piece in re.split(r"[\s，。、,]+", text)[1:]:
            if len(piece) >= 2:
                yield piece, source
        if len(text) > 6:
            yield text[-(12 if text.isascii() else 6) :], source


def suggest(rows, project, choices):
    roots = [parts(r) for r in rows.values() if r["kind"] == "root" and not r.get("report")]
    prefixes = Counter(p[0].casefold() for p in roots if len(p) > 1)
    common = sorted(
        {p for p, count in prefixes.items() if count > 1} | {project.casefold()} - {""},
        key=lambda v: (-len(v), v),
    )
    used = {v["label"].casefold() for k, v in choices.items() if k in rows and v.get("label")}
    used.update(r["label"].casefold() for r in rows.values() if r["label"])
    # Older desks keep their labels when another session with the same title arrives.
    for r in sorted(rows.values(), key=lambda r: (bool(r["parent"]), r["created"], r["id"])):
        badge = BADGE.match(r["title"]) if r["kind"] != "agent" else None
        if badge and badge[1].strip() and len(badge[1]) <= LABEL_MAX:
            r["label"], r["labelSource"] = badge[1].strip(), "标题标签"
            used.add(r["label"].casefold())
            continue
        if r["label"]:
            r["labelSource"] = "项目名册"
            continue
        candidates = list(ideas(r, common))
        label, source = "", "会话编号"
        for text, hint in candidates:
            # A complete short phrase may wrap onto two lines rather than losing its noun.
            value = text if 6 < len(text) <= 9 and not text.isascii() else short(text)
            if value and value.casefold() not in used:
                label, source = value, hint
                break
        if not label:
            base, source = candidates[0] if candidates else ("新会话", source)
            suffix = 2 if candidates else r["id"][-4:]
            for i in range(2, len(used) + 3):
                label = short(base, max(2, 11 - len(str(suffix)))) + "·" + str(suffix)
                if label.casefold() not in used:
                    break
                suffix = i + 1
        r["label"], r["labelSource"] = label, source
        used.add(label.casefold())
