import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import publish


class PreviewTests(unittest.TestCase):
    def test_package_is_single_html_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            publish.pack(Path(tmp))
            with zipfile.ZipFile(Path(tmp) / publish.PACKAGE) as archive:
                self.assertEqual(archive.namelist(), ["index.html"])
                self.assertIn(b"default-src 'none'", archive.read("index.html"))

    def test_expandable_notes_paginate_and_escape(self):
        rows = [f"abc1234 {i:02} " + "🌙<&>" * 55 for i in range(50)]
        chunks = publish.pages(rows)
        self.assertGreater(len(chunks), 1)
        for i, chunk in enumerate(chunks, 1):
            self.assertIn(f"{i}/{len(chunks)}", chunk)
            self.assertIn("<blockquote expandable>", chunk)
            self.assertIn("&lt;&amp;&gt;", chunk)
            self.assertLess(len(chunk.encode("utf-16-le")) // 2, 4096)
        self.assertEqual(sum(chunk.count("abc1234") for chunk in chunks), len(rows))
        self.assertEqual(publish.pages([]), [])

    def test_invalid_responses_are_not_delivery(self):
        for payload in (None, {}, {"ok": False, "result": {"message_id": 1}},
                        {"ok": True}, {"ok": True, "result": {"message_id": True}},
                        {"ok": True, "result": {"message_id": 0}}):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                publish.message_id(payload)

    def test_document_then_folded_notes_in_same_topic(self):
        replies = [io.BytesIO(b'{"ok":true,"result":{"message_id":123}}'),
                   io.BytesIO(b'{"ok":true,"result":{"message_id":124}}')]
        env = {"TELEGRAM_BOT_TOKEN": "123:fake", "TELEGRAM_CHAT_ID": "-10099",
               "MESSAGE_THREAD_ID": "42"}
        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", env), \
             patch("urllib.request.urlopen", side_effect=replies) as send, \
             patch("subprocess.check_output", return_value="abc1234 fix <layout>\n"):
            path = Path(tmp)
            publish.pack(path)
            publish.publish(path)
            document, notes = [entry.args[0] for entry in send.call_args_list]
            self.assertTrue(document.full_url.endswith("/sendDocument"))
            self.assertIn(b'filename="kagami-diagnostics-preview.zip"', document.data)
            self.assertTrue(notes.full_url.endswith("/sendMessage"))
            body = json.loads(notes.data)
            self.assertEqual(body["message_thread_id"], "42")
            self.assertEqual(body["reply_parameters"]["message_id"], 123)
            self.assertIn("<blockquote expandable>abc1234 fix &lt;layout&gt;", body["text"])

    def test_unconfirmed_document_does_not_send_notes(self):
        env = {"TELEGRAM_BOT_TOKEN": "123:fake", "TELEGRAM_CHAT_ID": "-10099",
               "MESSAGE_THREAD_ID": ""}
        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", env), \
             patch("urllib.request.urlopen", return_value=io.BytesIO(b'{"ok":true}')) as send, \
             patch("subprocess.check_output", return_value="abc1234 note\n"):
            path = Path(tmp)
            publish.pack(path)
            with self.assertRaisesRegex(ValueError, "could not be confirmed"):
                publish.publish(path)
            self.assertEqual(send.call_count, 1)


if __name__ == "__main__":
    unittest.main()
