import unittest
from datetime import datetime
import pandas as pd
from build_feed import SEASON, official_pass_attempts, official_rush_attempts, official_stat_plays, upcoming_regular_games, completed_season_matchup_plays

class OfficialAttemptsTests(unittest.TestCase):
    def test_upcoming_slate_uses_kickoff_across_utc_midnight(self):
        games = pd.DataFrame([
            dict(season=SEASON, week=12, game_type='REG', gameday=f'{SEASON}-11-29', gametime='13:00', home_team='NYG'),
            dict(season=SEASON, week=12, game_type='REG', gameday=f'{SEASON}-11-29', gametime='20:20', home_team='CLE'),
            dict(season=SEASON, week=12, game_type='REG', gameday=f'{SEASON}-11-30', gametime='20:15', home_team='TB'),
        ])
        def teams_at(hour):
            return upcoming_regular_games(games, datetime.fromisoformat(f'{SEASON}-11-30T{hour}+00:00')).home_team.tolist()
        self.assertEqual(teams_at('00:38'), ['CLE', 'TB'])
        self.assertEqual(teams_at('01:20'), ['TB'])

    def fixture(self):
        return pd.DataFrame([
            dict(name='completion',pass_attempt=1,qb_spike=0,sack=0,rush_attempt=0,qb_kneel=0,two_point_attempt=0),
            dict(name='incomplete',pass_attempt=1,qb_spike=0,sack=0,rush_attempt=0,qb_kneel=0,two_point_attempt=0),
            dict(name='sack',pass_attempt=1,qb_spike=0,sack=1,rush_attempt=0,qb_kneel=0,two_point_attempt=0),
            dict(name='spike',pass_attempt=0,qb_spike=1,sack=0,rush_attempt=0,qb_kneel=0,two_point_attempt=0),
            dict(name='rush',pass_attempt=0,qb_spike=0,sack=0,rush_attempt=1,qb_kneel=0,two_point_attempt=0),
            dict(name='kneel',pass_attempt=0,qb_spike=0,sack=0,rush_attempt=0,qb_kneel=1,two_point_attempt=0),
            dict(name='two-point-pass',pass_attempt=1,qb_spike=0,sack=0,rush_attempt=0,qb_kneel=0,two_point_attempt=1),
            dict(name='two-point-rush',pass_attempt=0,qb_spike=0,sack=0,rush_attempt=1,qb_kneel=0,two_point_attempt=1),
        ])
    def test_pass_attempts_count_spikes_not_sacks_or_conversions(self):
        self.assertEqual(official_pass_attempts(self.fixture()).name.tolist(),['completion','incomplete','spike'])
    def test_rushing_counts_kneels_not_conversions(self):
        self.assertEqual(official_rush_attempts(self.fixture()).name.tolist(),['rush','kneel'])
    def test_missing_source_flags_cannot_be_assumed_zero(self):
        with self.assertRaises(RuntimeError): official_pass_attempts(self.fixture().drop(columns='sack'))
        with self.assertRaises(RuntimeError): official_rush_attempts(self.fixture().drop(columns='qb_kneel'))

    def test_stat_spikes_and_kneels_survive_general_play_filter(self):
        source=self.fixture()
        source['play']=1
        source.loc[source.name.isin(['spike','kneel']),'play']=0
        source['no_play']=0
        kept=official_stat_plays(source)
        self.assertIn('spike',kept.name.tolist())
        self.assertIn('kneel',kept.name.tolist())
        self.assertNotIn('two-point-pass',kept.name.tolist())
        source.loc[source.name.eq('completion'),'no_play']=1
        self.assertNotIn('completion',official_stat_plays(source).name.tolist())

    def test_season_matchup_baseline_includes_early_games_not_live(self):
        plays=[]
        for week in range(1,10):
            for offense, defense in [('NYG','DET'),('DET','NYG')]:
                plays.append(dict(season=SEASON,season_type='REG',week=week,game_id=f'g{week}',posteam=offense,defteam=defense,qb_spike=0,qb_kneel=0,two_point_attempt=0))
        # Unfinished same-week game and a one-sided prior-week fragment.
        plays.extend([dict(plays[0],week=9,game_id='live'),dict(plays[0],week=2,game_id='fragment')])
        schedules=pd.DataFrame([dict(season=SEASON,week=9,game_type='REG',game_id='g9',home_team='DET',away_team='NYG',home_score=24,away_score=17,gameday=f'{SEASON}-11-01',gametime='13:00'),dict(season=SEASON,week=9,game_type='REG',game_id='live',home_team='DET',away_team='NYG',home_score=None,away_score=None,gameday=f'{SEASON}-11-02',gametime='20:15')])
        prior,baseline=completed_season_matchup_plays(pd.DataFrame(plays),schedules,9,datetime.fromisoformat(f'{SEASON}-11-02T23:00:00+00:00'))
        self.assertEqual(set(baseline.game_id), {f'g{i}' for i in range(1,10)})
        self.assertNotIn('g9',set(prior.game_id))
        self.assertEqual(baseline.groupby('defteam').game_id.nunique().to_dict(),{'DET':9,'NYG':9})
