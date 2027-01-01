"""Disposable PG17 workflow only; never run against a connected database."""
import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parent))
from test_v2_nba_binding_persistence import RECEIPT, ENTRY, NOW
from scripts.v2_nba_binding_persistence import prepare,verify_stored,TABLE
assert os.environ.get("PGHOST")=="localhost" and os.environ.get("PGDATABASE")=="binding_test"
row=prepare(RECEIPT,[{**ENTRY,"model_value":3.0}],NOW)[0]
# Use UTC Z on the wire; the actual PostgreSQL JSON representation differs.
for k in ("forecast_at","forecast_start","tipoff","board_fetched_at","observed_at","last_observed_at","recorded_at"):
    row[k]=row[k].replace("+00:00","Z")
fields=",".join(row)
payload=json.dumps(row,separators=(",",":"))
sql=f"""set role service_role;
insert into public.{TABLE} ({fields})
select {fields} from json_populate_record(null::public.{TABLE},$evidence${payload}$evidence$);
select row_to_json(r) from public.{TABLE} r where forecast_id='{row["forecast_id"]}';
"""
result=subprocess.run(["psql","-X","-qAt","-v","ON_ERROR_STOP=1"],input=sql,text=True,capture_output=True,check=True)
stored=json.loads(result.stdout)
assert stored["forecast_at"]!=row["forecast_at"]
assert verify_stored(RECEIPT,stored,dt.datetime.now(dt.timezone.utc))
print("V2_NBA_PRIVATE_BINDING_REAL_POSTGRES_ROUNDTRIP_PASS")
