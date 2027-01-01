import hashlib
import pathlib
import tempfile
import unittest
import zipfile

from scripts.v2_nba_observation_archive import append_only, unpack, REQUIRED


class ArchiveTests(unittest.TestCase):
    def test_append(self):
        self.assertEqual(append_only({"grade_run_ids": [11]}, {"grade_run_ids": [11, 22]}), [11, 22])
        for bad in ([22], [22, 11], [11, 11], [11, True], [11, "22"]):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                append_only({"grade_run_ids": [11]}, {"grade_run_ids": bad})

    def test_exact_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            z = root / "file.zip"
            with zipfile.ZipFile(z, "w") as f:
                for name in REQUIRED:
                    f.writestr(name, "{}")
            metadata = {"digest": "sha256:" + hashlib.sha256(z.read_bytes()).hexdigest()}
            unpack(z, metadata, root / "valid")
            self.assertTrue((root / "valid" / "target" / "learning-sidecar.json").is_file())
            with self.assertRaises(ValueError):
                unpack(z, {"digest": "sha256:" + "0"*64}, root / "wrong")
            with zipfile.ZipFile(z, "a") as f:
                f.writestr("../outside.json", "{}")
            metadata = {"digest": "sha256:" + hashlib.sha256(z.read_bytes()).hexdigest()}
            with self.assertRaises(ValueError):
                unpack(z, metadata, root / "bad")
            self.assertFalse((root / "outside.json").exists())
