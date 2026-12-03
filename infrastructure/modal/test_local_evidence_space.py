import errno
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import local_evidence_space as space


class EvidenceStorageTest(unittest.TestCase):
    def test_low_available_space_refuses_before_writing(self):
        with tempfile.TemporaryDirectory() as root, patch.object(space.shutil, 'disk_usage',
                return_value=SimpleNamespace(free=space.MIN_FREE-1)), patch.object(space.tempfile, 'TemporaryFile') as write:
            with self.assertRaisesRegex(RuntimeError, 'Insufficient local evidence'):
                space.verify_evidence_space(Path(root))
            write.assert_not_called()

    def test_real_probe_preserves_old_evidence_on_success_and_writeback_failure(self):
        with tempfile.TemporaryDirectory() as root, patch.object(space, 'PROBE_SIZE', 4097), patch.object(
                space.shutil, 'disk_usage', return_value=SimpleNamespace(free=space.MIN_FREE)):
            directory = Path(root)
            previous = directory/'report.json'
            previous.write_bytes(b'previous result')
            space.verify_evidence_space(directory)
            seen = []
            def full_disk(descriptor):
                seen.append(space.os.fstat(descriptor).st_size)
                raise OSError(errno.ENOSPC, 'No space left on device')
            with patch.object(space.os, 'fsync', side_effect=full_disk):
                with self.assertRaisesRegex(RuntimeError, 'No space left on device'):
                    space.verify_evidence_space(directory)
            self.assertEqual(seen,[4097])
            self.assertEqual(list(directory.iterdir()),[previous])
            self.assertEqual(previous.read_bytes(),b'previous result')
