// シャドー記録（2026-12-11承認）。
// 本番の印は一切変えず、将来の採用判定のために候補だけを保存レースへ
// 紐づけて記録する。200レース程度蓄積してから再判定する前提。
import {eligibleRace,predictionFavorite,predictionHorses,resultNumbers,strictNumber} from "./integrity";
import {validGomaProb,validPopularity} from "./marketSnapshot";

export const SHADOW_VERSION = "shadow-v1";

const roundProb = (v:number) => Number(v.toFixed(6));
const argmaxProb = (rows:any[], probOf:(h:any)=>number|null) => {
  let best:any = null, bestProb = -Infinity;
  for (const h of rows) {
    const p = probOf(h);
    if (p === null || !Number.isFinite(p)) continue;
    if (p > bestProb) { best = h; bestProb = p; }
  }
  return best ? { horse: best, prob: bestProb } : null;
};

// ranked は rankHorses の出力（本番印・_modelProb・_marketProb・
// _blendProb・_supportRescue を含む）。オッズがそろわず市場ブレンドが
// 適用されていないレースでは、市場を使う候補を記録しない。
export function buildShadowRecord(ranked:any[], context:any = {}) {
  const recordedAt = context.recordedAt || new Date().toISOString();
  const scheduledStart = context.scheduledStart || null;
  const start = Date.parse(scheduledStart || "");
  const recorded = Date.parse(recordedAt);
  // 発走前に固定できた記録だけを将来の判定材料にする。
  if (!Number.isFinite(start) || !Number.isFinite(recorded) || recorded >= start) return null;

  const horses = (ranked || []).filter(h => h && h.mark !== "消" && String(h.umaban ?? "") !== "");
  const scored = horses.filter(h => strictNumber(h._finalScore) !== null);
  // 本番ブレンドは半数以上のオッズで適用されるが、シャドー判定材料は
  // 採点対象全頭の実オッズがそろったレースだけに限定する（欠損を0で埋めない）。
  const blendApplied = scored.length >= 2 && scored.every(h => h._blendApplied
    && strictNumber(h._odds) !== null && strictNumber(h._odds)! > 1
    && strictNumber(h._modelProb) !== null && strictNumber(h._marketProb) !== null);
  if (!blendApplied) return null;

  const candidates:any = {};

  // 候補1: 市場比率α=0.7（T=8固定）。モデル勝率0.3＋市場勝率0.7。
  const alpha07 = argmaxProb(scored, h => {
    const model = strictNumber(h._modelProb), market = strictNumber(h._marketProb);
    return model === null || market === null ? null : 0.3 * model + 0.7 * market;
  });
  if (alpha07) candidates.marketAlpha07 = { umaban: String(alpha07.horse.umaban), prob: roundProb(alpha07.prob) };

  // 候補2: ◎○▲は本番固定、残り枠を supportRescue+0.3×ブレンド勝率% で
  // 選び、1〜2人気が印外なら最低rescueの△☆と入れ替える。
  const productionMarks = horses.filter(h => ["◎","○","▲","△","☆"].includes(h._autoMark));
  const fixed = horses.filter(h => ["◎","○","▲"].includes(h._autoMark));
  const popular = [1,2].map(pop => horses.find(h => validPopularity(h.ninki) === pop)).filter(Boolean);
  if (productionMarks.length >= 3 && fixed.length === 3 && popular.length === Math.min(2, horses.length)) {
    const fixedIds = new Set(fixed.map(h => h.id));
    const restCount = Math.max(0, productionMarks.length - 3);
    const rest = horses
      .filter(h => !fixedIds.has(h.id))
      .map(h => ({ h, score: Number(h._supportRescue || 0) + 0.3 * (Number(h._blendProb || 0) * 100) }))
      .sort((a,b) => b.score - a.score)
      .slice(0, restCount)
      .map(x => x.h);
    const marks = [...fixed, ...rest];
    for (const cand of popular) {
      if (marks.some(h => h.id === cand.id)) continue;
      const droppable = marks.filter(h => !["◎","○","▲"].includes(h._autoMark));
      if (!droppable.length) break;
      const drop = droppable.reduce((worst:any,h:any) => Number(h._supportRescue || 0) < Number(worst._supportRescue || 0) ? h : worst, droppable[0]);
      marks.splice(marks.indexOf(drop), 1, cand);
    }
    const honmei = fixed.find(h => h._autoMark === "◎") || fixed[0];
    const labelled = marks.map((h:any, i:number) => ({
      umaban: String(h.umaban),
      mark: i < 3 ? h._autoMark : (i === marks.length - 1 && marks.length > 3 ? "☆" : "△"),
    }));
    const markOrder:any = {"◎":0,"○":1,"▲":2,"△":3,"☆":4};
    labelled.sort((a:any,b:any)=>(markOrder[a.mark]??9)-(markOrder[b.mark]??9));
    candidates.opponentBlendForce = { honmei: String(honmei.umaban), marks: labelled };
  }

  // 候補3: アプリ0.4／市場0.4／ごま0.2の3者ブレンド。
  // ごま推定勝率が全頭分そろい、合計が1.0前後の場合だけ記録する。
  const gomaValues = horses.map(h => validGomaProb(h.gomaProb));
  const gomaSum = gomaValues.reduce((sum:number, v:any) => sum + (v || 0), 0);
  const scoredGomaSum = scored.reduce((sum:number,h:any)=>sum+(validGomaProb(h.gomaProb)||0),0);
  const gomaGeneratedAt = horses.find(h => h._gomaGeneratedAt)?._gomaGeneratedAt || context.gomaGeneratedAt || null;
  const gomaVersion = horses.find(h => h._gomaVersion)?._gomaVersion || context.gomaVersion || null;
  const gomaGenerated = Date.parse(gomaGeneratedAt || "");
  if (horses.length > 0 && gomaValues.every(v => v !== null) && Math.abs(gomaSum - 1) <= 0.02
      && Number.isFinite(gomaGenerated) && gomaGenerated < start && gomaGenerated <= recorded) {
    const gomaBlend = argmaxProb(scored, h => {
      const model = strictNumber(h._modelProb), market = strictNumber(h._marketProb), goma = validGomaProb(h.gomaProb);
      // 採点対象外の馬がいる場合は、モデル・市場勝率と同じ母集団で正規化する。
      return model === null || market === null || goma === null || scoredGomaSum <= 0 ? null : 0.4 * model + 0.4 * market + 0.2 * (goma / scoredGomaSum);
    });
    if (gomaBlend) candidates.gomaBlend = {
      umaban: String(gomaBlend.horse.umaban),
      prob: roundProb(gomaBlend.prob),
      gomaGeneratedAt,
      ...(gomaVersion ? { gomaVersion: String(gomaVersion).slice(0,100) } : {}),
    };
  }

  if (!Object.keys(candidates).length) return null;
  return { version: SHADOW_VERSION, recordedAt, candidates };
}

const shadowOf = (race:any) => race?.shadowRecord || race?.predictionSnapshot?.shadowRecord || null;
const winPayout = (race:any, umaban:string) => {
  const p = (race.resultPayouts || []).find((x:any) => x?.type === "単勝" && String(x.combination?.[0]) === String(umaban));
  return p && Number.isFinite(Number(p.amount)) ? Number(p.amount) : null;
};

function emptyStats() {
  return { recorded:0, completed:0, wins:0, places:0, payoutRaces:0, winReturn:0, captures:0 };
}
function addResult(stats:any, race:any, honmei:string|null, marks:string[]|null) {
  const order = resultNumbers(race);
  if (order.length !== 3 || !honmei) return;
  stats.completed++;
  if (order[0] === String(honmei)) stats.wins++;
  if (order.includes(String(honmei))) stats.places++;
  const payout = winPayout(race, String(honmei));
  if (payout !== null || order[0] !== String(honmei)) {
    // 単勝払戻が未取得でも、外れたレースの回収0は確定している。
    // 勝ったのに払戻が無いレースだけ回収率の分母から外す。
    if (!(order[0] === String(honmei) && payout === null)) {
      stats.payoutRaces++;
      stats.winReturn += payout || 0;
    }
  }
  if (marks && order.every(u => marks.includes(u))) stats.captures++;
}

// 成績画面用の集計。本番◎は各候補が記録されたレース集合に限定して
// 同条件で比較する。結果が確定し、成績集計対象（eligibleRace）の
// レースだけを数える。
export function aggregateShadowStats(savedRaces:any[]) {
  const defs = [
    { key:"marketAlpha07", label:"市場比率α0.7", honmei:(c:any)=>c?.umaban, marks:null },
    { key:"opponentBlendForce", label:"相手選定＋1〜2人気編入", honmei:(c:any)=>c?.honmei, marks:(c:any)=>(c?.marks||[]).map((m:any)=>String(m.umaban)) },
    { key:"gomaBlend", label:"ごま3者ブレンド", honmei:(c:any)=>c?.umaban, marks:null },
  ];
  return defs.map(def => {
    const candidate = emptyStats();
    const production = emptyStats();
    for (const race of savedRaces || []) {
      const cand = shadowOf(race)?.candidates?.[def.key];
      if (!cand) continue;
      candidate.recorded++;
      production.recorded++;
      if (!eligibleRace(race)) continue;
      addResult(candidate, race, def.honmei(cand) ? String(def.honmei(cand)) : null, def.marks ? def.marks(cand) : null);
      const prodHonmei = predictionFavorite(race)?.umaban;
      const prodMarks = predictionHorses(race).filter((h:any)=>["◎","○","▲","△","☆"].includes(h.mark)).map((h:any)=>String(h.umaban));
      addResult(production, race, prodHonmei ? String(prodHonmei) : null, prodMarks);
    }
    return { key:def.key, label:def.label, candidate, production, hasMarks: !!def.marks };
  });
}
