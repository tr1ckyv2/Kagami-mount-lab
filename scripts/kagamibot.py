import asyncio
from html import escape, unescape
import os
from pathlib import Path
import re
import subprocess
import sys

API_ID = 611335
API_HASH = "d524b414d21f4d37f08684c1df41ac9c"

# Session file kept outside the checkout so CI runs on the same runner reuse the
# bot login instead of calling ImportBotAuthorization on every build.
SESSION_FILE = Path(
    os.environ.get(
        "KAGAMIBOT_SESSION_FILE",
        Path.home() / ".config" / "kagamibot" / "telegram.session",
    )
).expanduser()

BOT_TOKEN = os.environ.get("BOT_TOKEN")
CHAT_ID = os.environ.get("CHAT_ID")
MESSAGE_THREAD_ID = os.environ.get("MESSAGE_THREAD_ID")
COMMIT_URL = os.environ.get("COMMIT_URL")
RUN_URL = os.environ.get("RUN_URL")
TITLE = os.environ.get("TITLE")
VERSION = os.environ.get("VERSION")
VERSION_CODE = os.environ.get("VERSION_CODE")
MESSAGE_LIMIT = 4096


def git_log_line(fmt, cwd=None):
    if cwd is None:
        cwd = Path(__file__).resolve().parent.parent
    try:
        result = subprocess.run(
            ["git", "log", "-1", f"--format={fmt}", "HEAD", "--"],
            cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace",
            check=True, timeout=5,
        )
        lines = result.stdout.strip().splitlines()
        if lines and lines[0].strip():
            return lines[0].strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return ""


def commit_subject(cwd=None):
    """Prefer the commit that was actually checked out and packaged."""
    line = git_log_line("%s", cwd)
    if line:
        return " ".join(line.split())
    return next((" ".join(line.split())
                 for line in os.environ.get("COMMIT_MESSAGE", "").splitlines()
                 if line.strip()), "")


def latest_commit(cwd=None):
    """Return the checked-out commit as 'short-hash subject' for a first/manual build."""
    return git_log_line("%h %s", cwd) or commit_subject(cwd)


def units(text):
    # Telegram uses UTF-16 offsets for message lengths.
    return len(text.encode("utf-16-le")) // 2


def shorten(text, limit):
    if units(text) <= limit:
        return text
    if limit <= 0:
        return ""
    chars = []
    used = 0
    for char in text:
        width = units(char)
        if used + width > limit - 1:
            break
        chars.append(char)
        used += width
    return "".join(chars).rstrip() + "…"


def visible_units(html_text):
    return units(unescape(re.sub(r"<[^>]+>", "", html_text)))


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


def changes_url(previous=None):
    if COMMIT_URL and previous:
        match = re.match(r"^(.*)/commit/([0-9a-fA-F]{7,64})/?$", COMMIT_URL)
        if match:
            base, head = match.groups()
            return f"{base}/compare/{previous}...{head}"
    return COMMIT_URL or RUN_URL


def commit_label(count):
    return "1 commit" if count == 1 else f"{count} commits"


def split_units(text, limit):
    """Split text into chunks of at most limit UTF-16 units without breaking characters."""
    pieces = []
    current = []
    used = 0
    for char in text:
        width = units(char)
        if current and used + width > limit:
            pieces.append("".join(current))
            current = []
            used = 0
        current.append(char)
        used += width
    if current or not pieces:
        pieces.append("".join(current))
    return pieces


def build_messages(lines, previous=None):
    """Build Telegram HTML text messages, splitting only when Telegram's 4096 limit needs it."""
    lines = [line for line in lines if line]
    title = shorten((TITLE or "Kagami Mount Lab").strip(), 100)
    version = shorten((VERSION or "").strip(), 80)
    version_code = shorten((VERSION_CODE or "").strip(), 40)
    version_text = version + (f" ({version_code})" if version and version_code else version_code)

    first_header = [
        f"<b>🚀 {escape(title)} New Preview Build Released!</b>",
        "",
    ]
    if version_text:
        first_header.append(f"📦 <b>Version:</b> {escape(version_text)}")
    count = len(lines)
    if count:
        first_header.append(f"📝 <b>Changelog</b> ({commit_label(count)}):")
    else:
        first_header.append("📝 <b>Changelog</b>:")
    first_header_html = "\n".join(first_header)

    continuation_header = [f"<b>📝 {escape(title)} — Changelog (continued)</b>"]
    if version_text:
        continuation_header.append(f"📦 <b>Version:</b> {escape(version_text)}")
    continuation_header_html = "\n".join(continuation_header)

    link = changes_url(previous)
    footer_html = f'🔗 <a href="{escape(link, quote=True)}">View changes</a>' if link else ""
    body = "<pre>" + "\n".join(escape(line) for line in lines) + "</pre>" if lines else ""
    full = first_header_html + ("\n" + body if body else "") + (
        "\n\n" + footer_html if footer_html else ""
    )
    if visible_units(full) <= MESSAGE_LIMIT:
        return [full]

    overhead = max(visible_units(first_header_html), visible_units(continuation_header_html)) + \
        visible_units(footer_html) + 4
    budget = max(MESSAGE_LIMIT - overhead - 64, 200)
    segments = []
    for line in lines:
        segments.extend(split_units(line, budget))

    chunks = []
    current = []
    used = 0
    for segment in segments:
        add = units(segment) + (1 if current else 0)
        if current and used + add > budget:
            chunks.append(current)
            current = []
            used = 0
            add = units(segment)
        current.append(segment)
        used += add
    if current:
        chunks.append(current)

    messages = []
    for index, chunk in enumerate(chunks):
        header_html = first_header_html if index == 0 else continuation_header_html
        message = header_html + "\n<pre>" + "\n".join(escape(segment) for segment in chunk) + "</pre>"
        if footer_html:
            message += "\n\n" + footer_html
        messages.append(message)
    return messages


def publication(previous=None, cwd=None):
    if not previous:
        line = latest_commit(cwd)
        return build_messages([line] if line else [], None)
    commits = commit_range(previous, cwd)
    if not commits:
        raise ValueError("The checkout has no commits after the last Telegram build")
    return build_messages(commits, previous)


async def send_build(client, files, messages):
    files = list(files)
    messages = list(messages)
    print(f"[+] Messages: {len(messages)} ({', '.join(str(visible_units(m)) for m in messages)} chars)")
    print("[+] Sending")
    sent_messages = []
    for message in messages:
        sent = await client.send_message(
            entity=CHAT_ID,
            message=message,
            parse_mode="html",
            link_preview=False,
            reply_to=MESSAGE_THREAD_ID,
        )
        if sent is None:
            raise RuntimeError("Telegram did not acknowledge a message")
        sent_messages.append(sent)

    sent_files = []
    for file in files:
        sent = await client.send_file(
            entity=CHAT_ID,
            file=file,
            caption="",
            reply_to=MESSAGE_THREAD_ID,
        )
        if sent is None:
            raise RuntimeError("Telegram did not acknowledge uploaded document")
        sent_files.append(sent)
    return sent_messages, sent_files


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
    if MESSAGE_THREAD_ID and MESSAGE_THREAD_ID != "":
        try:
            MESSAGE_THREAD_ID = int(MESSAGE_THREAD_ID)
        except Exception:
            print("[-] Invalid MESSAGE_THREAD_ID")
            exit(1)
    else:
        MESSAGE_THREAD_ID = None


def load_session():
    """Load session from SESSION_STRING env or the persistent SESSION_FILE."""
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
    """Persist the bot session so later runs skip ImportBotAuthorization (avoids flood wait)."""
    try:
        session_str = client.session.save()
        SESSION_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(SESSION_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as handle:
            handle.write(session_str)
        SESSION_FILE.chmod(0o600)
        print("[+] Session saved to", SESSION_FILE)
    except Exception as e:
        print("[!] Could not save session:", e)


async def main():
    from telethon import TelegramClient, errors
    from telethon.sessions import StringSession

    print("[+] Uploading to telegram")
    check_environ()
    files = sys.argv[1:]
    print("[+] Files:", files)
    if len(files) <= 0:
        print("[-] No files to upload")
        exit(1)
    messages = publication(os.environ.get("TELEGRAM_BASE_SHA"))
    session, is_new = load_session()
    client = TelegramClient(session, API_ID, API_HASH)
    try:
        if is_new:
            print("[+] Logging in Telegram with bot (no SESSION_STRING or saved session yet)")
        else:
            print("[+] Using saved session")
        try:
            await client.start(bot_token=BOT_TOKEN)
        except errors.UnauthorizedError:
            if is_new:
                raise
            print("[!] Saved session is no longer authorized; logging in with bot again")
            await client.disconnect()
            client = TelegramClient(StringSession(""), API_ID, API_HASH)
            await client.start(bot_token=BOT_TOKEN)
            is_new = True
        if is_new:
            save_session(client)
    except errors.FloodWaitError as e:
        print(f"[-] Flood wait: must wait {e.seconds} seconds (ImportBotAuthorization)")
        print("[-] After next successful run, session will be saved to avoid this.")
        print("[-] Or run once with SESSION_STRING from a machine that already logged in.")
        raise
    try:
        await send_build(client, files, messages)
        print("[+] Done!")
    finally:
        await client.disconnect()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as e:
        print(f"[-] An error occurred: {e}", file=sys.stderr)
        sys.exit(1)
