import datetime as dt
import unittest
from unittest.mock import patch
from scripts.propline_historical_learning import historical_report, samples, walk_forward
from tests.test_propline_game_benchmark import row, event, START

class HistoricalLearningTests(unittest.TestCase):
    def test_complete_private_paired_history(self):
        report=historical_report([row()],[event()])
        self.assertEqual(report['coverage']['matched_games'],1)
        self.assertEqual(len(report['groups']),3)
        self.assertTrue(all(g['status']=='INSUFFICIENT_HISTORICAL_EVIDENCE' for g in report['groups']))
        self.assertNotIn('Dallas',str(report))

    def test_strict_timing_and_ambiguity(self):
        e=event()
        e['closing'][0]['closing_last_seen_at']=START
        self.assertEqual(len(historical_report([row()],[e])['groups']),3)
        e['closing'][0]['closing_at']=START
        self.assertEqual(historical_report([row()],[e])['coverage']['missing_spreads'],1)
        e=event()
        e['closing'][0]['closing_last_seen_at']='2026-12-17T02:00:01Z'
        self.assertEqual(historical_report([row()],[e])['coverage']['missing_spreads'],1)
        e=event()
        e['closing'][0]['closing_last_seen_at']=None
        self.assertEqual(len(historical_report([row()],[e])['groups']),3)
        e['closing'][0]['closing_at']='2026-12-17T01:40:00Z'
        self.assertEqual(historical_report([row()],[e])['coverage']['missing_spreads'],1)
        self.assertFalse(historical_report([row()],[event(),event(provider_event_id='two')])['groups'])

    def test_provider_kickoff_before_frozen_capture_is_rejected(self):
        r=row(captured_at="2026-12-17T01:50:00Z")
        e=event(commence_time="2026-12-17T01:45:00Z")
        report=historical_report([r],[e])
        self.assertEqual(report['coverage']['invalid_fixture_timing'],1)
        self.assertEqual(report['groups'],[])

    def test_dedupe_without_pooling_cohorts(self):
        rows=[row(),row(game_id='different',model_version='v2'),row(cohort='scheduled_primary')]
        groups,coverage=samples(rows,[event()])
        self.assertEqual(coverage['duplicate_fixture'],1)
        self.assertEqual(len(groups),6)

    def fixture(self, day, actual=5, late=False):
        date=dt.datetime(2026,1,1,tzinfo=dt.timezone.utc)+dt.timedelta(days=day)
        return {'day':date.date().isoformat(),'cutoff':date,
                'graded': date+dt.timedelta(days=100 if late else 0,hours=5),
                'actual':actual,'line':0,'book_p':.5,'values':[10,7.5,5,0]}

    @patch('scripts.propline_historical_learning.MIN_DAYS',2)
    @patch('scripts.propline_historical_learning.MIN_TRAIN',2)
    @patch('scripts.propline_historical_learning.MIN_TEST',2)
    def test_strict_prior_grade_and_fixed_choice(self):
        r=[self.fixture(i) for i in range(5)]
        result=walk_forward(r,'spreads')
        self.assertEqual(result['walk_forward_games'],3)
        self.assertEqual(result['candidate_weights'],{'0.5':3})
        self.assertEqual(result['errors']['candidate'],0)
        self.assertEqual(result['decided_games'],3)
        late=[self.fixture(0,late=True),self.fixture(1,late=True),self.fixture(2)]
        self.assertEqual(walk_forward(late,'spreads')['walk_forward_games'],0)

    @patch('scripts.propline_historical_learning.MIN_DAYS',2)
    @patch('scripts.propline_historical_learning.MIN_TRAIN',4)
    @patch('scripts.propline_historical_learning.MIN_TEST',4)
    def test_readiness_requires_both_baselines_and_calibration(self):
        # Equal outcomes per day give a deterministic day-block advantage
        # when both baselines are biased in opposite directions.
        rows=[{**self.fixture(day,actual=outcome),
               'line':.9,'book_p':.9,'values':[.1,.3,.5,.9]}
              for day in range(6) for outcome in (0,1)]
        passed=walk_forward(rows,'h2h')
        self.assertEqual(passed['status'],'HISTORICAL_CANDIDATE_FOR_PROSPECTIVE_REVIEW')
        self.assertEqual(passed['conditional_brier'],{'independent':.41,'candidate':.25,'market':.41})
        self.assertAlmostEqual(passed['conditional_log_loss']['candidate'],.69315,places=5)
        self.assertEqual(sum(b['games'] for b in passed['calibration']['candidate']),8)
        self.assertTrue(all(v>0 for v in passed['paired_lower_bound'].values()))
        for winner in (0,1):
            loss=walk_forward([{**r,'actual':winner} for r in rows],'h2h')
            self.assertEqual(loss['status'],'HISTORICAL_GATE_FAILED')
            baseline='market' if winner else 'independent'
            self.assertLess(loss['errors'][baseline],loss['errors']['candidate'])

    @patch('scripts.propline_historical_learning.MIN_DAYS',2)
    @patch('scripts.propline_historical_learning.MIN_TRAIN',2)
    @patch('scripts.propline_historical_learning.MIN_TEST',2)
    def test_point_improvement_without_brier_improvement_fails(self):
        result=walk_forward([self.fixture(i) for i in range(6)],'spreads')
        self.assertEqual(result['errors']['candidate'],0)
        self.assertEqual(result['conditional_brier']['candidate'],result['conditional_brier']['independent'])
        self.assertEqual(result['status'],'HISTORICAL_GATE_FAILED')

    @patch('scripts.propline_historical_learning.MIN_DAYS',1)
    @patch('scripts.propline_historical_learning.MIN_TRAIN',1)
    def test_no_same_day_training_pushes_not_decided(self):
        r=[self.fixture(0),self.fixture(0),self.fixture(1,actual=0)]
        result=walk_forward(r,'totals')
        self.assertEqual(result['walk_forward_games'],1)
        self.assertEqual(result['pushes'],1)
        self.assertEqual(result['decided_games'],0)

if __name__=='__main__':unittest.main()
