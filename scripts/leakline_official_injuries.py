"""Read the latest published NBA PDF; never infer availability from omitted players."""
import datetime as dt
import html
import io
import json
import pathlib
import re
import urllib.request
from zoneinfo import ZoneInfo
import pdfplumber

ET = ZoneInfo("America/New_York")
PAGE = "https://www.nba.com/players/injury-report"
URL = re.compile(r'https://(?:ak-static\.cms\.nba\.com|official\.nba\.com)/referee/injury/Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2})_(\d{2})(AM|PM)\.pdf')
STATUSES = {"Out","Doubtful","Questionable","Probable","Available"}
OUT = pathlib.Path("leakline-ingest/official-injury-current.json")

def fetch(url, max_bytes=8_000_000):
    req = urllib.request.Request(url, headers={"User-Agent":"Mozilla/5.0","Accept":"*/*"})
    with urllib.request.urlopen(req, timeout=20) as response:
        if response.status != 200:
            raise ValueError(f"HTTP {response.status}: {url}")
        data = response.read(max_bytes+1)
    if len(data)>max_bytes:
        raise ValueError("Response exceeds size limit")
    return data

def discover(page, now):
    links = {}
    for m in URL.finditer(html.unescape(page).replace(r"\/", "/")):
        stamp = dt.datetime.strptime(" ".join(m.groups()), "%Y-%m-%d %I %M %p").replace(tzinfo=ET)
        if stamp <= now and now-stamp <= dt.timedelta(hours=3):
            links[stamp] = m.group(0)
    if not links:
        raise ValueError("No official report within past three hours")
    stamp = max(links)
    return stamp, links[stamp]

def parse_rows(lines, stamp, source):
    date = matchup = team = None
    rows, pending, issues, seen = [], [], [], set()
    for date_cell, time_cell, matchup_cell, team_cell, player, status, reason in lines:
        if re.fullmatch(r"\d{2}/\d{2}/\d{4}", date_cell):
            date = dt.datetime.strptime(date_cell,"%m/%d/%Y").date().isoformat()
        if re.fullmatch(r"[A-Z]{2,3}@[A-Z]{2,3}", matchup_cell):
            matchup, team = matchup_cell, None
        if team_cell:
            team = team_cell
        if "NOT YET SUBMITTED" in " ".join((player,status,reason)):
            if date and matchup and team:
                pending.append({"gameDate":date,"matchup":matchup,"team":team})
            else:
                issues.append("Unattributed submission marker")
            continue
        if status not in STATUSES:
            if status and player and "," in player:
                issues.append("Unrecognized status: "+status)
            continue
        if not date or not matchup or not team or "," not in player:
            issues.append("Unattributed player status: "+player)
            continue
        key = (date,matchup,team,player)
        if key in seen:
            issues.append("Duplicate player: "+player)
            continue
        seen.add(key)
        rows.append({"gameDate":date,"matchup":matchup,"team":team,"name":player,"status":status.upper(),"reportAt":stamp.isoformat(),"source":source,"official":True,"confirmedLineup":False})
    if not rows and not pending:
        raise ValueError("No recognized official report rows")
    return {"reportAt":stamp.isoformat(),"source":source,"rows":rows,"notSubmitted":pending,"issues":issues,"completeAvailability":False}

def extract(raw, stamp, source):
    if not raw.startswith(b"%PDF"):
        raise ValueError("Expected PDF")
    lines=[]
    with pdfplumber.open(io.BytesIO(raw)) as pdf:
        if not pdf.pages or len(pdf.pages)>30:
            raise ValueError("Unexpected report page count")
        header=pdf.pages[0].extract_text() or ""
        expected=stamp.strftime("%m/%d/%y %I:%M %p")
        if "Injury Report: "+expected not in header:
            raise ValueError("PDF header timestamp mismatch")
        for page in pdf.pages:
            words=page.extract_words()
            grouped=[]
            for w in sorted(words,key=lambda x:(x["top"],x["x0"])):
                y=w["top"]
                if y<page.height*.16 or y>page.height*.90:
                    continue
                if not grouped or abs(grouped[-1][0]-y)>2.5:
                    grouped.append((y,[]))
                grouped[-1][1].append(w)
            for _, row in grouped:
                cells=[[] for _ in range(7)]
                for w in sorted(row,key=lambda x:x["x0"]):
                    x=w["x0"]/page.width
                    col=sum(x>=b for b in (.137,.232,.307,.500,.690,.785))
                    cells[col].append(w["text"])
                vals=[" ".join(c) for c in cells]
                if vals[0]=="Game Date" or vals[4]=="Player Name":
                    continue
                lines.append(vals)
    return parse_rows(lines,stamp,source)

def main():
    now=dt.datetime.now(dt.timezone.utc)
    stamp,source=discover(fetch(PAGE).decode("utf-8"),now)
    report=extract(fetch(source),stamp,source)
    report["retrievedAt"]=now.isoformat()
    OUT.parent.mkdir(parents=True,exist_ok=True)
    OUT.write_text(json.dumps(report,indent=2))
    print("Official report:",stamp.isoformat(),"rows:",len(report["rows"]),"unsubmitted:",len(report["notSubmitted"]),"parse issues:",len(report["issues"]))
    if report["issues"]:
        raise SystemExit("Official injury report contains unresolved rows; do not treat as complete")

if __name__=="__main__":
    main()
