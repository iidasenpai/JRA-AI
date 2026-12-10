import {buildMarketSnapshot,isoOrNull,marketSourceEntry,validGomaProb,validPopularity} from './marketSnapshot';
import type {MarketSnapshot} from './marketSnapshot';
const key=(r:any)=>`${r.raceDate}|${r.track}|${Number(r.raceNumber)}`;
const roster=(rows:any[])=>JSON.stringify(rows.map(h=>[String(h.umaban),String(h.name).normalize('NFKC').replace(/[\s・･]/g,'')]).sort((a,b)=>Number(a[0])-Number(b[0])));
const tracks=['札幌','函館','福島','新潟','東京','中山','中京','京都','阪神','小倉'];
export type MarketEntry={raceDate:string;track:string;raceNumber:string;scheduledStart:string;receivedAt:string;snapshot:MarketSnapshot};
export function marketReadiness(e:MarketEntry){
 const t=Date.parse(e.snapshot.capturedAt||''),start=Date.parse(e.scheduledStart),received=Date.parse(e.receivedAt);
 if(!Number.isFinite(t))return '取得時刻不明';
 if(t>=start)return '発走後取得';
 if(received>=start)return '発走後取り込み（事前受領未確認）';
 if(e.snapshot.dummyOdds?.isDummyRace)return 'ダミーオッズ（人気のみ使用）';
 if(e.snapshot.status!=='complete')return '全頭未取得';
 if(e.snapshot.issues.some(x=>x.startsWith('人気とオッズ')))return '人気とオッズの整合性を要確認';
 if(start-t>30*60000)return '30分前より古い';
 return '発走30分前以内・全頭取得';
}
function entry(r:any,receivedAt:string,now:number):MarketEntry{
 if(!r||!/^\d{4}-\d{2}-\d{2}$/.test(r.raceDate)||!tracks.includes(r.track)||!/^([1-9]|1[0-2])$/.test(String(r.raceNumber)))throw Error('市場データの開催情報が不正です');
 const start=isoOrNull(r.scheduledStart);if(!start||new Date(Date.parse(start)+9*3600000).toISOString().slice(0,10)!==r.raceDate)throw Error('開催日と発走日時が一致しません');
 if(!Array.isArray(r.rows)||r.rows.length<2||r.rows.length>18)throw Error('市場データは出走馬全頭を指定してください');
 const seen=new Set(),names=new Set();for(const h of r.rows){if(!/^(?:[1-9]|1[0-8])$/.test(String(h.umaban))||typeof h.name!=='string'||!h.name.trim()||seen.has(String(h.umaban))||names.has(String(h.name).normalize('NFKC').replace(/[\s・･]/g,'')))throw Error('市場データの馬番・馬名が不足または重複しています');seen.add(String(h.umaban));names.add(String(h.name).normalize('NFKC').replace(/[\s・･]/g,''));}
 for(const v of [r.capturedAt,r.siteUpdatedAt])if(v!=null&&(!isoOrNull(v)||Date.parse(v)>now))throw Error('市場の取得・更新日時が不正または未来です');
 if(r.capturedAt&&Date.parse(r.capturedAt)>Date.parse(receivedAt))throw Error('取得日時がアプリ受領日時より未来です');
 if(r.siteUpdatedAt&&r.capturedAt&&Date.parse(r.siteUpdatedAt)>Date.parse(r.capturedAt))throw Error('サイト更新日時が取得日時より未来です');
 if(r.sourceUrl){const u=new URL(r.sourceUrl);if(u.protocol!=='https:'||u.username||u.password)throw Error('市場取得元はHTTPSで指定してください');}
 const gomaRows=r.rows.filter((h:any)=>h.gomaProb!==undefined&&h.gomaProb!==null&&h.gomaProb!=='');
 if(gomaRows.length){
  if(gomaRows.length!==r.rows.length)throw Error('ごま推定勝率は全頭分を指定してください');
  const probs=r.rows.map((h:any)=>validGomaProb(h.gomaProb));
  if(probs.some((v:any)=>v===null))throw Error('ごま推定勝率は0より大きく1以下で指定してください');
  const sum=probs.reduce((a:number,b:number)=>a+b,0);
  if(Math.abs(sum-1)>0.02)throw Error(`ごま推定勝率の合計が1.0前後ではありません（${sum.toFixed(3)}）`);
  if(!isoOrNull(r.gomaGeneratedAt))throw Error('ごま推定勝率には生成時刻（gomaGeneratedAt）が必要です');
  if(Date.parse(r.gomaGeneratedAt)>now||Date.parse(r.gomaGeneratedAt)>Date.parse(receivedAt))throw Error('ごま推定勝率の生成時刻が未来です');
  if(Date.parse(r.gomaGeneratedAt)>=Date.parse(start))throw Error('ごま推定勝率の生成時刻が発走後です');
  if(r.gomaVersion!==undefined&&(typeof r.gomaVersion!=='string'||r.gomaVersion.length>100))throw Error('ごま推定勝率の版数が不正です');
 }
 return {raceDate:r.raceDate,track:r.track,raceNumber:String(r.raceNumber),scheduledStart:start,receivedAt,snapshot:buildMarketSnapshot({rows:r.rows,capturedAt:r.capturedAt??null,siteUpdatedAt:r.siteUpdatedAt,sourceName:r.sourceName,sourceUrl:r.sourceUrl,missingReason:r.missingReason,gomaGeneratedAt:r.gomaGeneratedAt,gomaVersion:r.gomaVersion})};
}
// 独立した追記履歴。保存済み予想・lock自体は書き換えない。
// 照合先は保存済みレースに加え、読み込み済みの取得データ（未保存）も許可する。
// これにより「予想ファイル→オッズだけファイル→一括保存」の順で、保存前の
// 予想計算にも朝オッズを反映できる。同一レースが両方にある場合は、
// 発走日時と馬番・馬名が一致するもの同士だけを同一レースとして扱う。
export function appendMarketCollection(history:MarketEntry[],data:any,savedRaces:any[],now=Date.now(),referenceRaces:any[]=[]):MarketEntry[]{
 if(data?.type!=='jra-ai-market-collection'||data.version!==1||!Array.isArray(data.races)||!data.races.length||data.races.length>72)throw Error('中央版の市場データJSONを指定してください');
 const at=new Date(now).toISOString(),additions:MarketEntry[]=[];
 const references=[...(savedRaces||[]),...(referenceRaces||[])];
 for(const r of data.races){const e=entry(r,at,now);const matches=references.filter(s=>key(s)===key(e));
  if(!matches.length)throw Error(`${e.track}${e.raceNumber}R：先に予想ファイルを読み込むか、保存済み予想を用意してください`);
  const valid=matches.filter(m=>isoOrNull(m.scheduledStart)===e.scheduledStart&&Array.isArray(m.horses)&&roster(m.horses)===roster(r.rows));
  if(!valid.length)throw Error(`${e.track}${e.raceNumber}R：予想データと発走日時・馬番・馬名が一致しません`);
  if(valid.length!==matches.length&&new Set(matches.map(m=>`${isoOrNull(m.scheduledStart)}|${Array.isArray(m.horses)?roster(m.horses):''}`)).size>1)throw Error(`${e.track}${e.raceNumber}R：照合先の予想データ同士が一致しません`);
  if(![...history,...additions].some(old=>key(old)===key(e)&&JSON.stringify(old.snapshot)===JSON.stringify(e.snapshot)))additions.push(e);
 }
 return [...history,...additions];
}
// 対象レースに使える最新のオッズ取得。発走後の取得は予想計算へ反映しない。
export function latestMarketEntry(history:MarketEntry[],race:any):MarketEntry|null{
 if(!race?.raceDate||!race?.track||!race?.raceNumber)return null;
 const start=Date.parse(race.scheduledStart||'');
 const rows=(history||[]).filter(e=>key(e)===key(race)).filter(e=>{
   const captured=Date.parse(e.snapshot.capturedAt||''),received=Date.parse(e.receivedAt||'');
   if(Number.isFinite(start)&&Number.isFinite(captured)&&captured>=start)return false;
   if(Number.isFinite(start)&&!Number.isFinite(captured)&&Number.isFinite(received)&&received>=start)return false;
   return true;
 }).sort((a,b)=>{
   const at=Date.parse(a.snapshot.capturedAt||a.receivedAt||''),bt=Date.parse(b.snapshot.capturedAt||b.receivedAt||'');
   return bt-at||Date.parse(b.receivedAt||'')-Date.parse(a.receivedAt||'');
 });
 return rows[0]||null;
}
// 馬データへオッズ・人気だけを重ねる。馬番・馬名が完全一致する場合のみ。
// 元の馬オブジェクトや保存済み予想は変更しない。
export function applyMarketToHorses(horses:any[],entry:MarketEntry|null):any[]{
 if(!entry||!Array.isArray(horses)||roster(horses)!==roster(entry.snapshot.rows))return horses;
 const byUmaban=new Map(entry.snapshot.rows.map(r=>[String(r.umaban),r]));
 const source=marketSourceEntry(entry.snapshot);
 return horses.map(h=>{const r=byUmaban.get(String(h.umaban));if(!r)return h;
   const inputSources=[...(h.inputSources||[]).filter((x:any)=>x?.kind!=='market'),...(source?[source]:[])];
   const goma=entry.snapshot.goma?.complete?validGomaProb(r.gomaProb):null;
   return {...h,
     odds:r.captureStatus==='ok'?r.odds:'',
     ninki:validPopularity(r.ninki)===null?'':r.ninki,
     gomaProb:goma===null?'':String(goma),
     inputSources,_marketCapturedAt:entry.snapshot.capturedAt,_marketReceivedAt:entry.receivedAt,
     _marketDummyOdds:!!entry.snapshot.dummyOdds?.isDummyRace,
     _gomaGeneratedAt:entry.snapshot.goma?.generatedAt||null,_gomaVersion:entry.snapshot.goma?.version||null};
 });
}
export type MarketImportReport={index:number;label:string;status:'added'|'duplicate'|'rejected';reason:string};
// レース単位の採否。拒否したレースを補完せず、正常なレースだけを追記する。
export function importMarketCollection(history:MarketEntry[],data:any,savedRaces:any[],now=Date.now(),referenceRaces:any[]=[]){
 if(data?.type!=='jra-ai-market-collection'||data.version!==1||!Array.isArray(data.races)||!data.races.length||data.races.length>72)throw Error('中央版の市場データJSONを指定してください');
 let next=[...history];const report:MarketImportReport[]=[];
 for(const [index,r] of data.races.entries()){
  const label=`${typeof r?.raceDate==='string'?r.raceDate:'日付不明'} ${typeof r?.track==='string'?r.track:'会場不明'}${String(r?.raceNumber??'?')}R`;
  try{
   const saved=savedRaces.filter(x=>key(x)===key(r));
   if(saved.length===1&&(!Array.isArray(saved[0].horses)||saved[0].horses.some(h=>!h?.name?.trim())))throw Error('保存側の馬名が不足しています。元資料で保存レースを確認してください');
   const appended=appendMarketCollection(next,{...data,races:[r]},savedRaces,now,referenceRaces);
   const entryForReport=appended[appended.length-1];
   const notes=(entryForReport?.snapshot.issues||[]).filter((x:string)=>x.includes('ダミー')||x.includes('センチネル')||x.includes('ごま推定'));
   report.push({index,label,status:appended.length===next.length?'duplicate':'added',reason:(appended.length===next.length?'同一取得を保存済み':'追記しました')+(notes.length?`（${notes.join('、')}）`:'')});next=appended;
  }catch(e){report.push({index,label,status:'rejected',reason:e instanceof Error?e.message:'レースの形式が不正です'});}
 }
 return {history:next,report};
}
export function restoreMarketHistory(input:any,now=Date.now()):MarketEntry[]{
 if(!Array.isArray(input)||input.length>100000)throw Error('市場履歴が不正です');
 return input.map(e=>{
  const receipt=isoOrNull(e?.receivedAt);if(!receipt||Date.parse(receipt)>now)throw Error('市場履歴の受領日時が不正です');
  const s=e.snapshot;if(!s||!Array.isArray(s.rows))throw Error('市場履歴の内容が不正です');
  return entry({...e,rows:s.rows.map(h=>({...h,oddsMissingReason:h.missingReason})),capturedAt:s.capturedAt,siteUpdatedAt:s.siteUpdatedAt,sourceName:s.source?.name,sourceUrl:s.source?.url,missingReason:s.missingReason,gomaGeneratedAt:s.goma?.generatedAt,gomaVersion:s.goma?.version},receipt,now);
 });
}
// 30分間隔の取得目安。アプリを開いている間の表示用で、自動取得ではない。
export function marketDue(r:any,history:MarketEntry[],now=Date.now()){
 const start=Date.parse(r.scheduledStart);if(!Number.isFinite(start)||now>=start||start-now>90*60000)return false;
 const latest=history.filter(e=>key(e)===key(r)&&e.snapshot.status==='complete'&&e.snapshot.capturedAt&&Date.parse(e.receivedAt)<start&&Date.parse(e.snapshot.capturedAt)<start).sort((a,b)=>Date.parse(b.snapshot.capturedAt!)-Date.parse(a.snapshot.capturedAt!))[0];
 return !latest||now-Date.parse(latest.snapshot.capturedAt!)>=30*60000;
}
