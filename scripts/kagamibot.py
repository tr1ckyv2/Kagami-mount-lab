import asyncio
from html import escape
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

API_ID = 611335
API_HASH = "d524b414d21f4d37f08684c1df41ac9c"

# Session file for local persistence (avoids ImportBotAuthorization flood wait)
SESSION_FILE = Path(__file__).resolve().parent / ".kagamibot_session"

BOT_TOKEN = os.environ.get("BOT_TOKEN")
CHAT_ID = os.environ.get("CHAT_ID")
MESSAGE_THREAD_ID = os.environ.get("MESSAGE_THREAD_ID")
COMMIT_URL = os.environ.get("COMMIT_URL")
RUN_URL = os.environ.get("RUN_URL")
TITLE = os.environ.get("TITLE")
VERSION = os.environ.get("VERSION")
BRANCH = os.environ.get("BRANCH")
CAPTION_LIMIT = 1024


def commit_subject(cwd=None):
    """Prefer the commit that was actually checked out and packaged."""
    if cwd is None:
        cwd = Path(__file__).resolve().parent.parent
    try:
        result = subprocess.run(
            ["git", "log", "-1", "--format=%s", "HEAD", "--"],
            cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace",
            check=True, timeout=5,
        )
        if result.stdout.strip():
            return " ".join(result.stdout.split())
    except (OSError, subprocess.SubprocessError):
        pass
    return next((" ".join(line.split())
                 for line in os.environ.get("COMMIT_MESSAGE", "").splitlines()
                 if line.strip()), "")


def units(text):
    # Telegram uses UTF-16 offsets for formatted captions.
    return len(text.encode("utf-16-le")) // 2


def shorten(text, limit):
    if units(text) <= limit:
        return text
    if limit <= 0:
        return ""
    return text.encode("utf-16-le")[:2 * (limit - 1)].decode("utf-16-le", "ignore").rstrip() + "…"


def commit_range(previous, cwd=None):
    """Return every commit reachable from HEAD but not the last published build."""
    if not re.fullmatch(r"[0-9a-f]{40}", previous):
        raise ValueError("Invalid Telegram baseline commit SHA")
    cwd = Path(__file__).resolve().parent.parent if cwd is None else cwd
    opts = dict(cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                check=True, timeout=15)
    try:
        subprocess.run(["git", "merge-base", "--is-ancestor", previous, "HEAD"], **opts)
    except subprocess.CalledProcessError as exc:
        raise ValueError("The last Telegram build is not an ancestor of this checkout") from exc
    log = subprocess.run(
        ["git", "log", "--reverse", "--topo-order", "--format=%h %s", f"{previous}..HEAD", "--"],
        **opts,
    )
    return log.stdout.splitlines()


def get_caption(subject=None, note="", *, allow_truncation=True):
    title = shorten(TITLE or "Kagami Build", 100)
    branch = "Branch: " + shorten(BRANCH or "", 160)
    tag = "#ci_" + shorten(VERSION or "", 80)
    header = [title, branch, tag]
    caption = [f"<b>{escape(title)}</b>", escape(branch), escape(tag)]
    links = [(label, url) for label, url in (("Commit", COMMIT_URL), ("Workflow run", RUN_URL))
             if url]
    if note:
        header.append(note)
        caption.append(escape(note))
    if subject is None:
        subject = commit_subject()
    if subject:
        fixed = "\n".join(header + [""] + [label for label, _ in links])
        budget = CAPTION_LIMIT - units(fixed)
        if not allow_truncation and units(subject) > budget:
            return None
        markup = "pre" if "\n" in subject else "code"
        caption.append(f"<{markup}>{escape(shorten(subject, budget))}</{markup}>")
    caption.extend(f'<a href="{escape(url, quote=True)}">{label}</a>' for label, url in links)
    return "\n".join(caption)


def publication(previous=None, cwd=None):
    if not previous:
        return get_caption(), None
    commits = commit_range(previous, cwd)
    if not commits:
        raise ValueError("The checkout has no commits after the last Telegram build")
    note = f"Commits since last Telegram build: {len(commits)}"
    full_log = "\n".join(commits)
    caption = get_caption(full_log, note, allow_truncation=False)
    if caption is not None:
        return caption, None
    return get_caption("", note + " · Full list: kagami-commits.txt"), full_log + "\n"


async def send_build(client, files, caption, changelog):
    with TemporaryDirectory(prefix="kagami-telegram-") as tmp:
        files = list(files)
        if changelog is not None:
            log = Path(tmp) / "kagami-commits.txt"
            log.write_text(changelog, encoding="utf-8")
            files.append(str(log))
        captions = [caption, *([""] * (len(files) - 1))]
        print("[+] Caption:", captions)
        print("[+] Sending")
        sent = await client.send_file(
            entity=CHAT_ID,
            file=files,
            caption=captions,
            reply_to=MESSAGE_THREAD_ID,
            parse_mode="html",
        )
        # Telethon returns one message per document when called with a list.
        if not isinstance(sent, list) or len(sent) != len(files) or any(msg is None for msg in sent):
            raise RuntimeError("Telegram did not acknowledge every uploaded document")


def check_environ():
    global CHAT_ID, MESSAGE_THREAD_ID
    if BOT_TOKEN is None:
        print("[-] Invalid BOT_TOKEN")
        exit(1)
    if CHAT_ID is None or CHAT_ID.strip() == "":
        print("[-] Invalid CHAT_ID")
        exit(1)
    try:
        CHAT_ID = int(CHAT_ID)
    except Exception:
        pass
    if RUN_URL is None:
        print("[-] Invalid RUN_URL")
        exit(1)
    if TITLE is None:
        print("[-] Invalid TITLE")
        exit(1)
    if VERSION is None:
        print("[-] Invalid VERSION")
        exit(1)
    if BRANCH is None:
        print("[-] Invalid BRANCH")
        exit(1)
    if MESSAGE_THREAD_ID and MESSAGE_THREAD_ID != "":
        try:
            MESSAGE_THREAD_ID = int(MESSAGE_THREAD_ID)
        except Exception:
            print("[-] Invalid MESSAGE_THREAD_ID")
            exit(1)
    else:
        MESSAGE_THREAD_ID = None


def load_session():
    """Load session from SESSION_STRING env or .kagamibot_session file."""
    from telethon.sessions import StringSession

    session_str = os.environ.get("SESSION_STRING")
    if session_str and session_str.strip():
        return StringSession(session_str.strip()), False
    if SESSION_FILE.exists():
        try:
            s = SESSION_FILE.read_text().strip()
            if s:
                return StringSession(s), False
        except Exception:
            pass
    return StringSession(""), True


def save_session(client):
    """Persist session to file so next run skips ImportBotAuthorization (avoids flood wait)."""
    try:
        session_str = client.session.save()
        try:
            SESSION_FILE.write_text(session_str)
            SESSION_FILE.chmod(0o600)
            print("[+] Session saved to", SESSION_FILE)
        except Exception:
            pass  # CI has no persistent fs
    except Exception as e:
        print("[!] Could not save session:", e)


async def main():
    from telethon import TelegramClient, errors

    print("[+] Uploading to telegram")
    check_environ()
    files = sys.argv[1:]
    print("[+] Files:", files)
    if len(files) <= 0:
        print("[-] No files to upload")
        exit(1)
    caption, changelog = publication(os.environ.get("TELEGRAM_BASE_SHA"))
    session, is_new = load_session()
    client = TelegramClient(session, API_ID, API_HASH)
    try:
        if is_new:
            print("[+] Logging in Telegram with bot (first run, may hit flood wait)")
        else:
            print("[+] Using saved session")
        await client.start(bot_token=BOT_TOKEN)
        if is_new:
            save_session(client)
    except errors.FloodWaitError as e:
        print(f"[-] Flood wait: must wait {e.seconds} seconds (ImportBotAuthorization)")
        print("[-] After next successful run, session will be saved to avoid this.")
        print("[-] Or run once with SESSION_STRING from a machine that already logged in.")
        raise
    try:
        await send_build(client, files, caption, changelog)
        print("[+] Done!")
    finally:
        await client.disconnect()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as e:
        print(f"[-] An error occurred: {e}", file=sys.stderr)
        sys.exit(1)
