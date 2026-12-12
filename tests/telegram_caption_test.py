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


if __name__ == "__main__":
    unittest.main()
