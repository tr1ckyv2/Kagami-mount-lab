"""Publish only the standalone, root-free diagnostics preview."""
import html
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE = "kagami-diagnostics-preview.zip"


def pages(rows):
    chunks = []
    current = []
    used = 0
    for row in rows:
        escaped = html.escape(row[:240], quote=False)
        size = len(escaped.encode("utf-16-le")) // 2 + 1
        if current and used + size > 3400:
            chunks.append(current)
            current, used = [], 0
        current.append(escaped)
        used += size
    if current:
        chunks.append(current)
    return [
        f"<b>Tanılama değişiklikleri · {i}/{len(chunks)}</b>\n"
        "<blockquote expandable>" + "\n".join(chunk) + "</blockquote>"
        for i, chunk in enumerate(chunks, 1)
    ]


def message_id(payload):
    if not isinstance(payload, dict) or payload.get("ok") is not True:
        raise ValueError("Telegram did not confirm delivery")
    result = payload.get("result")
    mid = result.get("message_id") if isinstance(result, dict) else None
    if type(mid) is not int or mid <= 0:
        raise ValueError("Telegram returned no valid message ID")
    return mid


def pack(output):
    output.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output / PACKAGE, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.write(HERE / "index.html", "index.html")


def publish(output):
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    chat = os.environ.get("TELEGRAM_CHAT_ID", "")
    thread = os.environ.get("MESSAGE_THREAD_ID", "")
    if not re.fullmatch(r"\d+:[\w-]+", token) or not re.fullmatch(r"-?\d+|@[A-Za-z0-9_]+", chat):
        raise ValueError("Telegram bot or destination is missing or invalid")
    fields = {"chat_id": chat}
    if thread:
        if not re.fullmatch(r"[1-9]\d*", thread):
            raise ValueError("Telegram topic ID is invalid")
        fields["message_thread_id"] = thread

    def call(method, data, content_type):
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{token}/{method}",
            data=data,
            headers={"Content-Type": content_type},
        )
        try:
            with urllib.request.urlopen(req, timeout=40) as response:
                return message_id(json.load(response))
        except urllib.error.HTTPError as error:
            raise ValueError(f"Telegram HTTP {error.code}") from None
        except (urllib.error.URLError, OSError, ValueError):
            raise ValueError("Telegram delivery could not be confirmed") from None

    log = subprocess.check_output(
        ["git", "log", "-50", "--format=%h %s", "--",
         "tools/diagnostics-preview", ".github/workflows/diagnostics-preview.yml"],
        text=True,
    ).splitlines()
    boundary = uuid.uuid4().hex
    fields["caption"] = "Kagami · salt okunur tanılama (root veya kernel modülü içermez)"
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        for key, value in fields.items()
    ]
    parts.extend([
        f'--{boundary}\r\nContent-Disposition: form-data; name="document"; filename="{PACKAGE}"\r\n'
        'Content-Type: application/zip\r\n\r\n'.encode(),
        (output / PACKAGE).read_bytes(),
        f"\r\n--{boundary}--\r\n".encode(),
    ])
    document = call("sendDocument", b"".join(parts), f"multipart/form-data; boundary={boundary}")
    print(f"Telegram document message ID: {document}", flush=True)
    fields.pop("caption")
    for page in pages(log):
        data = {**fields, "text": page, "parse_mode": "HTML",
                "reply_parameters": {"message_id": document}}
        mid = call("sendMessage", json.dumps(data).encode(), "application/json")
        print(f"Telegram notes message ID: {mid}", flush=True)


if __name__ == "__main__":
    out = Path("preview-out")
    try:
        pack(out)
        if sys.argv[1:] == ["--telegram"]:
            publish(out)
        elif sys.argv[1:]:
            raise ValueError("Expected no arguments or --telegram")
    except ValueError as error:
        sys.exit(str(error))
