import datetime,json,pathlib,tempfile
from scripts.refresh_recommendation_nfl_results import due_nfl_targets
now=datetime.datetime.fromisoformat('2026-12-08T04:00:00+00:00')
with tempfile.TemporaryDirectory() as d:
    root=pathlib.Path(d)
    leg=lambda game,start='2026-12-07T20:00:00Z':{'gameId':game,'startsAt':start}
    (root/'ledger.json').write_text(json.dumps({'picks':[{'sport':'NFL',**leg('2026_14_A_B')},{'sport':'NBA',**leg('2026_14_BAD')}] }))
    (root/'parlay_ticket_learning.json').write_text(json.dumps({'tickets':[{'sport':'NFL','legs':[leg('2026_14_C_D'),leg('2026_14_FUTURE','2026-12-08T03:00:00Z')]}]}))
    (root/'full_scale_ticket_learning.json').write_text(json.dumps({'tickets':[{'sport':'NFL','legs':[leg('2026_14_E_F'),leg('2026_14_A_B'),leg('bad'),leg('2026_14_BADTIME','invalid')]}]}))
    assert due_nfl_targets(root,now)=={'2026_14_A_B','2026_14_C_D','2026_14_E_F'}
print('NFL research fixture coverage passed')
