import asyncio
import importlib.util
import os
from pathlib import Path
import re
import subprocess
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

    def test_caption_escapes_user_text_and_keeps_links(self):
        with (patch.multiple(bot, TITLE="Kagami Build", BRANCH="main", VERSION="v0.1.7",
                            COMMIT_URL="https://example.invalid/commit/abc",
                            RUN_URL="https://example.invalid/run/1"),
             patch.object(bot, "commit_subject", return_value="fix: <b>& `ticks`")):
            caption = bot.get_caption()
            self.assertIn("<code>fix: &lt;b&gt;&amp; `ticks`</code>", caption)
            self.assertIn("#ci_v0.1.7", caption)
            self.assertIn('href="https://example.invalid/commit/abc"', caption)
            self.assertIn('href="https://example.invalid/run/1"', caption)

    def test_long_unicode_subject_is_truncated_without_losing_metadata(self):
        with (
            patch.multiple(bot, TITLE="Kagami Build", BRANCH="main", VERSION="v0.1.7",
                           COMMIT_URL="https://example.invalid/abc", RUN_URL="https://example.invalid/1"),
            patch.object(bot, "commit_subject", return_value="😄<&" * 700),
        ):
            caption = bot.get_caption()
            visible = unescape(re.sub(r"<[^>]+>", "", caption))
            self.assertLessEqual(bot.units(visible), bot.CAPTION_LIMIT)
            self.assertIn("…</code>", caption)
            self.assertIn(">Commit</a>", caption)
            self.assertIn(">Workflow run</a>", caption)

    def test_no_subject_omits_empty_commit_text(self):
        with (
            patch.multiple(bot, COMMIT_URL=None, RUN_URL="https://example.invalid/1"),
            patch.object(bot, "commit_subject", return_value=""),
        ):
            caption = bot.get_caption()
            self.assertNotIn("(no message)", caption)
            self.assertNotIn("<code>", caption)
            self.assertNotIn(">Commit</a>", caption)
            self.assertIn(">Workflow run</a>", caption)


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
            caption, file_text = bot.publication(baseline, tmp)
            self.assertIsNone(file_text)
            self.assertIn("Commits since last Telegram build: 3", caption)
            self.assertIn("second change &lt;&amp;", caption)
            self.assertNotIn("already sent", caption)
            self.assertNotIn("body is omitted", caption)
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

    def test_attachment_keeps_the_complete_commit_range_and_caption_links(self):
        lines = [f"{i:07x} change <& {i} " + "🧪" * 50 for i in range(40)]
        with (
            patch.object(bot, "commit_range", return_value=lines),
            patch.multiple(bot, COMMIT_URL="https://example.invalid/commit",
                           RUN_URL="https://example.invalid/run"),
        ):
            caption, changelog = bot.publication("a" * 40)
        self.assertEqual(changelog, "\n".join(lines) + "\n")
        self.assertIn("40 · Full list: kagami-commits.txt", caption)
        self.assertIn(">Commit</a>", caption)
        self.assertIn(">Workflow run</a>", caption)
        visible = unescape(re.sub(r"<[^>]+>", "", caption))
        self.assertLessEqual(bot.units(visible), bot.CAPTION_LIMIT)

        class Client:
            async def send_file(self, **kwargs):
                self.posts = kwargs
                self.log = Path(kwargs["file"][1]).read_text(encoding="utf-8")
                return [object(), object()]

        client = Client()
        asyncio.run(bot.send_build(client, ["module.zip"], caption, changelog))
        self.assertEqual(client.posts["file"][0], "module.zip")
        self.assertEqual(Path(client.posts["file"][1]).name, "kagami-commits.txt")
        self.assertEqual(client.posts["caption"], [caption, ""])
        self.assertEqual(client.log, changelog)

    def test_an_incomplete_telegram_receipt_is_an_error(self):
        class Client:
            async def send_file(self, **_kwargs):
                return [object()]

        with self.assertRaisesRegex(RuntimeError, "did not acknowledge every"):
            asyncio.run(bot.send_build(Client(), ["module.zip"], "Caption", "full log"))


if __name__ == "__main__":
    unittest.main()
