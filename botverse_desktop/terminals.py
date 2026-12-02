"""
Botverse Desktop — 3-Terminal Pool Manager with Automatic Failover & FIFO Queue.

Behavior:
- Every project workspace has 3 independent sandboxed terminals (Terminal 1, Terminal 2, Terminal 3).
- If a requested/first terminal is busy, commands automatically route to another idle terminal.
- If all 3 terminals are occupied, incoming commands are placed in a strict FIFO queue and dispatched
  immediately as soon as any terminal finishes.
- Zero shell=True execution: only strictly allowlisted sandboxed commands are permitted inside workspace_dir.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
import re
import shlex
import threading
import time
from typing import Any

from paths import resolve_sandboxed_path
from plugins import list_workspace_files, read_workspace_file

TERMINAL_SLOT_COUNT = 3
MAX_QUEUE_LENGTH = 64
MAX_HISTORY_ENTRIES = 40
MAX_SLEEP_SECONDS = 5.0

_UNSAFE_SHELL_RE = re.compile(r"[;&|`$<>]")
_ACTIVE_DB_LOCK = threading.Lock()
_ACTIVE_DB: Any = None


def bind_terminal_db(db: Any) -> None:
    """Bind the active BotverseDB instance so all terminal runs persist history & boot summaries."""
    global _ACTIVE_DB
    with _ACTIVE_DB_LOCK:
        _ACTIVE_DB = db


def _resolve_db(db: Any = None) -> Any:
    if db is not None:
        return db
    with _ACTIVE_DB_LOCK:
        return _ACTIVE_DB


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class _TerminalSlot:
    id: int
    name: str
    status: str = "idle"
    cwd: str = ""
    active_bot_name: str | None = None
    active_command: str | None = None
    started_at: str | None = None
    last_bot_name: str | None = None
    last_command: str | None = None
    last_output: str = ""
    last_error: str | None = None
    last_finished_at: str | None = None
    last_duration_ms: int = 0
    run_count: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "status": self.status,
            "cwd": self.cwd,
            "activeBotName": self.active_bot_name,
            "activeCommand": self.active_command,
            "startedAt": self.started_at,
            "lastBotName": self.last_bot_name,
            "lastCommand": self.last_command,
            "lastOutput": self.last_output,
            "lastError": self.last_error,
            "lastFinishedAt": self.last_finished_at,
            "lastDurationMs": self.last_duration_ms,
            "runCount": self.run_count,
        }


@dataclass
class _QueuedRequest:
    id: str
    bot_name: str
    command: str
    preferred_terminal: int | None
    enqueued_at_mono: float
    enqueued_at_iso: str
    assigned_slot: _TerminalSlot | None = None
    event: threading.Event = field(default_factory=threading.Event)


class _ProjectTerminalPool:
    def __init__(self, project_id: int) -> None:
        self.project_id = project_id
        self.lock = threading.Lock()
        self.slots: list[_TerminalSlot] = [
            _TerminalSlot(id=i, name=f"Terminal {i}") for i in range(1, TERMINAL_SLOT_COUNT + 1)
        ]
        self.queue: deque[_QueuedRequest] = deque()
        self.history: deque[dict[str, Any]] = deque(maxlen=MAX_HISTORY_ENTRIES)
        self.seq = 0

    def _pick_idle_slot_locked(self, preferred_terminal: int | None) -> _TerminalSlot | None:
        if preferred_terminal is not None and 1 <= preferred_terminal <= TERMINAL_SLOT_COUNT:
            cand = self.slots[preferred_terminal - 1]
            if cand.status == "idle":
                return cand
        for slot in self.slots:
            if slot.status == "idle":
                return slot
        return None

    def snapshot_locked(self, db: Any = None) -> dict[str, Any]:
        busy_count = sum(1 for s in self.slots if s.status == "busy")
        queue_list = [
            {
                "id": item.id,
                "position": idx + 1,
                "botName": item.bot_name,
                "command": item.command,
                "preferredTerminal": item.preferred_terminal,
                "enqueuedAt": item.enqueued_at_iso,
            }
            for idx, item in enumerate(self.queue)
        ]
        active_db = _resolve_db(db)
        current_boot_id = 0
        current_boot_started_at = ""
        saved_history = list(self.history)
        saved_history_count = len(saved_history)
        boot_summaries: list[dict[str, Any]] = []
        if active_db is not None:
            try:
                boot = active_db.get_current_boot()
                current_boot_id = int(boot.get("id") or 0)
                current_boot_started_at = str(boot.get("startedAt") or "")
                saved_history = active_db.list_terminal_history(self.project_id, limit=MAX_HISTORY_ENTRIES)
                saved_history_count = active_db.count_terminal_history(self.project_id, current_boot_only=False)
                boot_summaries = active_db.list_terminal_boot_summaries(self.project_id, limit=14)
            except Exception:
                pass
        return {
            "projectId": self.project_id,
            "slotCount": TERMINAL_SLOT_COUNT,
            "busyCount": busy_count,
            "idleCount": TERMINAL_SLOT_COUNT - busy_count,
            "queueLength": len(queue_list),
            "currentBootId": current_boot_id,
            "currentBootStartedAt": current_boot_started_at,
            "savedHistoryCount": saved_history_count,
            "slots": [s.to_dict() for s in self.slots],
            "queue": queue_list,
            "history": saved_history,
            "bootSummaries": boot_summaries,
        }


_pools_lock = threading.Lock()
_pools: dict[int, _ProjectTerminalPool] = {}


def _get_pool(project_id: int) -> _ProjectTerminalPool:
    key = int(project_id or 0)
    with _pools_lock:
        pool = _pools.get(key)
        if pool is None:
            pool = _ProjectTerminalPool(key)
            _pools[key] = pool
        return pool


def _resolve_terminal_rel_path(workspace_dir: Path, current_cwd: str, target_arg: str | None) -> str:
    raw = str(target_arg or "").strip()
    base_cwd = current_cwd.strip("/") if current_cwd else ""
    if not raw:
        combined = base_cwd
    elif raw.startswith("/"):
        combined = raw.lstrip("/")
    else:
        combined = f"{base_cwd}/{raw}" if base_cwd else raw
    resolved = resolve_sandboxed_path(workspace_dir, combined or ".")
    root = workspace_dir.resolve()
    rel = resolved.relative_to(root).as_posix()
    return "" if rel == "." else rel


def _execute_allowlisted_command(workspace_dir: Path, slot: _TerminalSlot, command_str: str) -> str:
    trimmed = str(command_str or "").strip()
    if not trimmed:
        raise ValueError("Empty terminal command.")
    if _UNSAFE_SHELL_RE.search(trimmed):
        raise ValueError(
            "Shell chaining/redirection operators (;, &, |, `, $, <, >) are blocked. Run one allowlisted command per call."
        )
    try:
        parts = shlex.split(trimmed)
    except ValueError as exc:
        raise ValueError(f"Invalid command syntax: {exc}") from exc
    if not parts:
        raise ValueError("Empty terminal command.")

    cmd = parts[0].lower()
    args = parts[1:]

    if cmd == "sleep":
        raw_sec = float(args[0]) if args else 1.0
        if raw_sec <= 0:
            raise ValueError("Usage: sleep <seconds> (0.05 to 5)")
        clamped = min(MAX_SLEEP_SECONDS, max(0.05, raw_sec))
        time.sleep(clamped)
        return f"Slept {clamped:.2f}s on {slot.name}."

    if cmd == "pwd":
        return str(resolve_sandboxed_path(workspace_dir, slot.cwd or "."))

    if cmd == "cd":
        next_rel = _resolve_terminal_rel_path(workspace_dir, slot.cwd, args[0] if args else "/")
        target = resolve_sandboxed_path(workspace_dir, next_rel or ".")
        if not target.exists() or not target.is_dir():
            raise ValueError(f"Directory not found: {args[0] if args else '.'}")
        slot.cwd = next_rel
        return f"Changed {slot.name} directory to /{slot.cwd}"

    if cmd == "echo":
        return " ".join(args)

    if cmd == "mkdir":
        if not args:
            raise ValueError("Usage: mkdir <relative-folder-path>")
        rel = _resolve_terminal_rel_path(workspace_dir, slot.cwd, args[0])
        if not rel:
            raise ValueError("Invalid folder path.")
        target = resolve_sandboxed_path(workspace_dir, rel)
        target.mkdir(parents=True, exist_ok=True)
        return f"Created directory {rel}/"

    if cmd == "ls":
        rel = _resolve_terminal_rel_path(workspace_dir, slot.cwd, args[0] if args else "")
        items = list_workspace_files(workspace_dir, rel)
        if not items:
            return "(empty directory)"
        return "\n".join(
            f"{'[dir] ' if i['isDirectory'] else '      '}{i['relativePath']} ({i['size']} B)" for i in items
        )

    if cmd == "cat":
        if not args:
            raise ValueError("Usage: cat <relative-file-path>")
        rel = _resolve_terminal_rel_path(workspace_dir, slot.cwd, args[0])
        return read_workspace_file(workspace_dir, rel, 16384)

    if cmd in ("head", "tail"):
        if not args:
            raise ValueError(f"Usage: {cmd} <relative-file-path>")
        rel = _resolve_terminal_rel_path(workspace_dir, slot.cwd, args[0])
        lines = read_workspace_file(workspace_dir, rel, 65536).splitlines()
        return "\n".join(lines[:20] if cmd == "head" else lines[-20:])

    if cmd == "wc":
        if not args:
            raise ValueError("Usage: wc <relative-file-path>")
        rel = _resolve_terminal_rel_path(workspace_dir, slot.cwd, args[0])
        text = read_workspace_file(workspace_dir, rel, 131072)
        lines = len(text.splitlines()) if text else 0
        words = len(text.split())
        byte_len = len(text.encode("utf-8"))
        return f"{lines} lines, {words} words, {byte_len} bytes ({rel})"

    if cmd == "grep":
        if not args:
            raise ValueError("Usage: grep <search-text> [relative-file-path]")
        needle = args[0].lower()
        targets = (
            [_resolve_terminal_rel_path(workspace_dir, slot.cwd, args[1])]
            if len(args) > 1
            else [e["relativePath"] for e in list_workspace_files(workspace_dir, slot.cwd) if not e["isDirectory"]]
        )
        matches: list[str] = []
        for rel in targets[:30]:
            try:
                content = read_workspace_file(workspace_dir, rel, 65536)
                for idx, line in enumerate(content.splitlines(), start=1):
                    if needle in line.lower():
                        matches.append(f"{rel}:{idx}: {line.strip()}")
            except Exception:
                continue
        return "\n".join(matches[:50]) if matches else f'No matches found for "{args[0]}".'

    if cmd == "find":
        needle = args[0].lower() if args else ""
        found: list[str] = []

        def walk(sub: str, depth: int) -> None:
            if depth > 4 or len(found) >= 100:
                return
            for item in list_workspace_files(workspace_dir, sub):
                if not needle or needle in item["relativePath"].lower():
                    found.append(f"{item['relativePath']}/" if item["isDirectory"] else item["relativePath"])
                if item["isDirectory"]:
                    walk(item["relativePath"], depth + 1)

        walk(slot.cwd, 0)
        return "\n".join(found) if found else "No matching workspace paths found."

    if cmd == "tree":
        out: list[str] = []

        def walk_tree(sub: str, depth: int) -> None:
            if depth > 3 or len(out) >= 80:
                return
            for item in list_workspace_files(workspace_dir, sub):
                prefix = "  " * depth + ("+ " if item["isDirectory"] else "- ")
                out.append(f"{prefix}{item['name']}")
                if item["isDirectory"]:
                    walk_tree(item["relativePath"], depth + 1)

        walk_tree(slot.cwd, 0)
        return "\n".join(out) if out else "(empty workspace)"

    raise ValueError(
        f'Command "{cmd}" is not permitted in the sandboxed terminal. '
        "Allowed: pwd, cd, ls, tree, find, cat, head, tail, wc, grep, mkdir, echo, sleep."
    )


def get_terminal_pool_snapshot(project_id: int, db: Any = None) -> dict[str, Any]:
    pool = _get_pool(project_id)
    with pool.lock:
        return pool.snapshot_locked(db=db)


def reset_terminal_pool(project_id: int, db: Any = None) -> dict[str, Any]:
    pool = _get_pool(project_id)
    with pool.lock:
        for slot in pool.slots:
            if slot.status == "idle":
                slot.cwd = ""
                slot.last_output = ""
                slot.last_error = None
                slot.last_command = None
                slot.last_bot_name = None
        pool.history.clear()
        return pool.snapshot_locked(db=db)


def purge_terminal_pool(project_id: int) -> None:
    pid = int(project_id or 0)
    with _pools_lock:
        pool = _pools.pop(pid, None)
    if pool is not None:
        with pool.lock:
            pool.history.clear()
            pool.queue.clear()


def prune_project_terminal_history(
    project_id: int,
    *,
    db: Any = None,
    older_than_days: float | None = 7,
    previous_boots_only: bool = False,
    include_summaries: bool = False,
    clear_all: bool = False,
) -> dict[str, Any]:
    active_db = _resolve_db(db)
    deleted_history = 0
    deleted_summaries = 0
    if active_db is not None:
        res = active_db.prune_old_terminal_history(
            int(project_id),
            older_than_days=older_than_days,
            previous_boots_only=previous_boots_only,
            include_summaries=include_summaries,
            clear_all=clear_all,
        )
        deleted_history = int(res.get("deletedHistory") or 0)
        deleted_summaries = int(res.get("deletedSummaries") or 0)
    if clear_all:
        pool = _get_pool(project_id)
        with pool.lock:
            pool.history.clear()
    return {
        "deletedHistory": deleted_history,
        "deletedSummaries": deleted_summaries,
        "snapshot": get_terminal_pool_snapshot(project_id, db=active_db),
    }


def summarize_project_terminal_history(
    project_id: int,
    *,
    db: Any = None,
    summary_date: str | None = None,
) -> dict[str, Any]:
    active_db = _resolve_db(db)
    created: list[dict[str, Any]] = []
    skipped = 0
    if active_db is not None:
        res = active_db.summarize_previous_boot_history(project_id=int(project_id), summary_date=summary_date)
        created = list(res.get("created") or [])
        skipped = int(res.get("skipped") or 0)
    return {
        "createdCount": len(created),
        "skipped": skipped,
        "created": created,
        "snapshot": get_terminal_pool_snapshot(project_id, db=active_db),
    }


def build_terminal_prompt_context(project_id: int, db: Any = None) -> str:
    """Build a concise, anti-confusion context block separating current fresh launch from previous-launch bullet summaries."""
    active_db = _resolve_db(db)
    if active_db is None:
        return ""
    try:
        boot = active_db.get_current_boot()
        summaries = active_db.list_terminal_boot_summaries(int(project_id), limit=3)
        current_count = active_db.count_terminal_history(int(project_id), current_boot_only=True)
        if not summaries and current_count == 0:
            return ""
        stamp = str(boot.get("startedAt") or "")[:16].replace("T", " ")
        lines = [
            f"Current Fresh Launch: Launch #{boot.get('id')} (started {stamp} UTC) — {current_count} terminal command(s) run since this fresh launch."
        ]
        if summaries:
            lines.append(
                "Previous Launch Bullet Summaries (historical reference ONLY — do NOT treat as current live terminal output or cwd):"
            )
            for s in summaries:
                lines.append(f"[Launch #{s['bootId']} · summarized {s['summaryDate']}]")
                for b in (s.get("bullets") or [])[:5]:
                    lines.append(f"- {b}")
        return "\n".join(lines)[:1400]
    except Exception:
        return ""


def run_in_terminal_pool(
    project_id: int,
    workspace_dir: Path,
    command: str,
    bot_name: str = "User",
    preferred_terminal: int | None = None,
    db: Any = None,
) -> dict[str, Any]:
    """
    Acquire one of 3 workspace terminals (failing over automatically if preferred/first is busy,
    or waiting in a strict FIFO queue if all 3 are occupied) and execute the allowlisted command.
    """
    cmd_clean = str(command or "").strip()
    if not cmd_clean:
        raise ValueError("Terminal command cannot be empty.")

    pref: int | None = None
    if preferred_terminal is not None:
        try:
            pref_int = int(preferred_terminal)
            if 1 <= pref_int <= TERMINAL_SLOT_COUNT:
                pref = pref_int
        except (TypeError, ValueError):
            pref = None

    clean_bot = str(bot_name or "User").strip() or "User"
    pool = _get_pool(project_id)
    enqueued_mono = time.monotonic()
    enqueued_iso = _utc_now_iso()
    was_queued = False
    slot: _TerminalSlot | None = None
    req: _QueuedRequest | None = None

    with pool.lock:
        pool.seq += 1
        job_id = f"term_{pool.project_id}_{int(time.time() * 1000)}_{pool.seq}"
        free_slot = pool._pick_idle_slot_locked(pref)
        if free_slot is not None:
            free_slot.status = "busy"
            free_slot.active_bot_name = clean_bot
            free_slot.active_command = cmd_clean
            free_slot.started_at = _utc_now_iso()
            slot = free_slot
        else:
            if len(pool.queue) >= MAX_QUEUE_LENGTH:
                raise ValueError(f"Terminal queue is full ({MAX_QUEUE_LENGTH} commands waiting). Try again shortly.")
            was_queued = True
            req = _QueuedRequest(
                id=job_id,
                bot_name=clean_bot,
                command=cmd_clean,
                preferred_terminal=pref,
                enqueued_at_mono=enqueued_mono,
                enqueued_at_iso=enqueued_iso,
            )
            pool.queue.append(req)

    if req is not None:
        # Wait cleanly until a freeing terminal hands off its slot in strict FIFO order
        req.event.wait()
        slot = req.assigned_slot
        assert slot is not None

    assert slot is not None
    started_mono = time.monotonic()
    queued_ms = int(max(0.0, (started_mono - enqueued_mono) * 1000))
    output = ""
    err_msg: str | None = None

    try:
        output = _execute_allowlisted_command(workspace_dir, slot, cmd_clean)
    except Exception as exc:
        err_msg = str(exc) or "Terminal command failed."
    finally:
        finished_mono = time.monotonic()
        duration_ms = int(max(0.0, (finished_mono - started_mono) * 1000))
        finished_iso = _utc_now_iso()

        active_db = _resolve_db(db)
        cur_boot_id = 0
        if active_db is not None:
            try:
                cur_boot_id = int(active_db.get_current_boot().get("id") or 0)
            except Exception:
                cur_boot_id = 0

        with pool.lock:
            slot.last_bot_name = clean_bot
            slot.last_command = cmd_clean
            slot.last_output = f"Error: {err_msg}" if err_msg else output
            slot.last_error = err_msg
            slot.last_finished_at = finished_iso
            slot.last_duration_ms = duration_ms
            slot.run_count += 1
            cwd_after = slot.cwd

            entry = {
                "id": job_id,
                "terminalId": slot.id,
                "bootId": cur_boot_id,
                "isCurrentBoot": True,
                "dayKey": finished_iso[:10],
                "cwd": cwd_after,
                "botName": clean_bot,
                "command": cmd_clean,
                "output": "" if err_msg else output[:2000],
                "error": err_msg,
                "queuedMs": queued_ms,
                "durationMs": duration_ms,
                "finishedAt": finished_iso,
            }
            pool.history.appendleft(entry)

            if active_db is not None:
                try:
                    active_db.insert_terminal_history(
                        entry_id=job_id,
                        project_id=pool.project_id,
                        terminal_id=slot.id,
                        bot_name=clean_bot,
                        command=cmd_clean,
                        cwd=cwd_after,
                        output=entry["output"],
                        error=err_msg,
                        queued_ms=queued_ms,
                        duration_ms=duration_ms,
                        finished_at=finished_iso,
                        boot_id=cur_boot_id or None,
                    )
                except Exception:
                    pass

            # Hand off directly to the next queued request in strict FIFO order if any are waiting
            if pool.queue:
                next_req = pool.queue.popleft()
                slot.status = "busy"
                slot.active_bot_name = next_req.bot_name
                slot.active_command = next_req.command
                slot.started_at = _utc_now_iso()
                next_req.assigned_slot = slot
                next_req.event.set()
            else:
                slot.status = "idle"
                slot.active_bot_name = None
                slot.active_command = None
                slot.started_at = None

            snap = pool.snapshot_locked(db=active_db)

    if err_msg:
        raise ValueError(f"[{slot.name}] {err_msg}")

    return {
        "terminalId": slot.id,
        "terminalName": slot.name,
        "command": cmd_clean,
        "output": output,
        "cwd": cwd_after,
        "queued": was_queued,
        "queuedMs": queued_ms,
        "durationMs": duration_ms,
        "snapshot": snap,
    }
