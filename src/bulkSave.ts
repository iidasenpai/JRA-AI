// Eligibility only. Scores and snapshots use the same functions as single-race saving.
const raceKey=r=>`${r.raceDate}|${r.track}|${Number(r.raceNumber)}`;
const startIsFuture=(r,now)=>{
  const start=Date.parse(r.scheduledStart);
  return Number.isFinite(start)&&start>now&&new Date(start+9*3600000).toISOString().slice(0,10)===r.raceDate;
};
export function planBulkSave(bundles, savedRaces, now=Date.now()) {
  const seen=new Set(savedRaces.map(raceKey));
  const pending=[];
  let existing=0, unavailable=0;
  for(const bundle of bundles){
    const r=bundle.race;
    if(seen.has(raceKey(r))){existing++;continue;}
    if(!startIsFuture(r,now)){unavailable++;continue;}
    seen.add(raceKey(r));pending.push(bundle);
  }
  return {pending,existing,unavailable};
}
// 保存済み予想の一括更新（2026-12-12追加）。対象は、読み込み済み取得データと
// 同一レースの保存済みがあり、結果未入力（pending）で発走前のものだけ。
// 発走済み・結果入力済み（completed）は絶対に更新しない。
export function planBulkUpdate(bundles, savedRaces, now=Date.now()) {
  const savedByKey=new Map();
  for(const race of savedRaces){
    const k=raceKey(race);
    if(!savedByKey.has(k))savedByKey.set(k,race);
  }
  const targets=[];
  let noSaved=0, completed=0, unavailable=0;
  const seen=new Set();
  for(const bundle of bundles){
    const r=bundle.race;
    const k=raceKey(r);
    if(seen.has(k))continue;
    seen.add(k);
    const saved=savedByKey.get(k);
    if(!saved){noSaved++;continue;}
    if(saved.status==='completed'){completed++;continue;}
    if(saved.status!=='pending'||!startIsFuture(r,now)||!startIsFuture(saved,now)){unavailable++;continue;}
    targets.push({bundle,saved});
  }
  return {targets,noSaved,completed,unavailable};
}
