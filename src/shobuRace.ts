// 勝負レース表示（2026-12-11承認）。表示のみで、予想ロジック・印の
// 決め方・保存済みデータには一切影響しない。
//
// 条件（勝負レース運用 2026-12-06承認をアプリの材料で判定）:
//   ◎のブレンド勝率20%以上 かつ 期待値（ブレンド勝率×◎単勝オッズ）1.0以上
// ごま推定勝率が全頭分そろい、ごま軸（gomaProb最大の馬）とアプリ◎が
// 一致する場合は強調表示の材料として gomaAgree を立てる
// （第三弾検証: blendProb≥0.20＋ごま軸一致が勝負条件として有望）。
//
// オッズがそろわない・ダミーオッズのレースでは判定しない（中立値で
// 埋めない）。保存済みレースは保存された _blendProb 等の判定材料が
// ある場合だけ判定し、材料のない過去レースは再計算して表示しない。
import { detectDummyOdds, usableOdds, validGomaProb } from "./marketSnapshot";
import { predictionHorses, strictNumber } from "./integrity";

export interface ShobuRaceInfo {
  honmeiUmaban: string;
  honmeiName: string;
  blendProb: number;
  odds: number;
  ev: number;
  gomaAgree: boolean;
  gomaAxisUmaban: string | null;
}

export const SHOBU_MIN_BLEND_PROB = 0.2;
export const SHOBU_MIN_EV = 1.0;

// horses は rankHorses の出力（表示中レース）または保存済みレースの
// predictionSnapshot.horses（mark・_blendProb・_blendApplied・odds・
// gomaProb を保持）を受け取る。
export function judgeShobuRace(horses: any[]): ShobuRaceInfo | null {
  const starters = (horses || []).filter(
    (h) => h && h.mark !== "消" && String(h.umaban ?? "") !== ""
  );
  const honmei =
    starters.find((h) => h._autoMark === "◎") ||
    starters.find((h) => h.mark === "◎");
  if (!honmei || !honmei._blendApplied) return null;

  const blendProb = strictNumber(honmei._blendProb);
  if (blendProb === null) return null;

  // ダミー検出前に保存されたレースでは _blendProb 自体がダミーオッズで
  // 計算されている可能性があるため、保存オッズでも検出して弾く。
  if (detectDummyOdds(starters).isDummyRace) return null;

  // _odds は計算時にダミー・センチネルを除外済み。保存データで _odds が
  // ない場合は生オッズをダミー判定込みで読む。
  let odds = strictNumber(honmei._odds);
  if (odds === null || odds <= 1) odds = usableOdds(starters, honmei);
  if (odds === null || odds <= 1) return null;

  const ev = blendProb * odds;
  if (blendProb < SHOBU_MIN_BLEND_PROB || ev < SHOBU_MIN_EV) return null;

  // ごま軸との一致。全頭分の gomaProb がそろい合計が1.0前後の場合だけ
  // 判定する（シャドー記録の候補3と同じ完全性条件）。
  let gomaAxis: any = null;
  const gomaValues = starters.map((h) => validGomaProb(h.gomaProb));
  const gomaSum = gomaValues.reduce((sum: number, v: any) => sum + (v || 0), 0);
  if (
    starters.length > 0 &&
    gomaValues.every((v) => v !== null) &&
    Math.abs(gomaSum - 1) <= 0.02
  ) {
    gomaAxis = starters.reduce(
      (best: any, h: any) =>
        best === null || validGomaProb(h.gomaProb)! > validGomaProb(best.gomaProb)!
          ? h
          : best,
      null
    );
  }

  return {
    honmeiUmaban: String(honmei.umaban),
    honmeiName: honmei.name || "",
    blendProb,
    odds,
    ev,
    gomaAgree:
      gomaAxis !== null && String(gomaAxis.umaban) === String(honmei.umaban),
    gomaAxisUmaban: gomaAxis ? String(gomaAxis.umaban) : null,
  };
}

// 保存済みレース用。判定材料（_blendProb 等）が保存されていない
// 過去レースでは null（無理に再計算して表示しない）。
export function judgeSavedShobuRace(race: any): ShobuRaceInfo | null {
  if (!race) return null;
  return judgeShobuRace(predictionHorses(race));
}
