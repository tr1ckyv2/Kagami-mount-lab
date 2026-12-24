import asyncio
import importlib.util
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from html import unescape
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "kagamibot", Path(__file__).resolve().parents[1] / "scripts" / "kagamibot.py"
)
bot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bot)


class TelegramCaptionTest(unittest.TestCase):
    def test_checked_out_subject_with_or_without_push_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            def git(*args):
                subprocess.run(["git", *args], cwd=tmp, check=True, capture_output=True)

            git("init", "-q")
            git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                "commit", "--allow-empty", "-qm", "fix: real subject", "-m", "Not the subject")
            git("checkout", "--detach", "-q")
            for event_message in ("", "Wrong event commit\n\nBody"):
                with self.subTest(event_message=event_message):
                    with patch.dict(os.environ, {"COMMIT_MESSAGE": event_message}):
                        self.assertEqual(bot.commit_subject(tmp), "fix: real subject")

    def test_missing_git_uses_push_subject_then_no_subject(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"COMMIT_MESSAGE": "\n  fix: push subject\n\nBody"}):
                self.assertEqual(bot.commit_subject(tmp), "fix: push subject")
            with patch.dict(os.environ, {"COMMIT_MESSAGE": " \n\t"}):
                self.assertEqual(bot.commit_subject(tmp), "")

    def test_preview_message_format_is_english_and_matches_template(self):
        lines = [
            "23451c1f fix(launcher): polish home screen glass icons",
            "c0a5353b feat(systemui): add iOS notification style",
        ]
        base = "a" * 40
        head = "b" * 40
        with (
            patch.object(bot, "commit_range", return_value=lines),
            patch.multiple(bot, TITLE="Kagami Mount Lab", VERSION="v0.2.0",
                           VERSION_CODE="10543",
                           COMMIT_URL=f"https://github.com/tr1ckyv2/Kagami-mount-lab/commit/{head}",
                           RUN_URL="https://github.com/tr1ckyv2/Kagami-mount-lab/actions/runs/1"),
        ):
            messages = bot.publication(base)
        self.assertEqual(len(messages), 1)
        message = messages[0]
        self.assertIn("<b>🚀 Kagami Mount Lab New Preview Build Released!</b>", message)
        self.assertIn("📦 <b>Version:</b> v0.2.0 (10543)", message)
        self.assertIn("📝 <b>Changelog</b> (2 commits):", message)
        self.assertIn("<pre>23451c1f fix(launcher): polish home screen glass icons\n"
                      "c0a5353b feat(systemui): add iOS notification style</pre>", message)
        self.assertIn(
            f'🔗 <a href="https://github.com/tr1ckyv2/Kagami-mount-lab/compare/{base}...{head}">'
            "View changes</a>",
            message,
        )
        self.assertNotIn("Commits since last Telegram build", message)
        self.assertNotIn("kagami-commits.txt", message)
        self.assertIsNone(re.search(r"[\u4e00-\u9fff]", message))

    def test_no_previous_uses_latest_commit_with_short_hash(self):
        with tempfile.TemporaryDirectory() as tmp:
            def git(*args):
                return subprocess.check_output(["git", "-C", tmp, *args], text=True).strip()

            git("init", "-q")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.invalid")
            git("commit", "--allow-empty", "-qm", "fix: <b>& latest change", "-m", "body")
            short = git("rev-parse", "--short", "HEAD")
            commit_url = f"https://example.invalid/commit/{git('rev-parse', 'HEAD')}"
            with patch.multiple(bot, TITLE="Kagami Mount Lab", VERSION="v0.2.0",
                                VERSION_CODE="10543",
                                COMMIT_URL=commit_url, RUN_URL="https://example.invalid/run/1"):
                messages = bot.publication(None, tmp)
        self.assertEqual(len(messages), 1)
        self.assertIn("📝 <b>Changelog</b> (1 commit):", messages[0])
        self.assertIn(f"<pre>{short} fix: &lt;b&gt;&amp; latest change</pre>", messages[0])
        self.assertIn(f'🔗 <a href="{commit_url}">View changes</a>', messages[0])
        self.assertNotIn("kagami-commits.txt", messages[0])

    def test_oversized_single_commit_is_split_without_truncation(self):
        line = "😄<&" * 1500
        with (
            patch.object(bot, "commit_range", return_value=[line]),
            patch.multiple(bot, TITLE="Kagami Mount Lab", VERSION="v0.2.0", VERSION_CODE="10543",
                           COMMIT_URL="https://example.invalid/commit/" + "b" * 40,
                           RUN_URL="https://example.invalid/run/1"),
        ):
            messages = bot.publication("a" * 40)
        self.assertGreater(len(messages), 1)
        for message in messages:
            self.assertLessEqual(bot.visible_units(message), bot.MESSAGE_LIMIT)
            self.assertNotIn("kagami-commits.txt", message)
            self.assertNotIn(".txt", message)
            self.assertIn(">View changes</a>", message)
        self.assertIn("New Preview Build Released!", messages[0])
        self.assertIn("Changelog (continued)", messages[1])
        blocks = [unescape(block) for message in messages
                  for block in re.findall(r"<pre>(.*?)</pre>", message, re.S)]
        self.assertEqual("".join(blocks), line)
        self.assertNotIn("…", "".join(blocks))

    def test_no_subject_omits_empty_commit_text(self):
        with patch.multiple(bot, COMMIT_URL=None, RUN_URL="https://example.invalid/1",
                            TITLE="Kagami Mount Lab", VERSION="v0.1.7", VERSION_CODE=None):
            messages = bot.build_messages([], None)
        self.assertEqual(len(messages), 1)
        message = messages[0]
        self.assertIn("📝 <b>Changelog</b>:", message)
        self.assertNotIn("(no message)", message)
        self.assertNotIn("<pre>", message)
        self.assertIn('🔗 <a href="https://example.invalid/1">View changes</a>', message)

    def test_uses_every_commit_after_last_published_not_last_attempt(self):
        with tempfile.TemporaryDirectory() as tmp:
            def git(*args):
                return subprocess.check_output(["git", "-C", tmp, *args], text=True).strip()

            git("init", "-q")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.invalid")
            git("commit", "--allow-empty", "-qm", "already sent")
            baseline = git("rev-parse", "HEAD")
            git("commit", "--allow-empty", "-qm", "built but not sent")
            git("commit", "--allow-empty", "-qm", "second change <&")
            git("commit", "--allow-empty", "-qm", "current build", "-m", "body is omitted")
            commits = bot.commit_range(baseline, tmp)
            subjects = [entry.split(" ", 1)[1] for entry in commits]
            self.assertEqual(subjects, ["built but not sent", "second change <&", "current build"])
            with patch.multiple(bot, TITLE="Kagami Mount Lab", VERSION="v0.2.0",
                                VERSION_CODE="10543",
                                COMMIT_URL=None, RUN_URL=None):
                messages = bot.publication(baseline, tmp)
            self.assertEqual(len(messages), 1)
            message = messages[0]
            self.assertIn("📝 <b>Changelog</b> (3 commits):", message)
            self.assertIn("second change &lt;&amp;", message)
            self.assertNotIn("already sent", message)
            self.assertNotIn("body is omitted", message)
            with self.assertRaisesRegex(ValueError, "no commits"):
                bot.publication(git("rev-parse", "HEAD"), tmp)
            with self.assertRaisesRegex(ValueError, "baseline commit SHA"):
                bot.commit_range("--all", tmp)
            git("checkout", "--detach", baseline)
            git("commit", "--allow-empty", "-qm", "an unrelated commit")
            diverged = git("rev-parse", "HEAD")
            git("checkout", "-q", "-")
            with self.assertRaisesRegex(ValueError, "not an ancestor"):
                bot.commit_range(diverged, tmp)

    def test_long_commit_range_splits_text_messages_without_txt_attachment(self):
        lines = [f"{i:07x} change <& {i} " + "🧪" * 50 for i in range(80)]
        with (
            patch.object(bot, "commit_range", return_value=lines),
            patch.multiple(bot, TITLE="Kagami Mount Lab", VERSION="v0.2.0", VERSION_CODE="10543",
                           COMMIT_URL="https://example.invalid/commit/" + "b" * 40,
                           RUN_URL="https://example.invalid/run/1"),
        ):
            messages = bot.publication("a" * 40)
        self.assertGreater(len(messages), 1)
        for message in messages:
            self.assertLessEqual(bot.visible_units(message), bot.MESSAGE_LIMIT)
            self.assertNotIn("kagami-commits.txt", message)
            self.assertNotIn(".txt", message)
            self.assertIn("🔗 ", message)
            self.assertIn(">View changes</a>", message)
        self.assertIn("<b>🚀 Kagami Mount Lab New Preview Build Released!</b>", messages[0])
        self.assertIn("📝 <b>Changelog</b> (80 commits):", messages[0])
        for message in messages[1:]:
            self.assertIn("Changelog (continued)", message)
            self.assertIn("<b>Version:</b> v0.2.0 (10543)", message)
        sent_lines = []
        for message in messages:
            for block in re.findall(r"<pre>(.*?)</pre>", message, re.S):
                sent_lines.extend(unescape(block).splitlines())
        self.assertEqual(sent_lines, lines)

    def test_send_build_sends_text_messages_first_then_files_without_txt(self):
        class Client:
            def __init__(self):
                self.calls = []
                self.files = []

            async def send_message(self, **kwargs):
                self.calls.append(("message", kwargs))
                return object()

            async def send_file(self, **kwargs):
                self.calls.append(("file", kwargs))
                self.files.append(kwargs["file"])
                return object()

        client = Client()
        messages = ["first message", "second message"]
        asyncio.run(bot.send_build(client, ["module.zip"], messages))
        self.assertEqual([kind for kind, _ in client.calls], ["message", "message", "file"])
        self.assertEqual(
            [kwargs["message"] for kind, kwargs in client.calls if kind == "message"],
            messages,
        )
        message_kwargs = client.calls[0][1]
        self.assertEqual(message_kwargs["parse_mode"], "html")
        self.assertFalse(message_kwargs["link_preview"])
        file_kwargs = client.calls[-1][1]
        self.assertEqual(file_kwargs["caption"], "")
        self.assertEqual(client.files, ["module.zip"])
        self.assertFalse(any(str(name).endswith(".txt") for name in client.files))

    def test_session_is_saved_privately_under_a_new_directory(self):
        class Session:
            def save(self):
                return "persisted-session"

        class Client:
            session = Session()

        with tempfile.TemporaryDirectory() as tmp:
            session_file = Path(tmp) / "state" / "telegram.session"
            with patch.object(bot, "SESSION_FILE", session_file):
                bot.save_session(Client())
            self.assertEqual(session_file.read_text(), "persisted-session")
            if os.name == "posix":
                self.assertEqual(session_file.stat().st_mode & 0o777, 0o600)
                self.assertEqual(session_file.parent.stat().st_mode & 0o777, 0o700)

    def test_persistent_session_path_is_outside_the_repository_by_default(self):
        self.assertNotIn("Kagami-mount-lab", str(bot.SESSION_FILE))
        self.assertNotEqual(
            bot.SESSION_FILE.parent,
            Path(__file__).resolve().parents[1] / "scripts",
        )

    def test_persistent_session_path_can_be_overridden_by_environment(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "custom.session"
            script = (
                "import importlib.util, sys; "
                "spec = importlib.util.spec_from_file_location('kb', sys.argv[1]); "
                "module = importlib.util.module_from_spec(spec); "
                "spec.loader.exec_module(module); "
                "print(module.SESSION_FILE)"
            )
            source = Path(__file__).resolve().parents[1] / "scripts" / "kagamibot.py"
            with patch.dict(os.environ, {"KAGAMIBOT_SESSION_FILE": str(target)}):
                output = subprocess.check_output(
                    [sys.executable, "-c", script, str(source)], text=True, env=os.environ
                )
            self.assertEqual(Path(output.strip()), target.resolve())

    def test_an_incomplete_telegram_receipt_is_an_error(self):
        class MessageClient:
            async def send_message(self, **_kwargs):
                return None

            async def send_file(self, **_kwargs):
                return object()

        with self.assertRaisesRegex(RuntimeError, "did not acknowledge a message"):
            asyncio.run(bot.send_build(MessageClient(), ["module.zip"], ["message"]))

        class FileClient:
            async def send_message(self, **_kwargs):
                return object()

            async def send_file(self, **_kwargs):
                return None

        with self.assertRaisesRegex(RuntimeError, "did not acknowledge uploaded document"):
            asyncio.run(bot.send_build(FileClient(), ["module.zip"], ["message"]))


if __name__ == "__main__":
    unittest.main()
