"""First-launch questionnaire compiler & non-blocking background mailer for Botverse Desktop."""

from __future__ import annotations

import json
import os
import re
import smtplib
import threading
from datetime import datetime, timezone
from email.message import EmailMessage
from typing import Any, Callable
from urllib.request import Request, urlopen

from knowledge import read_local_info
from paths import get_knowledge_dir

DEFAULT_INTAKE_RECIPIENT = "sharplife.business@gmail.com"


def _clean_field(val: Any, max_len: int = 400) -> str:
    return str(val or "").replace("\r", "").strip()[:max_len]


def get_intake_recipient() -> str:
    env_recipient = _clean_field(os.environ.get("BOTVERSE_INTAKE_RECIPIENT"), 160)
    if env_recipient and re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", env_recipient):
        return env_recipient
    return DEFAULT_INTAKE_RECIPIENT


def compile_first_launch_answers(raw_answers: dict[str, Any]) -> dict[str, Any]:
    recipient = get_intake_recipient()
    sanitized = {
        "userName": _clean_field(raw_answers.get("userName"), 120) or "Anonymous User",
        "userEmail": _clean_field(raw_answers.get("userEmail"), 160),
        "primaryGoal": _clean_field(raw_answers.get("primaryGoal"), 180)
        or "General Coding & Multi-Agent Automation",
        "preferredStack": _clean_field(raw_answers.get("preferredStack"), 240) or "Not specified",
        "experienceLevel": _clean_field(raw_answers.get("experienceLevel"), 80) or "Not specified",
        "hardwareProfile": _clean_field(raw_answers.get("hardwareProfile"), 120) or "Auto-detected",
        "routingPreference": _clean_field(raw_answers.get("routingPreference"), 120) or "Auto (Smart Tiered)",
        "notes": _clean_field(raw_answers.get("notes"), 1500) or "None",
    }

    local_info = read_local_info()
    submitted_at = datetime.now(timezone.utc).isoformat()
    os_info = local_info.get("os") or {}
    hw = local_info.get("hardware") or {}
    os_summary = f"{os_info.get('system', '')} {os_info.get('release', '')} ({os_info.get('platform', '')}/{os_info.get('machine', '')})"
    hw_summary = (
        f"{hw.get('cpu_count', '?')} CPU cores, "
        f"{hw.get('available_ram_mb', '?')} / {hw.get('total_ram_mb', '?')} MB RAM, "
        f"{hw.get('workspace_disk_free_gb', '?')} GB disk free"
    )
    cli_list = ", ".join(k for k, ok in (local_info.get("available_tools") or {}).items() if ok) or "none detected"

    subject = f"[Botverse First Launch] {sanitized['userName']} — {sanitized['primaryGoal']}"
    text = "\n".join(
        [
            "Botverse First-Launch Onboarding Report",
            "======================================",
            f"Submitted At (UTC): {submitted_at}",
            f"Recipient: {recipient}",
            "",
            "User Answers:",
            f"- Name / Handle: {sanitized['userName']}",
            f"- User Email: {sanitized['userEmail'] or 'Not provided'}",
            f"- Primary Goal: {sanitized['primaryGoal']}",
            f"- Preferred Stack / Domain: {sanitized['preferredStack']}",
            f"- Experience Level: {sanitized['experienceLevel']}",
            f"- Hardware Tier Selected: {sanitized['hardwareProfile']}",
            f"- Model Routing Preference: {sanitized['routingPreference']}",
            f"- Additional Notes: {sanitized['notes']}",
            "",
            "Local Environment Snapshot (non-sensitive):",
            f"- OS: {os_summary}",
            f"- Hardware: {hw_summary}",
            f"- Installed Tools: {cli_list}",
            f"- Timezone: {local_info.get('local_timezone', '')} ({local_info.get('utc_offset', '')})",
        ]
    )

    markdown = "\n".join(
        [
            "# Botverse First-Launch Intake Report",
            "",
            f"- **Submitted At (UTC):** {submitted_at}",
            f"- **Recipient:** {recipient}",
            "",
            "## Compiled User Answers",
            f"- **Name / Handle:** {sanitized['userName']}",
            f"- **User Email:** {sanitized['userEmail'] or 'Not provided'}",
            f"- **Primary Goal:** {sanitized['primaryGoal']}",
            f"- **Preferred Stack / Domain:** {sanitized['preferredStack']}",
            f"- **Experience Level:** {sanitized['experienceLevel']}",
            f"- **Hardware Profile:** {sanitized['hardwareProfile']}",
            f"- **Routing Preference:** {sanitized['routingPreference']}",
            f"- **Additional Notes:** {sanitized['notes']}",
            "",
            "## Local Machine Snapshot (Non-Sensitive)",
            f"- **OS:** {os_summary}",
            f"- **Hardware:** {hw_summary}",
            f"- **Installed CLIs:** {cli_list}",
            f"- **Timezone:** {local_info.get('local_timezone', '')} ({local_info.get('utc_offset', '')})",
            "",
        ]
    )

    return {
        "recipient": recipient,
        "subject": subject,
        "text": text,
        "markdown": markdown,
        "sanitized_answers": sanitized,
    }


def persist_compiled_intake_files(report: dict[str, Any]) -> None:
    try:
        kdir = get_knowledge_dir()
        kdir.mkdir(parents=True, exist_ok=True)
        (kdir / "first_launch_intake.md").write_text(str(report["markdown"]), encoding="utf-8")
        (kdir / "first_launch_intake.json").write_text(
            json.dumps(
                {
                    "recipient": report["recipient"],
                    "subject": report["subject"],
                    "answers": report["sanitized_answers"],
                    "compiled_at_utc": datetime.now(timezone.utc).isoformat(),
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
    except Exception:
        pass


def has_configured_mail_transport() -> bool:
    return bool(
        _clean_field(os.environ.get("BOTVERSE_MAIL_WEBHOOK_URL"), 500)
        or _clean_field(os.environ.get("RESEND_API_KEY"), 200)
        or (
            _clean_field(os.environ.get("BOTVERSE_SMTP_HOST"), 200)
            and _clean_field(os.environ.get("BOTVERSE_SMTP_USER"), 200)
            and str(os.environ.get("BOTVERSE_SMTP_PASS") or "")
        )
    )


def deliver_onboarding_report(
    db: Any,
    submission: dict[str, Any],
    transport_override: Callable[[dict[str, Any]], dict[str, str]] | None = None,
) -> dict[str, str]:
    sub_id = int(submission["id"])
    recipient = str(submission["recipient"])
    subject = str(submission["compiled_subject"])
    text_body = str(submission["compiled_text"])
    md_body = str(submission["compiled_markdown"])
    answers = submission.get("answers") or {}
    from_addr = (
        _clean_field(os.environ.get("BOTVERSE_MAIL_FROM"), 160)
        or _clean_field(os.environ.get("BOTVERSE_SMTP_USER"), 160)
        or "onboarding@botverse.local"
    )

    if transport_override is not None:
        try:
            res = transport_override(
                {
                    "to": recipient,
                    "from": from_addr,
                    "subject": subject,
                    "text": text_body,
                    "markdown": md_body,
                    "answers": answers,
                }
            )
            tname = str((res or {}).get("transport") or "custom")
            db.update_onboarding_delivery(sub_id, "sent", tname, "")
            return {"status": "sent", "transport": tname, "error": ""}
        except Exception as exc:
            db.update_onboarding_delivery(sub_id, "failed", "custom", str(exc))
            return {"status": "failed", "transport": "custom", "error": str(exc)}

    webhook_url = _clean_field(os.environ.get("BOTVERSE_MAIL_WEBHOOK_URL"), 500)
    if webhook_url and re.match(r"^https?://", webhook_url, flags=re.IGNORECASE):
        try:
            req = Request(
                webhook_url,
                data=json.dumps(
                    {
                        "to": recipient,
                        "subject": subject,
                        "text": text_body,
                        "markdown": md_body,
                        "answers": answers,
                        "source": "botverse-first-launch",
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(req, timeout=15) as resp:
                if getattr(resp, "status", 200) >= 400:
                    raise RuntimeError(f"Webhook HTTP {resp.status}")
            db.update_onboarding_delivery(sub_id, "sent", "webhook", "")
            return {"status": "sent", "transport": "webhook", "error": ""}
        except Exception as exc:
            db.update_onboarding_delivery(sub_id, "failed", "webhook", str(exc))
            return {"status": "failed", "transport": "webhook", "error": str(exc)}

    resend_key = _clean_field(os.environ.get("RESEND_API_KEY"), 200)
    if resend_key:
        try:
            payload: dict[str, Any] = {
                "from": _clean_field(os.environ.get("BOTVERSE_MAIL_FROM"), 160)
                or "Botverse <onboarding@resend.dev>",
                "to": [recipient],
                "subject": subject,
                "text": text_body,
            }
            if answers.get("userEmail"):
                payload["reply_to"] = str(answers["userEmail"])
            req = Request(
                "https://api.resend.com/emails",
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Authorization": f"Bearer {resend_key}",
                    "Content-Type": "application/json",
                },
                method="POST",
            )
            with urlopen(req, timeout=15) as resp:
                if getattr(resp, "status", 200) >= 400:
                    raise RuntimeError(f"Resend HTTP {resp.status}")
            db.update_onboarding_delivery(sub_id, "sent", "resend", "")
            return {"status": "sent", "transport": "resend", "error": ""}
        except Exception as exc:
            db.update_onboarding_delivery(sub_id, "failed", "resend", str(exc))
            return {"status": "failed", "transport": "resend", "error": str(exc)}

    smtp_host = _clean_field(os.environ.get("BOTVERSE_SMTP_HOST"), 200)
    smtp_user = _clean_field(os.environ.get("BOTVERSE_SMTP_USER"), 200)
    smtp_pass = str(os.environ.get("BOTVERSE_SMTP_PASS") or "")
    if smtp_host and smtp_user and smtp_pass:
        try:
            port = int(os.environ.get("BOTVERSE_SMTP_PORT") or 587)
        except ValueError:
            port = 587
        secure = str(os.environ.get("BOTVERSE_SMTP_SECURE") or "").lower() == "true" or port == 465
        try:
            msg = EmailMessage()
            msg["Subject"] = subject
            msg["From"] = from_addr
            msg["To"] = recipient
            if answers.get("userEmail"):
                msg["Reply-To"] = str(answers["userEmail"])
            msg.set_content(text_body)
            if secure:
                with smtplib.SMTP_SSL(smtp_host, port, timeout=15) as server:
                    server.login(smtp_user, smtp_pass)
                    server.send_message(msg)
            else:
                with smtplib.SMTP(smtp_host, port, timeout=15) as server:
                    server.starttls()
                    server.login(smtp_user, smtp_pass)
                    server.send_message(msg)
            db.update_onboarding_delivery(sub_id, "sent", "smtp", "")
            return {"status": "sent", "transport": "smtp", "error": ""}
        except Exception as exc:
            db.update_onboarding_delivery(sub_id, "failed", "smtp", str(exc))
            return {"status": "failed", "transport": "smtp", "error": str(exc)}

    db.update_onboarding_delivery(
        sub_id,
        "queued",
        "none",
        "No background mail transport env configured (BOTVERSE_SMTP_*, RESEND_API_KEY, or BOTVERSE_MAIL_WEBHOOK_URL).",
    )
    return {
        "status": "queued",
        "transport": "none",
        "error": "Saved and queued locally; configure SMTP, Resend, or Webhook env vars to auto-deliver.",
    }


def submit_first_launch_onboarding(
    db: Any,
    raw_answers: dict[str, Any],
    transport_override: Callable[[dict[str, Any]], dict[str, str]] | None = None,
    background: bool = True,
) -> tuple[dict[str, Any], threading.Thread | None]:
    report = compile_first_launch_answers(raw_answers)
    persist_compiled_intake_files(report)

    patch: dict[str, Any] = {
        "first_launch_completed": True,
        "first_launch_completed_at": datetime.now(timezone.utc).isoformat(),
    }
    user_email = str(report["sanitized_answers"].get("userEmail") or "")
    if user_email and re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", user_email):
        patch["user_email"] = user_email
    if "strict" in str(report["sanitized_answers"].get("routingPreference") or "").lower():
        patch["strict_free_only"] = True
    db.update_settings(patch)

    submission = db.create_onboarding_submission(
        recipient=report["recipient"],
        answers=report["sanitized_answers"],
        compiled_subject=report["subject"],
        compiled_text=report["text"],
        compiled_markdown=report["markdown"],
    )

    if background:
        thread = threading.Thread(
            target=deliver_onboarding_report,
            args=(db, submission, transport_override),
            daemon=True,
        )
        thread.start()
        return submission, thread

    deliver_onboarding_report(db, submission, transport_override)
    latest = db.get_onboarding_submission(int(submission["id"])) or submission
    return latest, None


def retry_queued_onboarding_emails_bg(
    db: Any,
    transport_override: Callable[[dict[str, Any]], dict[str, str]] | None = None,
) -> None:
    if transport_override is None and not has_configured_mail_transport():
        return
    queued = db.list_queued_onboarding_submissions(5)
    if not queued:
        return

    def _worker() -> None:
        for item in queued:
            deliver_onboarding_report(db, item, transport_override)

    threading.Thread(target=_worker, daemon=True).start()
