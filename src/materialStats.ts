// @ts-nocheck
// 保存済みレースの結果から集計する「材料」補正。
// 2026-12-10第二弾検証(390レース、前半172Rで探索・後半218Rで確認)で採用:
//   馬の過去3着内率 / 斤量相対 / 会場×馬場×枠の3着内率 / 騎手勝率 を
//   能力点(finalScore)に加点する。なお当初の検証スクリプトには集計値への
//   未来結果の混入(参照共有によるリーク)があり、効果が過大に出ていた。
//   リークなしで再検証した真の効果は、4材料合算を半分の係数で入れた場合に
//   前半スコア132.0→134.9・後半102.7→107.8、全体 ◎1着26.7→28.2%・
//   ◎3着内57.2→59.5%・単勝回収84.6→90.7%(全捕捉は42.3→42.1%と微減)。
//   全係数では前半が伸びず全捕捉も下がるため、半係数を採用する。
// 集計は対象レース日より前の日付の結果のみ(同日除外、リークなし)。
// 率は縮小推定 (実績+k×事前率)/(n+k) で小標本を中立へ寄せるため、
// 材料のない馬(初出走・集計対象外)は補正0の中立になる。
import { strictNumber as num } from "./integrity";

// 馬番と頭数から枠番を決める(JRA標準配分: 余りは外枠から1頭ずつ増える)
export function gateOf(umaban, field) {
  const baseN = Math.floor(field / 8), rem = field % 8;
  let start = 1;
  for (let g = 1; g <= 8; g++) {
    const cnt = baseN + (rem > 0 && g > 8 - rem ? 1 : 0);
    if (umaban < start + cnt) return g;
    start += cnt;
  }
  return 8;
}

const shrunk = (s, kind, k, prior) =>
  s ? ((kind === "win" ? s.win : s.top3) + k * prior) / (s.n + k) : prior;

// 保存済みレースから集計プールを作る。日付あり・着順ありのレースだけが対象で、
// 騎手・馬名は予想スナップショット(なければ保存馬)から馬番で引く。
// 戻り値の statsForDate は日付ごとにキャッシュするので、レンダリング毎の
// 再集計は起きない(呼び出し側でも savedRaces 変更時だけ作り直すこと)。
export function buildMaterialIndex(savedRaces) {
  const pool = [];
  for (const race of Array.isArray(savedRaces) ? savedRaces : []) {
    if (!race?.raceDate) continue;
    const fin = new Map();
    for (const h of race.horses || []) {
      const f = num(h.finish);
      if (f !== null) fin.set(String(h.umaban), Math.trunc(f));
    }
    if (!fin.size) continue;
    const snapH = race.predictionSnapshot?.horses?.length ? race.predictionSnapshot.horses : (race.horses || []);
    const byU = new Map(snapH.map((h) => [String(h.umaban), h]));
    const entries = [];
    for (const [u, f] of fin.entries()) {
      const h = byU.get(u);
      if (!h) continue;
      entries.push({
        jockey: h.jockey || "",
        name: h.name || "",
        gateKey: `${race.track}|${race.surface}|${gateOf(Number(u), snapH.length || fin.size)}`,
        finish: f,
      });
    }
    if (entries.length) pool.push({ date: race.raceDate, entries });
  }
  pool.sort((a, b) => a.date.localeCompare(b.date));

  const cache = new Map();
  const statsForDate = (date) => {
    const target = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? String(date) : "9999-12-31";
    if (cache.has(target)) return cache.get(target);
    const jockey = new Map(), gate = new Map(), horse = new Map();
    const add = (m, k, f) => {
      if (!k) return;
      const s = m.get(k) || { n: 0, win: 0, top3: 0 };
      s.n++; if (f === 1) s.win++; if (f <= 3) s.top3++;
      m.set(k, s);
    };
    let poolRaces = 0;
    for (const p of pool) {
      if (p.date >= target) break;
      poolRaces++;
      for (const e of p.entries) {
        add(jockey, e.jockey, e.finish);
        add(gate, e.gateKey, e.finish);
        add(horse, e.name, e.finish);
      }
    }
    const stats = { jockey, gate, horse, poolRaces };
    cache.set(target, stats);
    return stats;
  };
  return { poolRaces: pool.length, statsForDate };
}

// 対象レースの全馬分の材料補正を返す。キーは馬の id(なければ馬番)。
// 係数は検証済み値の半分: 騎手勝率(k=30,事前7.5%)×10、枠3着内率(k=30,事前22%)×10、
// 馬の過去3着内率(k=5,事前22%)×10、斤量はレース平均との差×-0.4/kg。
export function materialAdjustments(index, race, horses) {
  const out = new Map();
  const list = Array.isArray(horses) ? horses : [];
  if (!index || !list.length) return out;
  const stats = index.statsForDate(race?.raceDate);
  const wvals = list.map((h) => num(h.weight)).filter((v) => v !== null);
  const wmean = wvals.length ? wvals.reduce((a, b) => a + b, 0) / wvals.length : 55;
  for (const h of list) {
    const js = h.jockey ? stats.jockey.get(h.jockey) : undefined;
    const gs = stats.gate.get(`${race?.track}|${race?.surface}|${gateOf(Number(h.umaban), list.length)}`);
    const hs = h.name ? stats.horse.get(h.name) : undefined;
    const jockey = 10 * (shrunk(js, "win", 30, 0.075) - 0.075);
    const gate = 10 * (shrunk(gs, "top3", 30, 0.22) - 0.22);
    const horse = 10 * (shrunk(hs, "top3", 5, 0.22) - 0.22);
    const w = num(h.weight);
    const burden = w === null ? 0 : -0.4 * (w - wmean);
    out.set(String(h.id ?? h.umaban), {
      total: jockey + gate + horse + burden,
      jockey, gate, horse, burden,
      jockeyN: js?.n || 0, gateN: gs?.n || 0, horseN: hs?.n || 0,
      poolRaces: stats.poolRaces,
    });
  }
  return out;
}
