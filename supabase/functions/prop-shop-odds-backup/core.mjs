// Private backup scheduler: exact Hard Rock normalization, no model changes.
export const MARKETS = {
  basketball_nba: {player_points:"points",player_rebounds:"rebounds",player_assists:"assists",player_points_rebounds_assists:"pra",player_points_rebounds:"pr",player_points_assists:"pa",player_rebounds_assists:"ra",player_threes:"threes",player_steals:"steals",player_blocks:"blocks",player_blocks_steals:"stocks"},
  football_nfl: {player_pass_yds:"pass_yds",player_pass_tds:"pass_tds",player_rush_yds:"rush_yds",player_reception_yds:"rec_yds",player_receptions:"receptions",player_anytime_td:"anytime_td",player_1st_td:"first_td"}
};
export const GAME = ["h2h","spreads","totals"];
const milestone = /^(\d+)\+\s*(?:points|rebounds|assists|threes|steals|blocks|receptions|receiving yards|rushing yards|passing yards|passing touchdowns)$/i;
const list = x => Array.isArray(x) ? x : [];
const obj = x => x && typeof x === "object" && !Array.isArray(x);
const num = x => typeof x === "number" && Number.isFinite(x);
const str = x => typeof x === "string";
export const stamp = x => str(x) && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(x) && Number.isFinite(Date.parse(x)) ? Date.parse(x) : null;
export const iso = x => new Date(x).toISOString();
export function normalize(sport, data, now) {
  if (!Object.hasOwn(MARKETS,sport) || !Array.isArray(data)) throw Error("invalid_board");
  const rows = new Map(), ambiguous = new Set();
  for (const e of data) {
    if (!obj(e) || e.sport_key !== sport) continue;
    const start = stamp(e.commence_time), id = String(e.id || ""), home=e.home_team, away=e.away_team;
    if (start===null || start<=now || start>now+7*86400000 || !id || !str(home) || !str(away) || !home || home===away) continue;
    for (const b of list(e.bookmakers)) {
      if (!obj(b) || b.key!=="hardrock") continue;
      for (const m of list(b.markets)) {
        if (!obj(m) || m.suspended_at || m.period || m.team) continue;
        const code=m.key, game=GAME.includes(code);
        if (!game && !Object.hasOwn(MARKETS[sport],code)) continue;
        const seen=stamp(m.last_update || b.last_update);
        if (seen===null || seen>now || now-seen>900000) continue;
        for (const o of list(m.outcomes)) {
          if (!obj(o) || o.suspended_at || !Number.isInteger(o.price) || Math.abs(o.price)<100 || Math.abs(o.price)>100000) continue;
          const type=o.line_type || m.line_type;
          if (!["main","alternate","milestone"].includes(type) || !str(o.name)) continue;
          let side=o.name, player=o.description, line=o.point ?? null, subject=null, threshold=null;
          if (game) {
            if (type==="milestone") continue;
            if (["h2h","spreads"].includes(code) && ![home,away].includes(side)) continue;
            if (code==="totals" && !["Over","Under"].includes(side)) continue;
            if (code==="h2h") line=null; else if (!num(line)) continue;
          } else if (["player_anytime_td","player_1st_td"].includes(code)) {
            if (["No","Under","Over"].includes(side)) continue;
            subject=str(player)&&player.trim()?player:side;
            if (!subject.trim() || ["yes","no","none","no touchdown","no scorer"].includes(subject.toLowerCase())) continue;
            if (side!=="Yes" && player && (!str(player)||side.toLowerCase()!==player.toLowerCase())) continue;
            side="Yes"; line=null;
          } else {
            if (!str(player) || !player.trim()) continue;
            subject=player.trim();
            if (type==="milestone") {
              const match=milestone.exec(side.trim());
              if (!match || !Number.isSafeInteger(Number(match[1]))) continue;
              threshold=Number(match[1]); line=null;
            } else if (!["Over","Under"].includes(side) || !num(line) || line<0) continue;
          }
          const k=JSON.stringify([id,code,subject,side,line,threshold,type]);
          if (ambiguous.has(k)) continue;
          const row={provider_event_id:id,home,away,commence_time:iso(start),market:MARKETS[sport][code]||code,provider_market:code,player_name:subject,side,line,threshold,line_type:type,american_odds:o.price,observed_at:iso(seen)};
          const prev=rows.get(k);
          if (!prev || row.observed_at>prev.observed_at) rows.set(k,row);
          else if (row.observed_at===prev.observed_at && row.american_odds!==prev.american_odds) {rows.delete(k);ambiguous.add(k);}
        }
      }
    }
  }
  return [...rows.values()];
}
export function reserve(q,now) {
  const {limit,remaining,reset}=q||{};
  return [limit,remaining,reset].every(Number.isInteger)&&limit>0&&reset>now/1000&&remaining<=Math.ceil(limit*.2);
}
export function backupDue(board,state,now) {
  if (state && state.status!=="ok" && (stamp(state.next_due_at)??0)>now) return false;
  const fetched=stamp(board?.fetched_at);
  return fetched===null || now-fetched >= (list(board.event_starts).some(x=>(stamp(x)??0)>now)?420000:3600000);
}
const bytes = x => new TextEncoder().encode(JSON.stringify(x)).length;
export function chunks(sport,fetched,rows,max=300000) {
  const byEvent=new Map(), out=[];
  for (const row of rows) {
    if (!byEvent.has(row.provider_event_id)) byEvent.set(row.provider_event_id,[]);
    byEvent.get(row.provider_event_id).push(row);
  }
  for (const [event,group] of byEvent) {
    let part=[],size=0,index=0;
    const emit=()=>out.push({sport,fetched_at:fetched,provider_event_id:event,chunk_index:index++,quote_count:part.length,markets:part});
    for (const row of group) {
      const n=bytes(row)+1;
      if (n>=max) throw Error("oversize_quote");
      if (part.length&&size+n>max) {emit();part=[];size=0;}
      part.push(row);size+=n;
    }
    if (part.length) emit();
  }
  return out;
}
export function* groups(chunks,max=900000) {
  let group=[],size=2;
  for (const chunk of chunks) {
    const n=bytes(chunk)+1;
    if (n>=max) throw Error("oversize_chunk");
    if (group.length&&size+n>max) {yield group;group=[];size=2;}
    group.push(chunk);size+=n;
  }
  if (group.length) yield group;
}

// Parse a top-level event array incrementally, retaining at most one raw event.
// The previous full-response parse exceeded the edge memory budget on NFL.
export async function streamEvents(response,visit) {
  const reader=response.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
  let total=0, phase="start", depth=0, quoted=false, escape=false, parts=[], eventSize=0;
  function consume(piece) {
    let begin=phase==="object"?0:-1;
    for(let i=0;i<piece.length;i++){
      const c=piece[i];
      if(phase==="object"){
        if(quoted){if(escape)escape=false;else if(c==="\\")escape=true;else if(c==='"')quoted=false;}
        else if(c==='"')quoted=true;
        else if(c==="{"||c==="[")depth++;
        else if(c==="}"||c==="]"){
          if(--depth===0){
            parts.push(piece.slice(begin,i+1));eventSize+=i+1-begin;
            if(eventSize>8000000)throw Error("oversize_event");
            visit(JSON.parse(parts.join("")));
            parts=[];eventSize=0;begin=-1;phase="comma";
          }
        }
      }else if(/\s/.test(c))continue;
      else if(phase==="start"&&c==="[")phase="first";
      else if((phase==="first"||phase==="item")&&c==="{"){phase="object";depth=1;quoted=false;escape=false;begin=i;}
      else if((phase==="first"||phase==="comma")&&c==="]")phase="done";
      else if(phase==="comma"&&c===",")phase="item";
      else throw Error("invalid_board");
    }
    if(phase==="object"){parts.push(piece.slice(begin));eventSize+=piece.length-begin;if(eventSize>8000000)throw Error("oversize_event");}
  }
  try {
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      total+=value.length;
      if(total>35000000)throw Error("oversize_board");
      consume(decoder.decode(value,{stream:true}));
    }
    consume(decoder.decode());
    if(phase!=="done")throw Error("invalid_board");
  } finally {await reader.cancel().catch(()=>{});}
}
