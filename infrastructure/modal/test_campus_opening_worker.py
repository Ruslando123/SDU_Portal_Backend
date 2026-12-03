import tempfile
import unittest
from pathlib import Path

from campus_opening_worker import ROUTES, STUDENTS, actor_mask, events, returning, section_read_diagnostics, summarize


class CampusOpeningWorkerTest(unittest.TestCase):
    def test_journey_matrix_and_real_windows(self):
        epoch=1700000000000
        rows=[]
        for actor in range(1,STUDENTS+1):
            order=(actor-1)*9973%8000
            arrival=(order//800)*60000+100+(order%800)*57800//800
            for slot,route in ROUTES.items():
                if not (actor_mask(actor)&(1<<slot)):
                    continue
                if slot<5: milliseconds=arrival+slot*3
                elif slot==20: milliseconds=882000+order*14000//8000
                else: milliseconds=600000+(slot-10)//2*60000+1000+(order%8000)*25000//8000+(slot%2)*1000
                at=epoch+milliseconds
                rows.append((actor,slot,at,at+13,12.5,201 if route=='enroll' else 200,'success'))
        def val(value,stat='count'):
            return {'values':{stat:value}}
        summary={'metrics':{'campus_epoch_ms':val(epoch,'value'),'campus_completed_actors':val(8000),
                 'dropped_iterations':val(0),'iterations':val(8000),'http_reqs':val(118000),'vus_max':val(8000,'max')}}
        metrics,gate=summarize(summary,0,rows,2000)
        self.assertTrue(gate['passed'],gate)
        self.assertEqual(metrics['arrivals_by_minute'],[800]*10)
        self.assertEqual((metrics['enrolled'],metrics['read'],metrics['login']),(38000,62000,6000))
        self.assertEqual(metrics['phases']['opening']['requests'],34000)
        self.assertEqual(metrics['phases']['registration']['requests'],84000)
        self.assertEqual(metrics['phases']['registration']['p95_ms'],12.5)
        self.assertEqual(len(rows),118000)
        index=next(i for i,row in enumerate(rows) if row[:2]==(189,16))
        primary=rows[index]
        actor,slot,start,*_=primary
        rows[index]=(actor,slot,start,start+4000,4000,0,'timeout',1)
        rows.append((actor,slot,start+4150,start+4164,14,200,'success',2))
        summary['metrics']['http_reqs']=val(118001)
        measured,recovered=summarize(summary,0,rows,2000)
        self.assertFalse(recovered['passed'])
        self.assertTrue(recovered['journeys_passed'],recovered)
        self.assertEqual((118001,118000,1,1,38000),
                         tuple(measured[k] for k in ('requests','logical_requests','errors','first_attempt_errors','enrolled')))
        self.assertEqual(dict(primary_timeouts=1,retry_attempts=1,retry_successes=1,retry_failures=0),
                         measured['section_read_recovery'])
        rows[-1]=(actor,slot,start+4150,start+8150,4000,0,'timeout',2)
        measured,failed=summarize(summary,0,rows,2000)
        self.assertFalse(failed['journeys_passed'])
        self.assertEqual(2,measured['errors'])
        self.assertEqual(1,measured['section_read_recovery']['retry_failures'])
        rows[index]=primary
        _,spurious=summarize(summary,0,rows,2000)
        self.assertFalse(spurious['checks']['valid_read_retries'])
        rows.pop()
        summary['metrics']['http_reqs']=val(118000)
        missing=rows.pop()
        rows.append(rows[0])
        _,bad=summarize(summary,0,rows,2000)
        self.assertFalse(bad['checks']['exact_user_journeys'])
        self.assertTrue(bad['checks']['source_consistency'])
        rows[-1]=(*missing[:4],4001.0,0,'timeout')
        measured,bad=summarize(summary,0,rows,2000)
        self.assertEqual(measured['errors'],1)
        self.assertFalse(bad['checks']['correct_registration'])
        self.assertTrue(bad['checks']['exact_user_journeys'])

    def test_balanced_identity_cohorts_and_request_evidence(self):
        self.assertEqual(sum(returning(n) for n in range(1,8001)),2000)
        self.assertEqual(sum(returning(n) and n%20==0 for n in range(1,8001)),100)
        with tempfile.TemporaryDirectory() as folder:
            logfile=Path(folder)/'console'
            logfile.write_text('time=* msg="CAMPUS_REQ 1 3 1700000000001 1700000000004 1.532 200 success"\n')
            self.assertEqual(events(logfile),[(1,3,1700000000001,1700000000004,1.532,200,'success')])
            logfile.write_text('msg="CAMPUS_REQ 189 16 14 15 1.0 200 success 2"\n'
                               'msg="CAMPUS_READ_DIAG 189 16 1 20000000-0000-4000-8000-000000189017 0 1050 0 - 0 0.1 3999.8 0 3999.9"\n')
            self.assertEqual(events(logfile),[(189,16,14,15,1.0,200,'success',2)])
            diag=section_read_diagnostics(logfile)
            self.assertEqual((1,False,3999.8,None),(diag['total'],diag['truncated'],diag['samples'][0]['waiting'],
                                                   diag['samples'][0]['connecting']))
            logfile.write_text('msg="CAMPUS_REQ 189 17 14 15 1.0 201 success 2"\n')
            with self.assertRaises(ValueError):events(logfile)
            logfile.write_text('time=* msg="CAMPUS_REQ 8001 9 0 0 - 0 timeout"\n')
            with self.assertRaises(ValueError):events(logfile)


if __name__=='__main__':
    unittest.main()
