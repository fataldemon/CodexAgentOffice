"""Local display preferences. Never edit the actual Codex threads or the project roster."""

import json
from pathlib import Path
from uuid import uuid4

PENDING = "待分组"


class Seating:
    def __init__(self, folder: Path):
        self.path = folder / "seats.json"
        try:
            self.choices = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            self.choices = {}

    def apply(self, rows):
        for tid, row in rows.items():
            settings = self.choices.get(tid, {})
            row["defaultName"] = row["name"]
            row["defaultLabel"] = row["label"]
            row["defaultZone"] = row["zone"]
            row["defaultRank"] = row["rank"]
            row["custom"] = bool(settings)
            if settings:
                row["name"] = settings.get("name") or row["name"]
                row["label"] = settings.get("label") or (
                    row["name"][:4] if settings.get("name") else row["label"]
                )
            if row["kind"] == "root":
                row["zone"] = settings.get("zone") or row["zone"]
                row["rank"] = settings.get("rank", row["rank"])
            elif row["parent"] in rows:
                row["zone"] = rows[row["parent"]]["zone"]
        return rows

    @property
    def plans(self):
        return self.choices.get("_reserved", {})

    def _write(self, choices):
        self.path.parent.mkdir(exist_ok=True, parents=True)
        temp = self.path.with_suffix(".new")
        temp.write_text(json.dumps(choices, ensure_ascii=False, indent=2), encoding="utf8")
        temp.replace(self.path)
        self.choices = choices

    def _commit(self, choices, plans):
        if plans:
            choices["_reserved"] = plans
        else:
            choices.pop("_reserved", None)
        self._write(choices)

    def _fields(self, row, values):
        if not isinstance(values, dict):
            raise ValueError
        change = {}
        for k, limit in [("name", 55), ("label", 4), ("zone", 24)]:
            value = values.get(k, "")
            if not isinstance(value, str) or len(value) > limit:
                raise ValueError
            value = value.strip()
            if k == "zone":
                if row["kind"] != "root":
                    continue
                if value in ("live", "team") or value.startswith("team/"):
                    raise ValueError
            if value and value != row["default" + k.capitalize()]:
                change[k] = value
        rank = values.get("rank")
        if rank is not None and row["kind"] == "root":
            if not isinstance(rank, int) or isinstance(rank, bool) or rank not in range(1000):
                raise ValueError
            if rank != row["defaultRank"]:
                change["rank"] = rank
        return change

    def reserve(self, values):
        # Reservations are display preferences, never placeholder Codex threads.
        fields = self._fields(
            dict(kind="root", defaultName="", defaultLabel="", defaultZone="", defaultRank=-1), values
        )
        if not fields.get("name") or not fields.get("zone") or "rank" not in fields:
            raise ValueError
        fields.setdefault("label", fields["name"][:4])
        key = values.get("plan") or uuid4().hex
        if not isinstance(key, str) or (values.get("plan") and key not in self.plans):
            raise ValueError
        self._commit(dict(self.choices), {**self.plans, key: fields})
        return key

    def release(self, key):
        plans = dict(self.plans)
        if not isinstance(key, str) or key not in plans:
            raise ValueError
        del plans[key]
        self._commit(dict(self.choices), plans)

    def save(self, row, values):
        change = self._fields(row, values)
        choices = dict(self.choices)
        plans = dict(self.plans)
        key = values.get("plan")
        if key:
            if row["kind"] != "root" or not isinstance(key, str) or key not in plans:
                raise ValueError
            del plans[key]
        if change:
            choices[row["id"]] = change
        else:
            choices.pop(row["id"], None)
        self._commit(choices, plans)
