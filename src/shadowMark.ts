// 影印（検証中）表示（2026-12-18承認・案C）。表示のみで、印ロジック・
// 係数・保存済み予想には一切影響しない。
//
// 背景（実データ検証129R）: 印全頭BOX（平均6.7頭）回収率59.5%、
// 上位5頭BOX 88.1%、6頭目の限界回収48.8%。案Cは上位5頭を基本とし、
// 6位の選定スコアが5位以上（同等）の時だけ6頭目を許可する
// （回収87.3%・的中増）。本採用前に影表示で2開催検証する。
//
// 選定順は selectionOrder（保存済みは _selectionRank、旧記録は _rank）。
// スコアが取れない場合は5頭のみ（中立値で埋めない）。
import { predictionHorses, resultNumbers, strictNumber } from "./integrity";
import { selectionOrder } from "./selection";

export interface ShadowMarkHorse {
  umaban: string;
  name: string;
  mark: string; // ◎○▲△△ / ☆影
  selectionRank: number; // 選定順 1-6
  selectionScore: number | null;
}

export interface ShadowMarks {
  horses: ShadowMarkHorse[];
  count: number; // 5 or 6
  boxPoints: number; // 三連複BOX点数 10 or 20
  sixthIncluded: boolean;
}

const SHADOW_MARKS = ["◎", "○", "▲", "△", "△", "☆影"];

// horses は rankHorses の出力（表示中レース）または保存済みレースの
// predictionSnapshot.horses を受け取る。選定順が取れる馬が5頭未満なら null。
export function judgeShadowMarks(horses: any[]): ShadowMarks | null {
  const ordered = selectionOrder(horses || []).filter(
    (h) => h && String(h.umaban ?? "") !== ""
  );
  if (ordered.length < 5) return null;

  const picked = ordered.slice(0, 5);
  let sixthIncluded = false;
  const sixth = ordered[5];
  if (sixth) {
    const fifthScore = strictNumber(picked[4]._selectionScore);
    const sixthScore = strictNumber(sixth._selectionScore);
    if (fifthScore !== null && sixthScore !== null && sixthScore >= fifthScore) {
      picked.push(sixth);
      sixthIncluded = true;
    }
  }

  const count = picked.length;
  return {
    horses: picked.map((h, i) => ({
      umaban: String(h.umaban),
      name: h.name || "",
      mark: SHADOW_MARKS[i],
      selectionRank: i + 1,
      selectionScore: strictNumber(h._selectionScore),
    })),
    count,
    boxPoints: (count * (count - 1) * (count - 2)) / 6,
    sixthIncluded,
  };
}

// 保存済みレース用。判定材料（選定順）が保存されていない過去レースでは
// null（無理に再計算して表示しない）。
export function judgeSavedShadowMarks(race: any): ShadowMarks | null {
  if (!race) return null;
  return judgeShadowMarks(predictionHorses(race));
}

export interface ShadowResult {
  hit: boolean; // 影印BOXで三連複的中か
  payout: number | null; // 三連複払戻（100円あたり、取得済みの場合のみ）
  resultOrder: string[]; // 1-3着の馬番
}

// 結果登録済みレースの影印BOX的中判定。結果が取れない場合は null。
export function judgeShadowResult(race: any): ShadowResult | null {
  const shadow = judgeSavedShadowMarks(race);
  if (!shadow) return null;
  const order = resultNumbers(race);
  if (order.length !== 3) return null;
  const picked = new Set(shadow.horses.map((h) => h.umaban));
  const hit = order.every((n) => picked.has(n));
  let payout: number | null = null;
  if (hit) {
    const p = (race.resultPayouts || []).find(
      (x: any) =>
        x?.type === "三連複" &&
        Array.isArray(x.combination) &&
        x.combination.length === 3 &&
        x.combination.every((n: any) => order.includes(String(n)))
    );
    payout = p ? strictNumber(p.amount) : null;
  }
  return { hit, payout, resultOrder: order };
}
