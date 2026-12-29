"""Opponent defense averages and ranks use every completed regular-season game."""
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import pandas as pd

import build_feed


class FullSeasonDefenseTests(unittest.TestCase):
    NOW = datetime(2026, 10, 30, 12, tzinfo=timezone.utc)

    @classmethod
    def setUpClass(cls):
        teams = ['T' + str(i) for i in range(32)]
        rosters = []
        for team in teams:
            for position in ('QB', 'RB', 'WR', 'TE'):
                rosters.append(dict(season=2026, gsis_id=team + '-' + position,
                    position=position, team=team, full_name=team + ' ' + position,
                    status='ACT'))
        cls.rosters = pd.DataFrame(rosters)
        cls.weekly = cls.rosters.assign(week=8)
        plays = []
        schedule = []
        start = datetime(2026, 9, 10)
        for week in range(1, 8):
            day = (start + timedelta(weeks=week - 1)).date().isoformat()
            for index in range(0, 32, 2):
                home, away = teams[index:index + 2]
                game = f'2026_{week:02}_{away}_{home}'
                schedule.append(dict(season=2026, week=week, game_type='REG',
                    home_team=home, away_team=away, gameday=day, game_id=game))
                for team, opponent in ((home, away), (away, home)):
                    for number in range(4):
                        rush = number < 2
                        receiver = team + ('-WR' if number == 2 else '-TE')
                        # T2's TE defense allows 100 yards in weeks 1-2 and 10 in
                        # weeks 3-7: full-season mean 250/7, last-five mean 10.
                        big = number == 3 and opponent == 'T2' and week <= 2
                        yards = 100 if big else (0 if rush else 10)
                        plays.append(dict(season=2026, week=week, game_id=game,
                            posteam=team, defteam=opponent, yardline_100=5,
                            play_type='run' if rush else 'pass', rush_attempt=int(rush),
                            pass_attempt=int(not rush),
                            rusher_player_id=team + '-RB' if rush else None,
                            receiver_player_id=None if rush else receiver,
                            rusher_player_name=team + ' Runner' if rush else None,
                            receiver_player_name=None if rush else receiver,
                            passer_player_id=None if rush else team + '-QB',
                            touchdown=int(number == 0), td_team=team,
                            sack=0, qb_kneel=0, qb_spike=0, two_point_attempt=0,
                            receiving_yards=yards, rushing_yards=6 if rush else 0,
                            passing_yards=0 if rush else yards,
                            complete_pass=int(not rush), pass_touchdown=0,
                            rush_touchdown=int(number == 0)))
        for index in range(0, 32, 2):
            home, away = teams[index:index + 2]
            schedule.append(dict(season=2026, week=8, game_type='REG',
                home_team=home, away_team=away, gameday='2026-11-01',
                gametime='13:00', game_id=f'2026_08_{away}_{home}'))
        cls.pbp = pd.DataFrame(plays)
        cls.schedule = pd.DataFrame(schedule)

    def test_defense_averages_rank_and_audit_use_full_season(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(build_feed, 'OUT', Path(directory)), \
                patch.object(build_feed, 'SEASON', 2026):
            records, meta = build_feed.build(self.pbp, self.schedule,
                self.rosters, now=self.NOW, weekly_rosters=self.weekly)
            audit = json.loads((Path(directory) /
                'defense_stats_audit.json.tmp').read_text())

        self.assertEqual(audit['scope'], 'full_season')
        self.assertEqual(audit['lookback_games'], 7)
        self.assertIn('full regular season', audit['definitions'])
        row = next(r for r in audit['rows']
            if r['defense'] == 'T2' and r['position'] == 'TE')
        self.assertEqual(row['games'], 7)
        self.assertEqual(row['rec_yards_total'], 250)
        self.assertEqual(row['targets_total'], 7)
        self.assertAlmostEqual(row['rec_yards_per_game'], 250 / 7, places=3)

        # T3's TE faced T2. Season averages include weeks 1-2; the last-five
        # chart and diagnostic remain five games and 10 yards per game.
        card = next(r for r in records
            if r['team'] == 'T3' and r['pos'] == 'TE')
        self.assertEqual(card['opp'], 'T2')
        self.assertEqual(card['games'], 7)
        self.assertEqual(card['seasonGamesPlayed'], 7)
        self.assertEqual(card['last5GamesPlayed'], 5)
        self.assertAlmostEqual(card['playerRecYards'], 250 / 7, places=3)
        self.assertAlmostEqual(card['defRecYardsAllowed'], 250 / 7, places=3)
        self.assertAlmostEqual(card['last5Averages']['recYards'], 10.0, places=3)
        self.assertAlmostEqual(card['defenseRecent5']['REC'], 10.0, places=3)
        self.assertEqual(len(card['last5GameStats']), 5)
        self.assertIn('weeks 1-7 for season averages',
            card['notes'])
        self.assertEqual(meta['defense_scope'], 'full_season')

    def test_transferred_player_keeps_verified_earlier_team_games(self):
        pbp=self.pbp.copy()
        early=pbp.week.le(2)
        # Exchange two TE identities in weeks 1–2. T5-TE then has 200
        # receiving yards with T3, 50 with current T5, seven appearances.
        old=early & pbp.receiver_player_id.eq('T3-TE')
        other=early & pbp.receiver_player_id.eq('T5-TE')
        pbp.loc[old,'receiver_player_id']='T5-TE'
        pbp.loc[other,'receiver_player_id']='T3-TE'
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(build_feed, 'OUT', Path(directory)), \
                patch.object(build_feed, 'SEASON', 2026):
            records,_=build_feed.build(pbp,self.schedule,self.rosters,
                now=self.NOW,weekly_rosters=self.weekly)
            audit=json.loads((Path(directory)/'defense_stats_audit.json.tmp').read_text())
        card=next(r for r in records if r['player_id']=='T5-TE')
        self.assertEqual(card['team'],'T5')
        self.assertEqual(card['games'],5) # Legacy role gate is not inflated.
        self.assertEqual(card['currentTeamGamesPlayed'],5)
        self.assertEqual(card['seasonGamesPlayed'],7)
        self.assertAlmostEqual(card['playerRecYards'],250/7,places=3)
        self.assertEqual(card['playerReceptions'],1)
        self.assertEqual([g['team'] for g in card['seasonGameStats']],['T3']*2+['T5']*5)
        self.assertEqual(card['last5GameStats'],card['seasonGameStats'][-5:])
        from scripts.audit_feed_totals import audit as audit_totals
        self.assertEqual(audit_totals(records,audit)['status'],'INTERNAL_TOTALS_RECONCILED')
        # The audit rejects a plausible-looking but team-only season average.
        card['playerRecYards']=card['seasonAverages']['recYards']=10
        with self.assertRaisesRegex(RuntimeError,'season average differs from all-team game totals'):
            audit_totals(records,audit)


    def test_recent_player_average_excludes_unplayed_team_games(self):
        pbp=self.pbp.copy()
        missed=pbp.week.ge(6)&pbp.receiver_player_id.eq('T3-TE')
        pbp.loc[missed,'receiver_player_id']='T3-WR'
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(build_feed, 'OUT', Path(directory)), \
                patch.object(build_feed, 'SEASON', 2026):
            records,_=build_feed.build(pbp,self.schedule,self.rosters,
                now=self.NOW,weekly_rosters=self.weekly)
        card=next(r for r in records if r['player_id']=='T3-TE')
        self.assertEqual(card['seasonGamesPlayed'],5)
        self.assertEqual(card['recent3Games'],3)
        self.assertEqual(card['recent3RecYards'],10)
        self.assertEqual(card['recent3Receptions'],1)

    def test_ambiguous_duplicate_game_is_not_double_counted(self):
        appearances={('A','p'):{1},('B','p'):{1}}
        self.assertIsNone(build_feed.verified_player_season('p',appearances,{}, {('A',1):'same',('B',1):'same'}))


if __name__ == '__main__':
    unittest.main()
