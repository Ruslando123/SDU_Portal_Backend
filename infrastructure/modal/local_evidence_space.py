"""Operator-side evidence storage checks. Never deletes existing artifacts."""
import os
from pathlib import Path
import shutil
import tempfile


MIB = 1024**2
MIN_FREE = 256 * MIB
PROBE_SIZE = 96 * MIB


def verify_evidence_space(directory: Path):
    try:
        directory.mkdir(parents=True, exist_ok=True)
        free = shutil.disk_usage(directory).free
        if free < MIN_FREE:
            raise RuntimeError(f'Insufficient local evidence space: {free // MIB} MiB available in {directory}; '
                               f'at least {MIN_FREE // MIB} MiB required before a paid run')
        with tempfile.TemporaryFile(dir=directory, prefix='.evidence-space-') as probe:
            written = 0
            while written < PROBE_SIZE:
                block = os.urandom(min(MIB, PROBE_SIZE-written))
                if probe.write(block) != len(block):
                    raise OSError('Short write on local evidence filesystem')
                written += len(block)
            probe.flush()
            os.fsync(probe.fileno())
    except OSError as error:
        raise RuntimeError(f'Local evidence storage check failed in {directory}: {error}; '
                           f'the operator must be able to write and sync {PROBE_SIZE // MIB} MiB') from error
