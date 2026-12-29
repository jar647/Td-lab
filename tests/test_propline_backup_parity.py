"""Cross-check the backup worker's normalization against the Python primary."""
import copy, datetime as dt, json, subprocess, unittest
from tests.test_propline_provider import board, NOW, SPORT
from scripts.propline_provider import normalize

CORE="./supabase/functions/prop-shop-odds-backup/core.mjs"
NODE=r"""
import {normalize,backupDue,reserve,chunks,groups} from './supabase/functions/prop-shop-odds-backup/core.mjs';
import fs from 'node:fs';
const cases=JSON.parse(fs.readFileSync(0,'utf8'));
const out=cases.map(c=>normalize(c.sport,c.data,c.now));
for(const rows of out) {
  const staged=chunks('basketball_nba',new Date(cases[0].now).toISOString(),rows,1200);
  if(staged.reduce((n,x)=>n+x.quote_count,0)!==rows.length)throw Error('chunk loss');
  if([...groups(staged,3000)].flat().length!==staged.length)throw Error('group loss');
}
const now=cases[0].now, old={fetched_at:new Date(now-8*60000).toISOString(),event_starts:[new Date(now+3600000).toISOString()]};
if(!backupDue(old,null,now)||backupDue({...old,fetched_at:new Date(now-6*60000).toISOString()},null,now))throw Error('backup cadence');
if(backupDue(old,{status:'rate_limited',next_due_at:new Date(now+1000).toISOString()},now))throw Error('cooldown');
if(!reserve({limit:5000,remaining:1000,reset:now/1000+3600},now))throw Error('reserve');
console.log(JSON.stringify(out));
"""
class BackupParity(unittest.TestCase):
    def test_parity(self):
        cases=[]
        def add(data,sport=SPORT):cases.append(dict(data=data,sport=sport,now=int(NOW.timestamp()*1000)))
        add(board())
        data=board();base=data[0]["bookmakers"][0]["markets"][0]
        data[0]["bookmakers"][0]["markets"]=[{**base,"key":key} for key in ("player_points_rebounds","player_points_assists","player_rebounds_assists")]
        self.assertEqual({r['market'] for r in normalize(SPORT,data,NOW)},{'pr','pa','ra'})
        add(data)
        for change in ({"last_update":(NOW-dt.timedelta(minutes=16)).isoformat()},
                       {"last_update":(NOW+dt.timedelta(seconds=1)).isoformat()},
                       {"last_update":None},{"period":"1st_half"},{"suspended_at":NOW.isoformat()}):
            data=board();data[0]["bookmakers"][0]["markets"][0].update(change);add(data)
        data=board();m=data[0]["bookmakers"][0]["markets"][0];o=copy.deepcopy(m["outcomes"][0]);o["price"]=120;m["outcomes"].append(o);add(data)
        data=board();data[0]["sport_key"]="football_nfl"
        data[0]["bookmakers"][0]["markets"]=[
            {"key":"player_reception_yds","last_update":NOW.isoformat(),"line_type":"alternate","outcomes":[{"name":"Under","description":"Receiver","point":65.5,"price":-115}]},
            {"key":"player_anytime_td","last_update":NOW.isoformat(),"line_type":"main","outcomes":[{"name":"Receiver","price":120},{"name":"No","description":"Receiver","price":-150}]},
            {"key":"spreads","last_update":NOW.isoformat(),"line_type":"main","outcomes":[{"name":"Home","point":-3.5,"price":-110}]},
            {"key":"h2h","last_update":NOW.isoformat(),"line_type":"main","outcomes":[{"name":"Away","price":140}]}]
        add(data,"football_nfl")
        expected=[]
        for case in cases:
            rows=normalize(case["sport"],case["data"],NOW)
            for row in rows:
                for key in ("sport","provider","bookmaker"):row.pop(key)
                for key in ("commence_time","observed_at"):
                    row[key]=dt.datetime.fromisoformat(row[key]).isoformat(timespec="milliseconds").replace("+00:00","Z")
            expected.append(rows)
        result=subprocess.run(["node","--input-type=module","-e",NODE],input=json.dumps(cases),text=True,capture_output=True,check=True)
        self.assertEqual(json.loads(result.stdout),expected)
if __name__=="__main__":unittest.main()
