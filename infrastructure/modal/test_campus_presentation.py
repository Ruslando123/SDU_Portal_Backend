import gzip
import json
from pathlib import Path
import tempfile
import unittest

from campus_presentation import replay_data, timeline


class CampusReplayDataTest(unittest.TestCase):
    def test_timed_out_lookup_and_retry_are_separate_from_acknowledgement(self):
        epoch = 1_700_000_000_000
        rows = [(189, 16, 781000, 785000, 0, 0, "timeout", 1),
                (189, 16, 785192, 785220, 25, 200, "success", 2),
                (189, 17, 839995, 840010, 15, 201, "success", 1),
                (200, 20, 887110, 887125, 15, 200, "success", 1)]
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "requests.gz"
            with gzip.open(archive, "wt") as out:
                out.write("actor\tslot\tstart_ms\tend_ms\thttp_duration_ms\tstatus\toutcome\tattempt\n")
                for actor, slot, start, end, ms, status, outcome, attempt in rows:
                    out.write(f"{actor}\t{slot}\t{epoch + start}\t{epoch + end}\t{ms}\t{status}\t{outcome}\t{attempt}\n")
            trace = timeline(archive, {"window_started_ms": epoch, "duration_seconds": 900, "requests": 4})
        self.assertEqual([(s["kind"], s["attempt"], s["status"]) for s in trace["studentEvents"]],
                         [("sections", 1, 0), ("sections", 2, 200), ("enroll", 1, 201)])
        self.assertEqual(trace["waves"][168], [0, 0, 0, 1, 0])
        self.assertEqual(sum(b[4] for b in trace["bins"]), 1)

    def test_missing_evidence_and_other_runs_sql_do_not_confirm_student(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            run = dict(id="modal-20261127T060159Z-6ed083", kind="student-selection", status="failed",
                       finished_at="2026-11-27T06:20:15+00:00", selection={"profile": "campus-opening"})
            (directory / "report.json").write_text(json.dumps(run))
            data = replay_data(directory)
            self.assertIsNone(data["trace"])
            self.assertEqual(data["waves"], [])
            self.assertEqual(data["student"], {"id": 189, "dbCourses": None, "events": []})
            (directory / "campus-student-distribution.json").write_text(json.dumps({
                "run_id": "modal-20261126T193626Z-7b3334", "counts": {"actor_189": {"distinct_courses": 5}}}))
            with self.assertRaisesRegex(ValueError, "another run"):
                replay_data(directory)
