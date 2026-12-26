import {selectionOrder} from './selection';
import {importMarketCollection,restoreMarketHistory,marketDue,marketReadiness,latestMarketEntry,applyMarketToHorses} from './jraMarket';
import {validateRunningTrend,prepareRunningTrend} from './runningTrend';
import {RunningTrendPanel} from './RunningTrendPanel';
import {buildHorseArchive,mergeArchiveHistory} from './horseArchive';
import {buildContextReference} from './contextReference';
import {ContextReferencePanel,ContextReferenceResults} from './ContextReferencePanel';
import CoursePerformance from "./CoursePerformance";
import { parseNetkeibaTraining, parseNetkeibaComments, fallbackSourceLabel } from "./netkeibaFallback";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { planBulkSave, planBulkUpdate } from "./bulkSave";
import { validateSourceBundle, validateSourceCollection, sourceRaceKey } from "./sourceIngestion";
import { validateResultCollection, planResultImport } from "./resultIngestion";
import { learnFromRace } from "./learning";
import { computeHorses,rankHorses,marketDataStatus,DEFAULT_WEIGHTS,migrateWeights } from "./prediction";
import { buildMaterialIndex, materialAdjustments } from "./materialStats";
import { buildShadowRecord, aggregateShadowStats } from "./shadow";
import { judgeShobuRace, judgeSavedShobuRace } from "./shobuRace";
import { judgeShadowMarks, judgeSavedShadowMarks, judgeShadowResult, judgeTurfFrontShadow, judgeSavedTurfFrontShadow } from "./shadowMark";
import { MODEL_VERSION, strictNumber, parseBodyDelta, cleanHorse, migrateRaces, predictionHorses, predictionOrder, predictionFavorite, actualHorses, resultNumbers, reviewOf, eligibleRace, replayLearning, freezePrediction, eventKey, evaluateRecords, midPercentile, confidenceAssessment } from "./integrity";

// ---- JRA公式に合わせた8枠カラー / 枠割り ----
// 1白・2黒・3赤・4青・5黄・6緑・7橙・8桃
const WAKU_COLORS = {
  1: { bg: "#FFFFFF", text: "#111111", border: "#777777" },
  2: { bg: "#111111", text: "#FFFFFF", border: "#111111" },
  3: { bg: "#E60012", text: "#FFFFFF", border: "#E60012" },
  4: { bg: "#2878D0", text: "#FFFFFF", border: "#2878D0" },
  5: { bg: "#FFE100", text: "#111111", border: "#D5BD00" },
  6: { bg: "#00A650", text: "#FFFFFF", border: "#008C43" },
  7: { bg: "#F39800", text: "#111111", border: "#D98200" },
  8: { bg: "#EE72D8", text: "#111111", border: "#D65FC2" },
};

// JRAの枠番は馬番の8周期ではない。頭数に応じて外枠側から2頭枠・3頭枠になる。
// 9〜15頭: 8枠から内へ2頭枠 / 16頭: 全枠2頭 / 17頭: 8枠3頭 / 18頭: 7・8枠3頭。
const wakuOf = (umaban, totalStarters = 18) => {
  const n = Number(umaban);
  const total = Math.max(1, Math.min(18, Number(totalStarters) || 18));
  if (!Number.isFinite(n) || n < 1 || n > total) return null;
  let counts;
  if (total <= 8) {
    counts = Array.from({ length: 8 }, (_, i) => (i < total ? 1 : 0));
  } else if (total <= 15) {
    const singles = 16 - total;
    counts = Array.from({ length: 8 }, (_, i) => (i < singles ? 1 : 2));
  } else if (total === 16) {
    counts = Array(8).fill(2);
  } else if (total === 17) {
    counts = [2,2,2,2,2,2,2,3];
  } else {
    counts = [2,2,2,2,2,2,3,3];
  }
  let end = 0;
  for (let i = 0; i < 8; i += 1) {
    end += counts[i];
    if (n <= end) return i + 1;
  }
  return 8;
};

// ---- かわいいピクセル馬（ドット絵・装飾専用） ----
const PIXEL_HORSE_ROWS = [
  "..........................",
  "....................B.....",
  "...................BB.....",
  "..................BBBB....",
  ".................MBEBB....",
  "................MBBBBBB...",
  "...............MBBBBB.....",
  "..............MBBBB.......",
  "..M..........MBBBBBB......",
  ".MMM.......BBBBBBBBBB.....",
  "..MMMMBBBBBBBBBBBBBBB.....",
  "....BBBBBBBBBBBBBBBBBB....",
  ".....BBBBBBBBBBBBBBBB.....",
  ".....BB...BB....BB...BB...",
  ".....BB...BB....BB...BB...",
  ".....BB...BB....BB...BB...",
  ".....BB...BB....BB...BB...",
  "....MMM...MMM...MMM...MMM.",
];
const PIXEL_HORSE_COLORS: { [key: string]: string } = { B: "#cf8438", M: "#6e4520", E: "#2a1a0c" };
const PixelHorse = ({ size = 34 }: { size?: number }) => (
  <svg className="pixel-horse" width={size} height={Math.round((size * 18) / 26)} viewBox="0 0 26 18" aria-hidden="true" shapeRendering="crispEdges">
    {PIXEL_HORSE_ROWS.map((row, y) => row.split("").map((c, x) => PIXEL_HORSE_COLORS[c] ? <rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} fill={PIXEL_HORSE_COLORS[c]} /> : null))}
  </svg>
);

// ---- 折りたたみセクション（表示専用。開閉状態は保存データ・計算に影響しない） ----
const FoldSection = ({ title, sub, defaultOpen = false, plain = false, className = "", children }: { title: string; sub?: string; defaultOpen?: boolean; plain?: boolean; className?: string; children?: any }) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`app-fold ${plain ? "app-fold-plain" : ""} ${className}`}>
      <button type="button" onClick={() => setOpen((v: boolean) => !v)} aria-expanded={open} className="app-fold-head">
        <span className="app-fold-headtext"><span className="app-fold-title">{title}</span>{sub && <span className="app-fold-sub">{sub}</span>}</span>
        <span className="app-fold-arrow" aria-hidden="true">{open ? "▲" : "▼"}</span>
      </button>
      {open && <div className="app-fold-body">{children}</div>}
    </div>
  );
};

const JRA_TRACKS = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"];
const GOINGS = ["良", "稍重", "重", "不良"];
const RACE_CLASSES = ["新馬", "未勝利", "1勝", "2勝", "3勝", "OP", "L", "G3", "G2", "G1"];
// クラス別の◎3着内率の実測目安(2026-10-17〜12-05の保存359レースで集計)。
// 予想計算には使わない表示専用の参考値。件数の少ないクラスは参考値と明示する。
const CLASS_CONFIDENCE: Record<string, { label: string; rate: number; n: number }> = {
  "未勝利": { label: "未勝利", rate: 66, n: 114 },
  "1勝": { label: "1勝クラス", rate: 49, n: 104 },
  "2勝": { label: "2勝クラス", rate: 55, n: 58 },
  "3勝": { label: "3勝クラス", rate: 59, n: 29 },
  "OP": { label: "OP・リステッド", rate: 25, n: 16 },
  "L": { label: "OP・リステッド", rate: 25, n: 16 },
  "G3": { label: "G3", rate: 17, n: 6 },
};
const RUNNING_STYLES = ["逃", "先", "差", "追"];
const PACE_TYPES = ["S", "M", "H"];
const TRAINING_SCORE = { S: 3.0, A: 2.0, B: 0.8, C: 0, D: -1.5 };
const GRADE_TO_TRAINING_100 = { S: 92, A: 82, B: 70, C: 56, D: 40 };
const MARK_ORDER = { "◎": 0, "○": 1, "▲": 2, "△": 3, "☆": 4, "": 9 };
const DEFAULT_LEARNED = { training: 1, comment: 1, value: 1, pace: 1, ground: 1, classFit: 1, jockey: 1, gate: 1, body: 1, pedigree: 1, condition: 1 };
const LEARN_BOUNDS:any = {
  training:[0.75,1.15], comment:[0.75,1.10], condition:[0.75,1.10], value:[0.65,1.20],
  pace:[0.75,1.25], ground:[0.75,1.25], classFit:[0.75,1.25], jockey:[0.75,1.25],
  gate:[0.75,1.25], body:[0.75,1.25], pedigree:[0.75,1.25],
};
const normalizeLearnedWeights = (raw:any = {}) => {
  const next:any = { ...DEFAULT_LEARNED, ...raw };
  Object.entries(LEARN_BOUNDS).forEach(([key,b]:any)=>{ next[key]=Number(clamp(Number(next[key] ?? 1),b[0],b[1]).toFixed(4)); });
  return next;
};

const scoreCommentText = (raw = "") => {
  const text = String(raw);
  let score = 55;
  if (/^\s*◎/.test(text)) score += 13;
  else if (/^\s*○/.test(text)) score += 7;
  else if (/^\s*△/.test(text)) score -= 3;
  else if (/^\s*[×✕]/.test(text)) score -= 10;
  const positives: Array<[RegExp, number]> = [
    [/ここ目標|目標に順調|態勢は整|仕上がった|力を出し切れば/, 8],
    [/好レース|楽しみ|期待|巻き返せる|見直し|押し切れ/, 5],
    [/良くなって|良化|上向|順調|落ち着き|適性.*合|条件.*合/, 4],
    [/距離短縮|距離延長|良馬場|減量騎手|自分の競馬/, 2],
  ];
  const negatives: Array<[RegExp, number]> = [
    [/様子見|使いつつ|どこまで|半信半疑|課題/, -6],
    [/モタれ|出遅れ|気ムラ|忙しかった|馬場.*応え|折り合い.*鍵/, -3],
    [/疲れ|状態ひと息|良化途上|まだ.*ない/, -5],
  ];
  positives.forEach(([re, pt]) => { if (re.test(text)) score += pt; });
  negatives.forEach(([re, pt]) => { if (re.test(text)) score += pt; });
  return Math.round(clamp(score, 25, 95));
};

const STYLE_PACE_SCORE = {
  S: { "逃": 2.2, "先": 1.4, "差": -0.4, "追": -1.2 },
  M: { "逃": 0.4, "先": 0.7, "差": 0.5, "追": 0.0 },
  H: { "逃": -1.8, "先": -0.6, "差": 1.5, "追": 1.0 },
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const emptyHorse = () => ({
  id: crypto.randomUUID(),
  umaban: "",
  mark: "",
  name: "",
  sex: "",
  weight: "",
  jockey: "",
  best: "", // 全体最高
  start: "",
  oikake: "", // 追走
  agari: "", // 上がり
  avg5: "", // 5走平均
  dist: "", // 距離指数
  course: "", // コース指数
  r3: "", r2: "", r1: "", // 3走 2走 前走
  odds: "",
  ninki: "",
  runningStyle: "",
  styleSource: "",
  cornerAvg: "",
  restWeeks: "",
  paddockGrade: "",
  paddockNote: "",
  detailImported: false,
  detailDistanceFit: "",
  detailCourseFit: "",
  detailGroundFit: "",
  recentSurfaces: [], // 詳細出馬表から取得した近走の芝/ダート（新しい順）
  surfaceSwitch: "", // 芝→ダート / ダート→芝
  surfaceRunNo: 0, // 現在の馬場種別で何走目か（1=替わり初戦、2=2戦目）
  training: "",
  trainingScore: "", // 調教100点
  trainingNote: "",
  groundFit: "", // 馬場適性 0-100
  classFit: "", // クラス適性 0-100
  jockeyIndex: "", // 騎手指数 0-100
  gateFit: "", // 枠順適性 0-100
  bodyChange: "", // 馬体重増減
  pedigreeFit: "", // 血統適性 0-100
  condition: "", // 状態評価 0-100
  comment: "", // 厩舎コメント
  finish: "", // 結果着順
});

const num = strictNumber;
const bodyChangeNum = parseBodyDelta;

// 元データがない補助項目は「実データ」と混同しないよう中立値で補完する。
// 実測値・コメントから読み取れる情報はそれを優先し、推測できない項目は50（馬体増減は0）とする。
// これにより欠損のせいで総合指数の一部が丸ごと無効になることを防ぐ。
const autoCompleteHorseFactors = (horse, race = {}) => {
  const h = cleanHorse(horse);
  const comment = String(h.comment || "");
  const setIfBlank = (key, value) => {
    if (h[key] === "" || h[key] === null || h[key] === undefined) { h[key] = String(value); h._imputed = {...(h._imputed||{}),[key]:true}; }
  };

  // 厩舎コメントから明確に読み取れる適性・状態は中立値より優先。
  if (num(h.condition) === null && comment) { h.condition = String(scoreCommentText(comment)); h._imputed={...(h._imputed||{}),condition:true}; }
  if (num(h.groundFit) === null && /(?:芝|洋芝|良馬場|稍重|重馬場|不良|ダート).*(?:合う|対応|問題ない|適性|向く)/.test(comment)) {
    h.groundFit = "56";
  }
  if (num(h.classFit) === null && /(?:昇級|クラス|条件|距離).*(?:問題ない|対応|通用|合う|適性|期待|好材料)/.test(comment)) {
    h.classFit = "56";
  }

  // 外部の適性指数が未入力なら中立値。これは「実績50」ではなく自動補完値。
  setIfBlank("groundFit", 50);
  setIfBlank("classFit", 50);
  setIfBlank("jockeyIndex", 50);
  setIfBlank("gateFit", 50);
  setIfBlank("pedigreeFit", 50);
  setIfBlank("condition", 50);
  // 未発表の馬体重増減は空欄を保持し、増減ゼロの実測値と区別する。

  // 斤量から極端な異常値を防ぐ（実測値そのものは変更しない）。
  if (h.weight !== "" && h.weight !== null && h.weight !== undefined) {
    const w = num(h.weight);
    if (w !== null && (w < 40 || w > 70)) h.weight = "";
  }
  h._autoCompleted = true;
  return h;
};

// 厩舎コメントはOCR/貼り付け時に1頭ずれて保存されることがある。
// コメント先頭の馬名が現在の馬と一致しない場合だけ誤紐付けを検出する。
// 同じレース内に対象馬がいれば戻し、対象馬がいなければ誤コメントを破棄して中立化する。
const normalizeHorseName = (v = "") => String(v).replace(/[\s・･]/g, "").trim();
const commentSubjectName = (comment = "") => {
  const text=String(comment||"").trim().replace(/^[◎○▲△☆×✕◇★]+\s*/, "");
  // 例: 「リーガルスプレンダ【庄野師】...」「フィールオーサム(ハナへ) 岩戸師...」
  const m=text.match(/^([ァ-ヶー一-龠A-Za-z0-9・･ー]{3,30})(?:【[^】]{1,20}】|\([^)]{1,20}\))/);
  return m ? m[1] : "";
};
const repairCommentAssignments = (horses:any[] = [], race:any = {}) => {
  const list = (horses || []).map((h:any)=>({ ...h }));
  if (!list.length) return [];
  const names = list
    .map((h:any, idx:number)=>({ idx, raw:String(h.name||""), norm:normalizeHorseName(h.name||"") }))
    .filter((x:any)=>x.norm.length >= 3)
    .sort((a:any,b:any)=>b.norm.length-a.norm.length);
  if (!names.length) return list.map((h:any)=>autoCompleteHorseFactors(h, race));

  const proposed = new Map<number,string>();
  let repairs = 0;
  list.forEach((h:any, srcIdx:number)=>{
    const comment = String(h.comment || "").trim();
    if (!comment) return;
    const subject = normalizeHorseName(commentSubjectName(comment));
    const selfName = normalizeHorseName(h.name||"");

    if (subject && subject !== selfName) {
      // コメント自身が「別馬のコメント」と名乗っている場合は誤紐付けと判定。
      // 同レースにその馬がいれば移動、いなければ安全のため破棄して中立化する。
      const target = names.find((x:any)=>x.norm===subject);
      if (target) {
        if (!proposed.has(target.idx) || target.idx === srcIdx) proposed.set(target.idx, comment);
      }
      repairs += 1;
      return;
    }

    // 馬名を明示していないコメントは推測で動かさず、その馬のコメントとして保持。
    if (!proposed.has(srcIdx)) proposed.set(srcIdx, comment);
  });
  if (!repairs) return list.map((h:any)=>autoCompleteHorseFactors(h, race));

  return list.map((h:any, idx:number)=>{
    const next:any = { ...h };
    const nextComment = proposed.get(idx) || "";
    const oldComment = String(h.comment || "").trim();
    if (nextComment !== oldComment) {
      next.comment = nextComment;
      next._commentRepaired = true;
      // conditionはコメント由来なので、付け替え後のコメントから再計算。
      next.condition = nextComment ? String(scoreCommentText(nextComment)) : "50";
      next._commentScore = nextComment ? scoreCommentText(nextComment) : 55;
      next._condition = Number(next.condition);
      // 過去の誤コメントから計算済みのキャッシュ補正は引き継がない。
      delete next._commentAdj;
      delete next._contextAdj;
      // 自動補完値(50/56)だけは、誤コメント由来の可能性があるため再評価する。
      if (h._autoCompleted && [50,56].includes(Number(h.groundFit))) {
        next.groundFit = /(?:芝|洋芝|良馬場|稍重|重馬場|不良|ダート).*(?:合う|対応|問題ない|適性|向く)/.test(nextComment) ? "56" : "50";
        next._groundFit = Number(next.groundFit);
      }
      if (h._autoCompleted && [50,56].includes(Number(h.classFit))) {
        next.classFit = /(?:昇級|クラス|条件|距離).*(?:問題ない|対応|通用|合う|適性|期待|好材料)/.test(nextComment) ? "56" : "50";
        next._classFit = Number(next.classFit);
      }
    }
    return autoCompleteHorseFactors(next, race);
  });
};

function cellClass(v) {
  if (v === null) return "bg-white text-gray-400";
  if (v >= 110) return "bg-orange-500 text-white font-bold";
  if (v >= 104) return "bg-amber-400 text-amber-900 font-bold";
  if (v >= 100) return "bg-yellow-100 text-amber-900";
  return "bg-white text-blue-700";
}

export default function JRAPredictionTool() {
  const [raceName, setRaceName] = useState("");
  const [raceDate,setRaceDate]=useState("");
  const [raceNumber,setRaceNumber]=useState("");
  const [scheduledStart,setScheduledStart]=useState("");
  const [track, setTrack] = useState("東京");
  const [surface, setSurface] = useState("芝");
  const [distance, setDistance] = useState("");
  const [going, setGoing] = useState("良");
  const [raceClass, setRaceClass] = useState("3勝");
  const [paceType, setPaceType] = useState("M");
  const [learningOn, setLearningOn] = useState(true);
  const [learned, setLearned] = useState({ ...DEFAULT_LEARNED });
  const [historyCount, setHistoryCount] = useState(0);
  const [horses, setHorses] = useState([]);
  const [weights, setWeights] = useState({...DEFAULT_WEIGHTS});
  const [weightsMigrated,setWeightsMigrated]=useState(false);
  const [agariBonus, setAgariBonus] = useState(true); // 芝で上がり重視
  const [oddsOn, setOddsOn] = useState(false);
  const [experimentalOn,setExperimentalOn]=useState(false);
  const [decayScale, setDecayScale] = useState(8);
  const [oddsStrength, setOddsStrength] = useState(12);
  const [bulkText, setBulkText] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [exportText, setExportText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState("");
  const [scanOpen, setScanOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scanFiles, setScanFiles] = useState({ race: null, standard: null, recent: null, pace: null, comment: null });
  const [scanPreview, setScanPreview] = useState({});
  const [scanText, setScanText] = useState({ race: "", standard: "", recent: "", pace: "", comment: "", training: "", details: "" });
  const [bodyWeightText, setBodyWeightText] = useState("");
  const [azureDebug, setAzureDebug] = useState({});
  const [azureLastError, setAzureLastError] = useState("");
  const [scanProgress, setScanProgress] = useState(0);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanLog, setScanLog] = useState("");
  const [savedRaces, setSavedRaces] = useState<any[]>([]);
  const [savedRacesOpen, setSavedRacesOpen] = useState(false);
  const [resultEntryMode, setResultEntryMode] = useState(false);
  const [activeSavedRaceId, setActiveSavedRaceId] = useState<string | null>(null);
  const [reviewRaceId, setReviewRaceId] = useState<string | null>(null);
  const APP_PAGES = [
    {id:"input",label:"入力",icon:"＋"},
    {id:"prediction",label:"AI予想",icon:"✦"},
    {id:"results",label:"成績",icon:"▥"},
    {id:"saved",label:"保存レース",icon:"▤"},
    {id:"settings",label:"設定",icon:"⚙"},
  ] as const;
  type AppPage = typeof APP_PAGES[number]["id"];
  const [appPage,setAppPage]=useState<AppPage>("input");
  const [nightMode,setNightMode]=useState(()=>{try{return localStorage.getItem("jra-display-theme")==="night";}catch{return false;}});
  const [archiveDate,setArchiveDate]=useState("");
  const [archiveTrack,setArchiveTrack]=useState("");
  useEffect(()=>{try{localStorage.setItem("jra-display-theme",nightMode?"night":"day");}catch{}},[nightMode]);
  const openPage=(page:AppPage)=>{setAppPage(page);window.scrollTo({top:0,behavior:"instant"});};
  useEffect(()=>{if(savedRacesOpen){setAppPage("saved");window.scrollTo({top:0,behavior:"instant"});}},[savedRacesOpen]);
  const [analysisTab, setAnalysisTab] = useState<"review"|"conditions"|"backtest"|"misses">("review");
  const [resultOrderInput, setResultOrderInput] = useState("");
  const [raceEnvironment,setRaceEnvironment]=useState<any>(null);
  const [learningHistory, setLearningHistory] = useState<any[]>([]);
  const [flowScenario, setFlowScenario] = useState<"main"|"alt">("main");

  const [resultImportData,setResultImportData]=useState<any>(null);
  const [resultImportMessage,setResultImportMessage]=useState("");
  const resultImportPlan=useMemo(()=>resultImportData?planResultImport(savedRaces,resultImportData):null,[savedRaces,resultImportData]);
  const [useNetFallback,setUseNetFallback]=useState(false);
  const [runningTrend,setRunningTrend]=useState<any>(null);
  const [runningTrendOn,setRunningTrendOn]=useState(false);
  const [runningTrendMessage,setRunningTrendMessage]=useState("");
  const importRunningTrend=()=>{const input=document.createElement("input");input.type="file";input.accept=".json,application/json";input.onchange=async()=>{try{const data=validateRunningTrend(JSON.parse(await input.files[0].text()));setRunningTrend(data);setRunningTrendOn(false);setRunningTrendMessage("読み込みました。根拠と条件を確認して反映をオンにできます。");}catch(e){setRunningTrendMessage(e.message||"読み込みに失敗しました");}};input.click();};
  const [marketHistory,setMarketHistory]=useState<any[]>([]);
  const [marketReady,setMarketReady]=useState(false);
  const [marketMessage,setMarketMessage]=useState('');
  const marketImportLock=useRef(false);
  useEffect(()=>{(async()=>{try{const v=await window.storage.get('jra-market-history');setMarketHistory(v?.value?restoreMarketHistory(JSON.parse(v.value)):[]);setMarketReady(true);}catch(e){setMarketMessage('市場履歴を復元できません。再起動またはバックアップ復元をしてください。既存履歴への追記は停止しています。');}})();},[]);
  const importMarketFile=()=>{
    const input=document.createElement('input');input.type='file';input.accept='.json,application/json';
    input.onchange=async()=>{if(!input.files?.[0]||marketImportLock.current||!marketReady)return;marketImportLock.current=true;
      try{const data=JSON.parse(await input.files[0].text());const references=[...sourceCollection.map((b:any)=>b.race),...(raceDate&&raceNumber&&horses.length?[{raceDate,track,raceNumber,scheduledStart,horses}]:[])];const result=importMarketCollection(marketHistory,data,savedRaces,Date.now(),references);const next=result.history;if(next.length!==marketHistory.length)await window.storage.set('jra-market-history',JSON.stringify(next));setMarketHistory(next);const currentEntry=latestMarketEntry(next,{raceDate,track,raceNumber,scheduledStart});if(currentEntry&&horses.length)setHorses((prev:any[])=>applyMarketToHorses(prev,currentEntry));setMarketMessage(result.report.map(r=>`${r.label}：${r.status==='rejected'?'拒否':r.status==='duplicate'?'保存済み':'追加'} — ${r.reason}`).join('\n')+'\nオッズ・人気は予想計算へ反映します（保存済みの印は自動では書き換えません。反映するには「保存済み予想を一括更新」を押してください）。');}catch(e){setMarketMessage(e.message||'オッズだけファイルを取り込めませんでした');}finally{marketImportLock.current=false;}};input.click();
  };
  const [marketClock,setMarketClock]=useState(Date.now());
  useEffect(()=>{const timer=setInterval(()=>setMarketClock(Date.now()),30000);return()=>clearInterval(timer);},[]);
  const [sourceCollection,setSourceCollection]=useState<any[]>([]);
  const [bulkSaving,setBulkSaving]=useState(false);
  const bulkSaveLock=useRef(false);
  const [sourceSelection,setSourceSelection]=useState("");
  useEffect(()=>{if(loaded&&!bulkSaving&&sourceCollection.length)setSavedRaces(records=>mergeArchiveHistory(records,sourceCollection));},[loaded,bulkSaving,sourceCollection]);
  const [sourceMessage,setSourceMessage]=useState("");
  useEffect(()=>{(async()=>{
    try {const stored=await window.storage.get("jra-source-collection");if(stored?.value){const rows=validateSourceCollection(JSON.parse(stored.value));setSourceCollection(rows);setSourceSelection(sourceRaceKey(rows[0]));}}
    catch {setSourceMessage("取得データ一覧を復元できませんでした。元ファイルを読み込み直してください。");}
  })();},[]);
  const [predNavTrack,setPredNavTrack]=useState<string|null>(null);
  useEffect(()=>{if(track)setPredNavTrack(track);},[track,raceDate]);
  // 予想画面の階層タブ（会場→R）用データ：取得データと保存済みレースを開催日単位で束ねる。
  const predNav=useMemo(()=>{
    type NavEntry={date:string;track:string;number:string;raceName:string;bundle?:any;saved?:any;isCurrent:boolean};
    const byKey=new Map<string,NavEntry>();
    const put=(date:string,tr:string,number:string,patch:Partial<NavEntry>)=>{
      if(!date||!tr||!number)return;
      const key=`${date}|${tr}|${number}`;
      const prev=byKey.get(key)||{date,track:tr,number,raceName:"",isCurrent:false};
      byKey.set(key,{...prev,...patch});
    };
    sourceCollection.forEach((b:any)=>put(b.race.raceDate,b.race.track,String(b.race.raceNumber),{bundle:b,raceName:b.race.raceName||""}));
    savedRaces.forEach((r:any)=>put(r.raceDate||"",r.track||"",String(r.raceNumber||""),{saved:r,raceName:r.raceName||""}));
    if(raceDate&&track&&raceNumber)put(raceDate,track,String(raceNumber),{raceName:raceName||""});
    const dates=[...new Set([...byKey.values()].map(e=>e.date))].sort();
    if(!dates.length)return null;
    const date=raceDate&&dates.includes(raceDate)?raceDate:dates[dates.length-1];
    const byTrack=new Map<string,Map<string,NavEntry>>();
    byKey.forEach(e=>{
      if(e.date!==date)return;
      e.isCurrent=e.date===raceDate&&e.track===track&&e.number===String(raceNumber);
      if(!byTrack.has(e.track))byTrack.set(e.track,new Map());
      byTrack.get(e.track)!.set(e.number,e);
    });
    const tracks=JRA_TRACKS.filter(t=>byTrack.has(t));
    if(!tracks.length)return null;
    return {date,tracks,byTrack};
  },[sourceCollection,savedRaces,raceDate,track,raceNumber,raceName]);
  const predNavTrackShown=predNav?(predNavTrack&&predNav.byTrack.has(predNavTrack)?predNavTrack:(predNav.byTrack.has(track)?track:predNav.tracks[0])):null;

  // ---- 永続化 ----
  useEffect(() => {
    (async () => {
      try {
        const res = await window.storage.get("jra-tool-state");
        if (res && res.value) {
          const data = JSON.parse(res.value);
          if (data.raceName !== undefined) setRaceName(data.raceName);
          setRaceDate(data.raceDate||"");setRaceNumber(data.raceNumber||"");setScheduledStart(data.scheduledStart||"");
          setRaceEnvironment(data.raceEnvironment||null);
          if(data.runningTrend){try{setRunningTrend(validateRunningTrend(data.runningTrend));}catch{setRunningTrendMessage("保存された傾向ファイルを検証できませんでした");}}
          setRunningTrendOn(false);
          if (data.track) setTrack(data.track);
          if (data.surface) setSurface(data.surface);
          if (data.distance !== undefined) setDistance(data.distance);
          if (data.going) setGoing(data.going);
          if (data.raceClass) setRaceClass(data.raceClass);
          if (data.paceType) setPaceType(data.paceType);
          if (data.learningOn !== undefined) setLearningOn(data.learningOn);
          if (data.learned) setLearned(normalizeLearnedWeights(data.learned));
          if (data.historyCount !== undefined) setHistoryCount(data.historyCount);
          if (Array.isArray(data.learningHistory)) setLearningHistory(data.learningHistory);
          if (Array.isArray(data.horses)) {
            const repaired = repairCommentAssignments(data.horses, data);
            const usable = repaired.filter((h) => h && h.umaban && h.name && !["--", "取消", "馬名"].includes(String(h.name).trim()));
            // v3.10.6以前の一括入力バグで current state が1〜4頭まで壊れたケースは
            // その壊れた配列を再ロードしない。保存済み学習・レース履歴には触れない。
            if (repaired.length >= 5 || usable.length >= 5 || repaired.length === 0) setHorses(repaired);
            else setHorses([]);
          }
          if (data.weights) setWeights(data.weightsMigrated20261210?data.weights:migrateWeights(data.weights));setWeightsMigrated(true);
          if (data.agariBonus !== undefined) setAgariBonus(data.agariBonus);
          if (data.oddsOn !== undefined) setOddsOn(data.oddsOn);setExperimentalOn(data.experimentalOn===true);
          if (data.decayScale !== undefined) setDecayScale(data.decayScale);
          if (data.oddsStrength !== undefined) setOddsStrength(data.oddsStrength);
        }
        const saved = await window.storage.get("jra-saved-races");
        if (saved && saved.value) {
          const items = JSON.parse(saved.value);
          if (Array.isArray(items) && items.length) {
            const normalized = items.map((race) => ({
              ...race,
              horses: Array.isArray(race?.horses)
                ? repairCommentAssignments(race.horses, race)
                : [],
            }));
            setSavedRaces(migrateRaces(normalized));
          }
        } else {
          // First launch on a new origin (e.g. GitHub Pages): restore the bundled
          // 38-race backup without ever overwriting races already stored there.
          try {
            const backupUrl = new URL("JRA-38races-backup.json", document.baseURI).toString();
            const res = await fetch(backupUrl, { cache: "no-store" });
            if (res.ok) {
              const backup = await res.json();
              if (backup?.type === "jra-ai-full-backup" && Array.isArray(backup.savedRaces) && backup.savedRaces.length) {
                const normalized = backup.savedRaces.map((race) => ({
                  ...race,
                  horses: Array.isArray(race?.horses)
                    ? repairCommentAssignments(race.horses, race)
                    : [],
                }));
                setSavedRaces(migrateRaces(normalized));
                await window.storage.set("jra-saved-races", JSON.stringify(normalized));
              }
            }
          } catch (e) {
            // The app remains usable even if the bundled migration backup is unavailable.
          }
        }
      } catch (e) {
        // no saved data yet
      }
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(async () => {
      try {
        await window.storage.set(
          "jra-tool-state",
          JSON.stringify({ runningTrend, raceEnvironment, raceName, raceDate,raceNumber,scheduledStart,track, surface, distance, going, raceClass, paceType, learningOn, learned, historyCount, learningHistory, horses, weights, weightsMigrated20261210:weightsMigrated, agariBonus, oddsOn,experimentalOn, decayScale, oddsStrength })
        );
      } catch (e) { setStatus("設定の保存に失敗しました。全データ保存で退避してください"); }
    }, 400);
    return () => clearTimeout(t);
  }, [loaded, runningTrend, raceEnvironment, raceName,raceDate,raceNumber,scheduledStart,track, surface, distance, going, raceClass, paceType, learningOn, learned, historyCount, learningHistory, horses, weights, weightsMigrated, agariBonus, oddsOn,experimentalOn, decayScale, oddsStrength]);

  useEffect(() => {
    if (!loaded || bulkSaving) return;
    const t = setTimeout(async () => {
      if(!loaded || bulkSaveLock.current)return;
      try {
        await window.storage.set("jra-saved-races", JSON.stringify(savedRaces));
      } catch (e) {
        setStatus("保存に失敗しました。全データ保存でバックアップしてください");
      }
    }, 250);
    return () => clearTimeout(t);
  }, [loaded, savedRaces, bulkSaving]);

  const flash = (msg) => {
    setStatus(msg);
    setTimeout(() => setStatus(""), 2000);
  };

  const isDeploymentUrl = typeof window !== "undefined" && /-projects\.vercel\.app$/i.test(window.location.hostname);

  const applyBodyWeights = () => {
    const text = String(bodyWeightText || "").replace(/\r/g, "");
    if (!text.trim()) { flash("馬体重データを貼り付けてください"); return; }

    const found = new Map<string, string>();
    const normalizeDelta = (raw) => {
      const d = Number(raw);
      return d > 0 ? `+${d}` : String(d);
    };

    // ① JRA等の出馬表コピーをそのまま貼った形式。
    // 「馬番だけの行」から次の馬番までを1頭のブロックとして扱い、
    // その中の 476 / (+4) や 476(+4) だけを馬体重として拾う。
    const blockRe = /(?:^|\n)\s*(\d{1,2})\s*\n([\s\S]*?)(?=\n\s*\d{1,2}\s*\n|$)/g;
    let blockMatch;
    while ((blockMatch = blockRe.exec(text))) {
      const no = String(Number(blockMatch[1]));
      const block = blockMatch[2];
      const weight = block.match(/(?:^|\n|\s)(\d{3})\s*(?:kg)?\s*(?:\n\s*)?\(\s*([+\-]?\d{1,2})\s*\)/i);
      if (weight) found.set(no, normalizeDelta(weight[2]));
    }

    // ② 1行形式にも対応: 1 482(+6) / 1 馬名 482kg(-4) / 1 482 +6
    const lines = text.split("\n");
    for (const raw of lines) {
      const line = raw.replace(/\u3000/g, " ").trim();
      const m = line.match(/^\s*(\d{1,2})(?:\s+|[^0-9\n]+).*?(\d{3})\s*(?:kg)?\s*(?:\(\s*([+\-]?\d{1,2})\s*\)|\s+([+\-]\d{1,2}))\s*$/i);
      if (m) {
        const no = String(Number(m[1]));
        const deltaRaw = m[3] ?? m[4];
        if (deltaRaw !== undefined) found.set(no, normalizeDelta(deltaRaw));
      }
    }

    // ③ 改行が崩れたコピーは、現在登録済みの馬名をアンカーにして安全に照合。
    // オッズや人気は読み取らず、馬体重増減だけ更新する。
    for (const h of horses) {
      const no = String(Number(h.umaban));
      if (found.has(no) || !h.name) continue;
      const esc = String(h.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const nameRe = new RegExp(`${esc}[\\s\\S]{0,220}?(\\d{3})\\s*(?:kg)?\\s*(?:\\n\\s*)?\\(\\s*([+\\-]?\\d{1,2})\\s*\\)`, "i");
      const m = text.match(nameRe);
      if (m) found.set(no, normalizeDelta(m[2]));
    }

    if (found.size === 0) { flash("出馬表から馬番と馬体重増減を読み取れませんでした"); return; }
    let updated = 0;
    const next = horses.map((h) => {
      const key = String(Number(h.umaban));
      if (!found.has(key)) return h;
      updated += 1;
      return { ...h, bodyChange: found.get(key) };
    });
    setHorses(next);
    flash(`${updated}頭の馬体重を抽出・反映して再計算しました`);
    setTimeout(() => scrollToSection("horse-evaluation"), 0);
  };

  const exportFullBackup = () => {
    if(!marketReady){flash("市場履歴の復元が完了していません。バックアップ作成を停止しました");return;}
    const payload = {
      type: "jra-ai-full-backup",
      version: MODEL_VERSION,
      exportedAt: new Date().toISOString(),
      state: {
        runningTrend,raceEnvironment,raceName,raceDate,raceNumber,scheduledStart,track,surface,distance,going,raceClass,paceType,
        learningOn, learned, historyCount, learningHistory, horses, weights, weightsMigrated20261210:weightsMigrated,
        agariBonus, oddsOn,experimentalOn, decayScale, oddsStrength
      },
      savedRaces,
      marketHistory,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `jra-ai-full-backup-${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    flash(`全データを書き出しました（${savedRaces.length}レース）`);
  };

  const importFullBackup = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const data = JSON.parse(String(reader.result || ""));
          if (data?.type !== "jra-ai-full-backup" || !data?.state || !Array.isArray(data?.savedRaces)) {
            throw new Error("JRA-AIの全データバックアップではありません");
          }
          const restoredMarket=data.marketHistory===undefined?null:restoreMarketHistory(data.marketHistory);
          if(restoredMarket!==null){await window.storage.set('jra-market-history',JSON.stringify(restoredMarket));setMarketHistory(restoredMarket);setMarketReady(true);}
          const st = data.state;
          setRaceEnvironment(st.raceEnvironment||null);
          setRunningTrend(st.runningTrend?validateRunningTrend(st.runningTrend):null);setRunningTrendOn(false);
          if (st.raceName !== undefined) setRaceName(st.raceName);
          setRaceDate(st.raceDate||"");setRaceNumber(st.raceNumber||"");setScheduledStart(st.scheduledStart||"");
          if (st.track) setTrack(st.track);
          if (st.surface) setSurface(st.surface);
          if (st.distance !== undefined) setDistance(st.distance);
          if (st.going) setGoing(st.going);
          if (st.raceClass) setRaceClass(st.raceClass);
          if (st.paceType) setPaceType(st.paceType);
          if (st.learningOn !== undefined) setLearningOn(st.learningOn);
          if (st.learned) setLearned(normalizeLearnedWeights(st.learned));
          if (st.historyCount !== undefined) setHistoryCount(st.historyCount);
          if (Array.isArray(st.learningHistory)) setLearningHistory(st.learningHistory);
          if (Array.isArray(st.horses)) setHorses(repairCommentAssignments(st.horses, st));
          if (st.weights) setWeights(st.weightsMigrated20261210?st.weights:migrateWeights(st.weights));setWeightsMigrated(true);
          if (st.agariBonus !== undefined) setAgariBonus(st.agariBonus);
          if (st.oddsOn !== undefined) setOddsOn(st.oddsOn);setExperimentalOn(st.experimentalOn===true);
          if (st.decayScale !== undefined) setDecayScale(st.decayScale);
          if (st.oddsStrength !== undefined) setOddsStrength(st.oddsStrength);
          const repairedRaces = data.savedRaces.map((race:any)=>({
            ...race,
            horses: Array.isArray(race?.horses) ? repairCommentAssignments(race.horses, race) : [],
          }));
          setSavedRaces(migrateRaces(repairedRaces));
          await window.storage.set("jra-tool-state", JSON.stringify(st));
          await window.storage.set("jra-saved-races", JSON.stringify(repairedRaces));
          setSavedRacesOpen(true);
          flash(`全データを復元しました（${data.savedRaces.length}レース）`);
        } catch (e) {
          alert(`復元できませんでした: ${e instanceof Error ? e.message : "ファイル形式エラー"}`);
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  // ---- 行操作 ----
  const applySourceBundle = (bundle) => {
    const r=validateSourceBundle(bundle);
    startNewRace(false);setRaceEnvironment(r.environment||null);
    const existing=savedRaces.find(x=>x.status==='pending'&&eventKey(x)===eventKey(r));
    const rosterKey=hs=>(hs||[]).map(h=>`${h.umaban}:${String(h.name||'').replace(/[\s・･]/g,'')}`).sort().join('|');
    if(existing&&rosterKey(existing.horses)===rosterKey(r.horses))setActiveSavedRaceId(existing.id);
    setRaceDate(r.raceDate);setRaceNumber(r.raceNumber);setScheduledStart(r.scheduledStart);setRaceName(r.raceName);
    setTrack(r.track);setSurface(r.surface);setDistance(r.distance);setGoing(r.going);setRaceClass(r.raceClass);setPaceType(r.paceType);
    if(!weightsMigrated){setWeights((w:any)=>migrateWeights(w));setWeightsMigrated(true);}setHorses(applyMarketToHorses(r.horses.map(h=>autoCompleteHorseFactors({...cleanHorse(h),id:crypto.randomUUID(),finish:"",mark:h.entryStatus==="取消"?"消":"",_sourceBundle:{acquiredAt:bundle.acquiredAt,sourceIds:bundle.sourceIds}},r)),latestMarketEntry(marketHistory,r)));
    setSourceMessage(`${fallbackSourceLabel(r.horses)} ${r.track}${r.raceNumber}R・${r.horses.length}頭を開きました。予想を確認して「レースを保存」を押してください。`);
  };
  const importAutoSource = () => {
    const input=document.createElement("input");input.type="file";input.accept="application/json,.json";
    input.onchange=async()=>{try{
      const file=input.files?.[0];if(!file)return;
      const rows=validateSourceCollection(JSON.parse(await file.text()));
      await window.storage.set("jra-source-collection",JSON.stringify({type:"jra-ai-source-collection",version:1,bundles:rows}));
      setSourceCollection(rows);setSourceSelection(sourceRaceKey(rows[0]));
      if(rows.length===1)applySourceBundle(rows[0]);
      else setSourceMessage(`${rows.length}レースを読み込みました。下の一覧からレースを選んで開いてください。`);
    }catch(e){setSourceMessage(e instanceof Error?e.message:"取得データを読み込めませんでした");}};input.click();
  };
  const openSelectedSource = () => {
    const bundle=sourceCollection.find(b=>sourceRaceKey(b)===sourceSelection);
    if(!bundle)return;
    if(horses.length&&!window.confirm("入力中の内容を選択したレースに切り替えます。未保存の編集は失われます。続けますか？"))return;
    applySourceBundle(bundle);
  };

  // 予想画面の階層タブからレースを開く（開き方は既存の選択式ピッカー・保存レース読込にそのまま合わせる）。
  const openPredNavRace = (entry:any) => {
    if(!entry||entry.isCurrent)return;
    if(entry.bundle){
      if(horses.length&&!window.confirm("入力中の内容を選択したレースに切り替えます。未保存の編集は失われます。続けますか？"))return;
      setSourceSelection(sourceRaceKey(entry.bundle));
      applySourceBundle(entry.bundle);
    }else if(entry.saved){
      loadSavedRace(entry.saved,false);
    }
  };
  const openPredNavTrack = (t:string) => {
    setPredNavTrack(t);
    if(!predNav||t===track)return;
    const races=predNav.byTrack.get(t);
    if(!races)return;
    const first=[...races.values()].sort((a,b)=>Number(a.number)-Number(b.number))[0];
    if(first)openPredNavRace(first);
  };

  const addHorse = () => setHorses((h) => [...h, { ...emptyHorse(), umaban: h.length + 1 }]);
  const removeHorse = (id) => setHorses((h) => h.filter((x) => x.id !== id));
  const updateHorse = (id, field, value) =>
    setHorses((h) => h.map((x) => (x.id === id ? { ...x, [field]: value } : x)));

  const autoCompleteCurrentHorses = () => {
    setHorses((prev) => prev.map((h) => autoCompleteHorseFactors(h, { track, surface, distance, raceClass })));
    flash("不足項目を中立値で自動補完しました（実データがある項目は保持）");
  };
  const clearAll = () => {
    if (confirm("全ての出走馬データを削除します。よろしいですか？")) {
      setHorses([]);
      setActiveSavedRaceId(null);
      setResultEntryMode(false);
    }
  };

  // 次レース開始時は「作業中のレース」だけを完全に初期化する。
  // 保存済みレース・学習済みウェイト・学習履歴には一切触れない。
  const startNewRace = (showMessage = true) => {
    setRaceEnvironment(null);
    setRaceName("");setRaceDate("");setRaceNumber("");setScheduledStart("");
    setDistance("");
    setPaceType("M");
    setHorses([]);
    setActiveSavedRaceId(null);
    setResultEntryMode(false);
    setResultOrderInput("");
    setBulkText("");
    setScanText({ race: "", standard: "", recent: "", pace: "", comment: "", training: "", details: "" });
    setBodyWeightText("");
    setExportText("");
    if (showMessage) flash("新しいレースの入力状態に切り替えました（保存履歴・学習データは保持）");
  };

  // ---- 一括貼り付け ----
  // 想定列順(1頭16項目): 馬番,予想印,馬名,全体,スタート,追走,上がり,5走平均,距離,コース,3走,2走,前走,性齢,斤量,騎手
  const COLS = 16;
  const HEADER_TOKENS = new Set(["馬番", "予想印", "馬名", "全体", "スタート", "追走", "上がり", "5走平均", "距離", "コース", "3走", "2走", "前走", "性齢", "斤量", "騎手", "切替", "最高", "近走成績", "5走", "平均", "オッズ", "人気"]);
  const SEXAGE_RE = /^(牡|牝|セ)\d{1,2}$/;
  const UMABAN_RE = /^\d{1,2}$/;
  const WEIGHT_RE = /^\d{2}(\.\d)?$/;

  const runBulkImport = () => {
    // コピー元サイトによって改行・タブ・複数スペースなど区切りが不定になるため、
    // 空白系文字を全て区切りとみなしトークン化する（行単位には依存しない）。
    const tokens = bulkText
      .split(/[\t\n\r\u3000]+|\s{1,}/)
      .map((t) => t.trim())
      .filter((t) => t !== "" && !HEADER_TOKENS.has(t));

    if (tokens.length < 10) {
      flash("解析できるデータが見つかりませんでした");
      return;
    }

    // 「牡4」「牝5」「セ6」等の性齢表記を目印(アンカー)にして、その前後から各項目を組み立てる。
    // 途中に余計な語（見出しや無関係な文章）が紛れ込んでも、固定列区切りと違って
    // 後続の馬まで連鎖的にズレない。性齢の直後は 斤量,騎手 、その後に任意で オッズ,人気 が続く形式にも対応。
    const ODDS_RE = /^\d{1,4}(\.\d)?$/;
    const NINKI_RE = /^\d{1,2}$/;
    const parsed = [];
    const usedAnchors = new Set();
    for (let i = 0; i < tokens.length; i++) {
      if (!SEXAGE_RE.test(tokens[i])) continue;
      if (i < 10 || i + 2 >= tokens.length + 1) continue;
      const idxTokens = tokens.slice(i - 10, i); // best..r1 (10項目)
      const name = tokens[i - 11];
      const mark = tokens[i - 12];
      const umaban = tokens[i - 13];
      const weight = tokens[i + 1];
      const jockey = tokens[i + 2] ?? "";
      if (idxTokens.length !== 10 || !name) continue;
      if (!umaban || !UMABAN_RE.test(umaban)) continue;
      if (!weight || !WEIGHT_RE.test(weight)) continue;
      const [best, start, oikake, agari, avg5, dist, course, r3, r2, r1] = idxTokens;
      // オッズ・人気（任意）: 次の馬のアンカー位置より手前にある場合のみ採用
      const nextUmabanTok = tokens[i + 4];
      let odds = "", ninki = "";
      if (tokens[i + 3] !== undefined && ODDS_RE.test(tokens[i + 3]) && !SEXAGE_RE.test(tokens[i + 3])) {
        odds = tokens[i + 3];
        if (tokens[i + 4] !== undefined && NINKI_RE.test(tokens[i + 4])) {
          ninki = tokens[i + 4];
        }
      }
      parsed.push({
        ...emptyHorse(),
        umaban,
        mark: mark && mark !== "--" && mark !== "ー" ? mark : "",
        name,
        best, start, oikake, agari, avg5, dist, course, r3, r2, r1,
        sex: tokens[i],
        weight,
        jockey,
        odds,
        ninki,
      });
      usedAnchors.add(i);
    }

    // アンカー方式で何も拾えなかった場合は、フォールバックとして16個ずつの固定区切りを試す
    if (parsed.length === 0) {
      for (let i = 0; i + COLS <= tokens.length; i += COLS) {
        const chunk = tokens.slice(i, i + COLS);
        const [umaban, mark, name, best, start, oikake, agari, avg5, dist, course, r3, r2, r1, sex, weight, jockey] = chunk;
        parsed.push({
          ...emptyHorse(),
          umaban: umaban ?? "",
          mark: mark && mark !== "--" && mark !== "ー" ? mark : "",
          name: name ?? "",
          best, start, oikake, agari, avg5, dist, course, r3, r2, r1,
          sex: sex ?? "",
          weight: weight ?? "",
          jockey: jockey ?? "",
        });
      }
    }

    if (parsed.length === 0) {
      flash("解析できる行がありませんでした。列の並び順を確認してください");
      return;
    }
    // 馬番の重複や桁崩れがないか軽くチェックして順に並べる
    parsed.sort((a, b) => Number(a.umaban || 0) - Number(b.umaban || 0));
    if(parsed.some(h=>[h.best,h.start,h.oikake,h.agari,h.avg5,h.dist,h.course,h.r3,h.r2,h.r1].some(v=>num(v)===null && v && !/^(?:-|--|未)$/.test(String(v))))){flash("指数欄に文字混入があります。列順を確認してください（反映中止）");return;}
    setHorses(parsed.map((h) => autoCompleteHorseFactors(h, { track, surface, distance, raceClass })));
    setBulkText("");
    setImportOpen(false);
    flash(`${parsed.length}頭を取り込みました`);
  };

  // ---- テキスト一括入力 ----
  const SCAN_TYPES = [
    ["race", "出馬表", "馬番・馬名・性齢・斤量・騎手・オッズ・人気"],
    ["pace", "AI展開予測", "ペース・推定タイム・前後半3F"],
    ["details", "出馬表（詳細）", "脚質・近5走通過順・距離/コース/道悪実績・馬体増減・騎手コンビ・休養・パドック"],
    ["standard", "タイム指数（標準）", "全体・スタート・追走・上がり・5走平均"],
    ["recent", "タイム指数（近5走）", "過去最高・前走・3走・2走"],
    ["training", "調教評価", "馬番・馬名・短評・矢印・追い切り時計を含む調教全文"],
    ["comment", "厩舎コメント", "状態・距離短縮・適性コメント"],
  ];

  const selectScanFile = (type, file) => {
    if (!file) return;
    setScanFiles((v) => ({ ...v, [type]: file }));
    const url = URL.createObjectURL(file);
    setScanPreview((v) => ({ ...v, [type]: url }));
  };

  const loadTesseract = async () => {
    if (window.Tesseract) return window.Tesseract;
    await new Promise((resolve, reject) => {
      const old = document.querySelector('script[data-jra-ocr="1"]');
      if (old) {
        old.addEventListener("load", resolve, { once: true });
        old.addEventListener("error", reject, { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      script.async = true;
      script.dataset.jraOcr = "1";
      script.onload = resolve;
      script.onerror = () => reject(new Error("OCRライブラリを読み込めませんでした"));
      document.head.appendChild(script);
    });
    return window.Tesseract;
  };

  const normalizeOcr = (text) => String(text || "")
    .replace(/[｜|]/g, " ")
    .replace(/[‐‑–—]/g, "-")
    .replace(/\r/g, "")
    .replace(/[ ]{2,}/g, " ");

  const findHorse = (name, list) => {
    const clean = String(name || "").replace(/[\s・･]/g, "");
    if (!clean) return null;
    return list.find((h) => {
      const hn = String(h.name || "").replace(/[\s・･]/g, "");
      return hn && (hn === clean || hn.includes(clean) || clean.includes(hn));
    }) || null;
  };

  const isValidParsedHorseName = (value) => {
    const v = String(value || "").trim();
    if (!v || ["--", "ー", "取消", "除外", "中止", "馬名"].includes(v)) return false;
    if (/^(?:取消|除外|中止|人気|オッズ|単勝)$/.test(v)) return false;
    return /^[ァ-ヶー一-龠A-Za-z0-9・･ー]{2,30}$/.test(v);
  };

  const parseRaceText = (text, baseList) => {
    const lines = String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((x) => x.replace(/[\t\u3000]+/g, " ").replace(/ {2,}/g, " ").trim())
      .filter(Boolean);
    const list = baseList.map((h) => ({ ...h }));

    const isHorseNumber = (line) => /^\d{1,2}$/.test(line) && Number(line) >= 1 && Number(line) <= 18;
    const isHorseName = (line) => isValidParsedHorseName(line)
      && !/(人気|データベース|芝|ダート|良|稍|重|不良)/.test(line);

    for (let i = 0; i < lines.length; i += 1) {
      if (!isHorseNumber(lines[i])) continue;
      const umaban = lines[i];
      // JRA-VAN系コピーでは「馬番 → --（予想印）→ 馬名」の順になる。
      // 予想印が無い旧形式も同時に許容する。
      let cursor = i + 1;
      if (/^(?:--|◎|○|▲|△|☆|×)$/.test(lines[cursor] || "")) cursor += 1;
      const nameLine = lines[cursor] || "";
      if (!isHorseName(nameLine)) continue;

      const name = nameLine;
      const info = lines[cursor + 1] || "";
      const oddsLine = lines[cursor + 2] || "";
      const bodyLine = lines[cursor + 3] || "";
      const changeLine = lines[cursor + 4] || "";

      let h = list.find((x) => String(x.umaban) === umaban) || findHorse(name, list);
      if (!h) { h = { ...emptyHorse(), umaban, name }; list.push(h); }
      h.umaban = umaban;
      h.name = name;

      const sex = info.match(/(牡|牝|セ)\s*(\d{1,2})/);
      if (sex) h.sex = `${sex[1]}${sex[2]}`;

      const weight = info.match(/([45]\d(?:\.\d)?)\s*$/);
      if (weight) h.weight = weight[1];

      const dbMarker = "のデータベース";
      const dbPos = info.indexOf(dbMarker);
      const jockeyPart = (dbPos >= 0 ? info.slice(dbPos + dbMarker.length) : info)
        .replace(/^(?:牡|牝|セ)\d+\s*/, "")
        .replace(/([45]\d(?:\.\d)?)\s*$/, "")
        .trim();
      if (jockeyPart) h.jockey = jockeyPart.replace(/^[☆◇▲△★]/, "").trim();

      const oddsPop = `${oddsLine} ${bodyLine}`.match(/(\d{1,3}(?:\.\d+)?)\s+(\d{1,2})人気/);
      if (oddsPop) { h.odds = oddsPop[1]; h.ninki = oddsPop[2]; }
      else {
        const odds = oddsLine.match(/^\d{1,3}(?:\.\d+)?$/);
        const pop = oddsLine.match(/(\d{1,2})人気/) || bodyLine.match(/(\d{1,2})人気/);
        if (odds) h.odds = odds[0];
        if (pop) h.ninki = pop[1];
      }

      // 「524(+4)」「524kg(+4)」「馬体重 524(+4)」などを許容し、保存するのは増減値だけ。
      const bodyText = `${info} ${oddsLine} ${bodyLine} ${changeLine}`;
      const bodyChangeMatch = bodyText.match(/(?:馬体重\s*)?\d{3}\s*(?:kg)?\s*\(\s*([+\-]?\d+)\s*\)/i);
      const signedChange = bodyChangeMatch?.[1];
      if (signedChange !== undefined) h.bodyChange = Number(signedChange) > 0 ? `+${Number(signedChange)}` : String(Number(signedChange));
      else {
        const standaloneChange = bodyText.match(/(?:馬体重|増減)[^+\-0-9]*([+\-]\d{1,2})/);
        if (standaloneChange) h.bodyChange = standaloneChange[1];
      }
    }
    return list.sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99)).map((h)=>autoCompleteHorseFactors(h, { track, surface, distance, raceClass }));
  };


  const performanceFitScore = (wins:number, seconds:number, thirds:number, others:number) => {
    const total = wins + seconds + thirds + others;
    if (!total) return 50;
    // 小標本を50へ縮めた実績指数。1戦だけの1着などを過大評価しない。
    const weighted = wins + seconds * 0.66 + thirds * 0.40;
    const raw = weighted / total;
    const shrink = total / (total + 5);
    return Math.round(clamp(50 + (raw - 0.25) * 42 * shrink, 35, 72));
  };

  const parseDetailRaceText = (text, baseList) => {
    const lines = String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((x) => x.replace(/[\t\u3000]+/g, " ").replace(/ {2,}/g, " ").trim())
      .filter(Boolean);
    const list = baseList.map((h)=>({ ...h }));

    const headers:any[] = [];
    for (let i=0;i<lines.length-2;i++) {
      if (!/^\d{1,2}$/.test(lines[i])) continue;
      const n = Number(lines[i]);
      const name = lines[i+1] || "";
      if (n < 1 || n > 18 || !isValidParsedHorseName(name) || /^\d/.test(name)) continue;
      const dbLine = /^(?:--|◎|○|▲|△|☆|×)$/.test(lines[i+2] || "") ? (lines[i+3] || "") : (lines[i+2] || "");
      if (dbLine.includes(`${name}のデータベース`)) headers.push({ i, umaban:String(n), name });
    }
    if (!headers.length) return list.map((h)=>autoCompleteHorseFactors(h, { track, surface, distance, raceClass }));

    const surfShort = surface === "芝" ? "芝" : "ダ";
    const currentDist = String(distance || "").replace(/\D/g, "");
    const currentGoing = String(going || "");

    const statsScoreFromLine = (block:string[], re:RegExp) => {
      const line = block.find((x)=>re.test(x));
      if (!line) return null;
      const nums = line.match(/(?:^|\s)(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/);
      if (!nums) return null;
      return performanceFitScore(Number(nums[1]),Number(nums[2]),Number(nums[3]),Number(nums[4]));
    };

    headers.forEach((head, idx)=>{
      const end = idx+1 < headers.length ? headers[idx+1].i : lines.length;
      const block = lines.slice(head.i, end);
      let h = list.find((x)=>String(x.umaban)===head.umaban) || findHorse(head.name, list);
      if (!h) { h = { ...emptyHorse(), umaban:head.umaban, name:head.name }; list.push(h); }
      h.umaban = head.umaban; h.name = head.name; h.detailImported = true;

      // 「差中1週」「先中2週」「逃中7週」から公式表示の脚質を最優先で採用。
      const styleLine = block.find((x)=>/^(逃|先|差|追)中\d+週$/.test(x));
      if (styleLine) {
        const m = styleLine.match(/^(逃|先|差|追)中(\d+)週$/);
        if (m) { h.runningStyle=m[1]; h.styleSource="詳細出馬表"; h.restWeeks=m[2]; }
      }

      // 馬体重と増減。
      const bodyLine = block.find((x)=>/^\d{3}kg\s*\([+\-]?\d+\)$/.test(x));
      if (bodyLine) {
        const m = bodyLine.match(/^\d{3}kg\s*\(([+\-]?\d+)\)$/);
        if (m) h.bodyChange = Number(m[1]) > 0 ? `+${Number(m[1])}` : String(Number(m[1]));
      }

      // オッズ・人気。
      const opLine = block.find((x)=>/^\d+(?:\.\d+)?\s*\(\d+人気\)$/.test(x));
      if (opLine) {
        const m=opLine.match(/^(\d+(?:\.\d+)?)\s*\((\d+)人気\)$/);
        if (m) { h.odds=m[1]; h.ninki=m[2]; }
      }

      // 性齢、斤量、現在騎手。
      const sexLine = block.find((x)=>/^(牡|牝|セ)\d+/.test(x));
      if (sexLine) { const m=sexLine.match(/^(牡|牝|セ)(\d+)/); if(m) h.sex=`${m[1]}${m[2]}`; }
      const weightIdx = block.findIndex((x)=>/^[☆◇▲△★]?\d{2}(?:\.\d)$/.test(x));
      if (weightIdx >= 0) {
        h.weight = block[weightIdx].replace(/^[☆◇▲△★]/, "");
        const jCandidates = [block[weightIdx-1] || "", block[weightIdx-2] || "", block[weightIdx-3] || ""];
        const j = jCandidates.find((x)=>x && !/初騎乗|\d+-\d+-\d+-\d+/.test(x) && !/^(牡|牝|セ)\d+/.test(x)) || "";
        if (j) h.jockey = j.replace(/^替/, "").replace(/^[☆◇▲△★]/, "");
        const combo = jCandidates.find((x)=>/\d+-\d+-\d+-\d+/.test(x)) || "";
        const cm = combo.match(/(\d+)-(\d+)-(\d+)-(\d+)/);
        if (cm) h.jockeyIndex = String(performanceFitScore(+cm[1],+cm[2],+cm[3],+cm[4]));
      }

      // パドック評価 A/B/C と短評。評価なしなら中立のまま。
      const gradeIdx = block.findIndex((x)=>/^[ABC]$/.test(x));
      if (gradeIdx >= 0) {
        h.paddockGrade = block[gradeIdx];
        const note = block[gradeIdx+1] || "";
        if (note && !/^(牡|牝|セ)\d+/.test(note)) h.paddockNote = note;
        const baseCond = block[gradeIdx] === "A" ? 62 : block[gradeIdx] === "B" ? 56 : 50;
        h.condition = String(Math.max(num(h.condition) ?? 50, baseCond));
      }

      // 現条件の実績を距離・コース・道悪指数へ。小標本は50へ縮小。
      if (currentDist) {
        const distRe = new RegExp(`^全場${surfShort}${currentDist}m\\s+`);
        const sc = statsScoreFromLine(block, distRe);
        if (sc !== null) h.detailDistanceFit = String(sc);
        const courseRe = new RegExp(`^${track}${surfShort}${currentDist}m\\s+`);
        const cc = statsScoreFromLine(block, courseRe);
        if (cc !== null) h.detailCourseFit = String(cc);
      }
      if (surface === "ダート" && /稍重|重|不良/.test(currentGoing)) {
        const gc = statsScoreFromLine(block, /^重不ダ\s+/);
        if (gc !== null) { h.detailGroundFit = String(gc); h.groundFit = String(gc); }
      }

      // 近走の芝/ダートを取得し、芝⇔ダート替わりを自動判定。障害は対象外。
      // 詳細出馬表の近走レース行だけを使い、集計行は除外する。
      const recentSurfaces:string[] = [];
      for (const line of block) {
        if (/^(?:全場|重不ダ)/.test(line)) continue;
        const compact = line.replace(/\s+/g, "");
        // 競馬場名を伴う近走行を優先し、集計値の芝/ダ表記を誤検出しにくくする。
        const sm = compact.match(/(?:札幌|函館|福島|新潟|東京|中山|中京|京都|阪神|小倉)(芝|ダ(?:ート)?)\d{3,4}m?/);
        if (sm) recentSurfaces.push(sm[1] === "芝" ? "芝" : "ダート");
        if (recentSurfaces.length >= 5) break;
      }
      h.recentSurfaces = recentSurfaces;
      h.surfaceSwitch = "";
      h.surfaceRunNo = 0;
      if (recentSurfaces.length) {
        const currentSurface = surface === "芝" ? "芝" : "ダート";
        const otherSurface = currentSurface === "芝" ? "ダート" : "芝";
        if (recentSurfaces[0] === otherSurface) {
          h.surfaceSwitch = `${otherSurface}→${currentSurface}`;
          h.surfaceRunNo = 1;
        } else if (recentSurfaces[0] === currentSurface) {
          const firstOther = recentSurfaces.findIndex((x)=>x===otherSurface);
          if (firstOther === 1 || firstOther === 2) {
            h.surfaceSwitch = `${otherSurface}→${currentSurface}`;
            h.surfaceRunNo = firstOther + 1;
          }
        }
      }

      // 近5走の通過順位から補助脚質を作る。公式脚質が無い時だけ採用。
      const positions:number[] = [];
      for (const line of block) {
        const ms = [...line.matchAll(/(?:^|\s|-)(\d{1,2})(?=\s|$)/g)].map((m)=>Number(m[1]));
        // 4角相当として「前/出」直後の並びや、2〜4個の通過順の末尾を利用。
        if ((/^(?:出|不)?\s*-/.test(line) || /^\d{1,2}(?:\s+\d{1,2}){1,3}$/.test(line)) && ms.length) {
          const v=ms[ms.length-1]; if (v>=1 && v<=18) positions.push(v);
        }
      }
      if (positions.length) {
        const recent = positions.slice(0,5);
        const avg = recent.reduce((a,b)=>a+b,0)/recent.length;
        h.cornerAvg = avg.toFixed(1);
        if (!styleLine) {
          h.runningStyle = avg <= 2.2 ? "逃" : avg <= 5.0 ? "先" : avg <= 10.0 ? "差" : "追";
          h.styleSource = "近走通過順";
        }
      }
    });

    return list.sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99))
      .map((h)=>autoCompleteHorseFactors(h, { track, surface, distance, raceClass }));
  };

  const parseIndexText = (text, baseList, recentMode = false) => {
    const lines = String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((x) => x.replace(/[\t\u3000]+/g, " ").replace(/ {2,}/g, " ").trim())
      .filter(Boolean);
    const list = baseList.map((h) => ({ ...h }));
    const isNumberLine = (line) => /^\d{1,2}$/.test(line) && Number(line) >= 1 && Number(line) <= 18;

    if (!recentMode) {
      // 形式: 馬番(単独行) / 馬名 全体 ST 追走 上がり 5走平均 距離 コース 3走 2走 前走 性齢 斤量 騎手 オッズ 人気
      for (let i = 0; i < lines.length - 1; i += 1) {
        if (!isNumberLine(lines[i])) continue;
        const umaban = lines[i];
        let rowIdx = i + 1;
        if (/^(?:--|◎|○|▲|△|☆|×)$/.test(lines[rowIdx] || "")) rowIdx += 1;
        const cols = (lines[rowIdx] || "").split(/\s+/);
        if (cols.length < 8) continue;
        const name = cols[0];
        const sexIdx = cols.findIndex((v, idx) => idx > 1 && /^(牡|牝|セ)\d{1,2}$/.test(v));
        if (sexIdx < 5) continue;
        const values = cols.slice(1, sexIdx);
        if(values.length!==10 || values.some(v=>num(v)===null && !/^(?:-|--|未)$/.test(v))){
          throw new Error(`馬番${umaban}の指数列が不正です。10列の対応を確認して再入力してください`);
        }
        let h = list.find((x) => String(x.umaban) === umaban) || findHorse(name, list);
        if (!h) { h = { ...emptyHorse(), umaban, name }; list.push(h); }
        h.umaban = umaban;
        if (isValidParsedHorseName(name)) h.name = name;
        const clean = (v) => String(v ?? "").replace(/\*/g, "");
        [h.best,h.start,h.oikake,h.agari,h.avg5,h.dist,h.course,h.r3,h.r2,h.r1] = Array.from({length:10},(_,k)=>clean(values[k] ?? ""));
        h.sex = cols[sexIdx] || h.sex;
        h.weight = cols[sexIdx + 1] || h.weight;
        h.jockey = String(cols[sexIdx + 2] || h.jockey || "").replace(/^[☆◇▲△★]/, "");
        h.odds = cols[sexIdx + 3] || h.odds;
        h.ninki = cols[sexIdx + 4] || h.ninki;
      }
      return list.sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99)).map((h)=>autoCompleteHorseFactors(h, { track, surface, distance, raceClass }));
    }

    // 近5走は各馬ブロック末尾の「4指数 オッズ 人気」を使用する。
    for (let i = 0; i < lines.length; i += 1) {
      if (!isNumberLine(lines[i])) continue;
      const umaban = lines[i];
      let nameIdx = i + 1;
      if (/^(?:--|◎|○|▲|△|☆|×)$/.test(lines[nameIdx] || "")) nameIdx += 1;
      const name = lines[nameIdx] || "";
      if (!isValidParsedHorseName(name) || /^\d/.test(name)) continue;
      let end = lines.length;
      for (let j = nameIdx + 1; j < lines.length; j += 1) {
        if (!isNumberLine(lines[j])) continue;
        let ni = j + 1;
        if (/^(?:--|◎|○|▲|△|☆|×)$/.test(lines[ni] || "")) ni += 1;
        if (ni < lines.length && isValidParsedHorseName(lines[ni]) && !/^\d/.test(lines[ni])) { end = j; break; }
      }
      const block = lines.slice(nameIdx + 1, end);
      const summary = [...block].reverse().find((line) => {
        const parts = line.split(/\s+/);
        return parts.length >= 6 && parts.slice(0,4).every((v)=>/^\d{1,3}(?:\.\d+)?\*?$/.test(v));
      });
      if (!summary) continue;
      const parts = summary.split(/\s+/);
      let h = list.find((x) => String(x.umaban) === umaban) || findHorse(name, list);
      if (!h) { h = { ...emptyHorse(), umaban, name }; list.push(h); }
      h.umaban = umaban;
      if (isValidParsedHorseName(name)) h.name = name;
      const vals = parts.slice(0,4).map((v)=>v.replace(/\*/g, ""));
      h.avg5 = vals[0] || h.avg5;
      h.r3 = vals[1] || h.r3;
      h.r2 = vals[2] || h.r2;
      h.r1 = vals[3] || h.r1;
      if (parts[4]) h.odds = parts[4];
      if (parts[5]) h.ninki = parts[5];
      i = end - 1;
    }
    return list.sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99)).map((h)=>autoCompleteHorseFactors(h, { track, surface, distance, raceClass }));
  };

  const commentScore = (comment) => {
    let score = 50;
    const plusStrong = ["抜群", "絶好", "大幅良化", "上積み十分", "好気配", "期待", "勝ち負け", "自信"];
    const plus = ["良化", "前進", "上向", "順調", "問題ない", "合いそう", "対応", "楽しみ", "適性"];
    const minusStrong = ["厳しい", "不安", "物足りない", "状態一息", "良化途上", "使ってから"];
    const minus = ["課題", "遅れ", "モタれる", "半信半疑", "どこまで", "割引", "重い"];
    plusStrong.forEach((w)=>{ if(comment.includes(w)) score += 7; });
    plus.forEach((w)=>{ if(comment.includes(w)) score += 3; });
    minusStrong.forEach((w)=>{ if(comment.includes(w)) score -= 7; });
    minus.forEach((w)=>{ if(comment.includes(w)) score -= 3; });
    return clamp(score, 25, 80);
  };

  const parseCommentText = (text, baseList) => {
    const lines = String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((x)=>x.replace(/[\t\u3000]+/g," ").replace(/ {2,}/g," ").trim())
      .filter(Boolean);
    const list = baseList.map((h)=>({ ...h }));
    const headerRe = /^(\d{1,2})\s+([ァ-ヶー一-龠A-Za-z0-9・･ー]{2,30})$/;
    for (let i=0;i<lines.length;i++) {
      const m = lines[i].match(headerRe);
      if (!m) continue;
      const h = list.find((x)=>String(x.umaban)===m[1]) || findHorse(m[2], list);
      if (!h) continue;
      const chunks = [];
      for (let j=i+1;j<lines.length;j++) {
        if (headerRe.test(lines[j])) break;
        if (/^\d{1,2}$/.test(lines[j])) continue; // 枠番だけの行
        chunks.push(lines[j]);
      }
      h.comment = chunks.join(" ").replace(/^[◎○▲△×]\s*/, "");
      h.commentSource="manual";h.commentSourceStatus="available";h.commentSourceMark="";h.commentRaw="";
      h.condition = String(commentScore(h.comment));
      if (/距離短縮.*(?:期待|合う|プラス)|短縮.*好材料/.test(h.comment)) h.classFit = String(Math.max(num(h.classFit)||50, 56));
      if (/芝.*(?:合う|問題ない)|ダート.*(?:合う|問題ない)/.test(h.comment)) h.groundFit = String(Math.max(num(h.groundFit)||50, 56));
    }
    return list.map((h)=>autoCompleteHorseFactors(h, { track, surface, distance, raceClass }));
  };


  const parseTrainingText = (text, baseList) => {
    const rawLines = String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.replace(/[\t\u3000]+/g, " ").replace(/ {2,}/g, " ").trim())
      .filter(Boolean);
    const list = baseList.map((h)=>({ ...h }));

    // 競馬ブック等の「馬番 馬名 短評 矢印」を各馬ブロックの先頭として扱う。
    // 直前に枠番だけの行（例: 8）があっても無視し、馬番付きの見出し行から次の見出し直前までを1頭分にまとめる。
    const headerRe = /^(\d{1,2})\s+([ァ-ヶー一-龠A-Za-z0-9・･]+)\s+(.+?)\s*([↗↘→↑↓])$/;
    const blocks = [];
    let current = null;
    for (const line of rawLines) {
      const m = line.match(headerRe);
      if (m && Number(m[1]) >= 1 && Number(m[1]) <= 18) {
        if (current) blocks.push(current);
        current = { umaban: m[1], name: m[2], summary: m[3], arrow: m[4], lines: [] };
        continue;
      }
      if (current) current.lines.push(line);
    }
    if (current) blocks.push(current);

    const scoreBlock = (block) => {
      const latest = block.lines.slice(-7).join(" ");
      const all = `${block.summary} ${latest}`;
      let score = 0;

      if (/[↗↑]/.test(block.arrow)) score += 2;
      if (/[↘↓]/.test(block.arrow)) score -= 2;

      const strongPositive = [
        /抜群/, /絶好/, /好気配/, /力強い/, /鋭い/, /迫力/, /文句なし/, /申し分なし/,
        /伸び良好/, /動き良好/, /時計優秀/, /好時計/
      ];
      const positive = [
        /良化/, /上向き/, /順調/, /動く/, /軽快/, /余力十分/, /反応良/, /脚捌き良/,
        /仕上がり良/, /気配上々/, /馬なり余力/
      ];
      const negative = [
        /モタれ/, /前向きさに欠け/, /上昇味薄い/, /物足りない/, /重い/, /反応鈍/,
        /伸び欠く/, /気配平凡/, /一息/, /遅れ/, /バテ/, /低調/
      ];
      const strongNegative = [
        /大きく遅れ/, /一杯.*遅れ/, /動き重い/, /精彩欠く/, /状態ひと息/, /不振/
      ];

      for (const re of strongPositive) if (re.test(all)) score += 3;
      for (const re of positive) if (re.test(all)) score += 1;
      for (const re of negative) if (re.test(all)) score -= 2;
      for (const re of strongNegative) if (re.test(all)) score -= 2;

      // 「連闘のため中間軽め」「攻め軽め」は悪化扱いにせず、評価の上振れだけ抑える。
      if (/連闘.*中間軽め|攻め軽め/.test(block.summary)) score = Math.min(score, 1);

      // 時計・追い方・併せ内容を100点へ反映
      const times = [...all.matchAll(/(?:^|\s)(1[01]\.\d|12\.\d|13\.\d|14\.\d)(?=\s|$|［)/g)].map((m)=>Number(m[1]));
      const lastF = times.length ? Math.min(...times) : null;
      if (lastF !== null) {
        if (lastF <= 11.3) score += 4;
        else if (lastF <= 11.8) score += 3;
        else if (lastF <= 12.3) score += 2;
        else if (lastF >= 13.5) score -= 2;
      }
      if (/先着/.test(all)) score += 2;
      if (/同入/.test(all)) score += 1;
      if (/遅れ/.test(all)) score -= 3;
      if (/馬なり余力/.test(all)) score += 1;
      if (/一杯に追う|叩き一杯/.test(all) && lastF !== null && lastF >= 13.0) score -= 2;

      const numeric = Math.round(clamp(70 + score * 4, 30, 97));
      const grade = numeric >= 88 ? "S" : numeric >= 78 ? "A" : numeric >= 65 ? "B" : numeric >= 50 ? "C" : "D";
      return { grade, numeric };
    };

    let applied = 0;
    for (const block of blocks) {
      const horse = list.find((h)=>String(h.umaban)===block.umaban) || findHorse(block.name, list);
      if (!horse) continue;
      const evaluated = scoreBlock(block);
      horse.training = evaluated.grade;
      horse.trainingScore = String(evaluated.numeric);
      horse.trainingSource="manual";horse.trainingSourceStatus="available";horse.trainingSourceGrade="";
      horse.trainingNote = `${block.summary}${block.arrow ? ` ${block.arrow}` : ""}`.trim();
      applied += 1;
    }

    // 従来の「馬番 馬名 A」「◎/○/▲/△/×」形式も引き続き対応。
    if (applied === 0) {
      const normalizeGrade = (raw) => {
        const value = String(raw || "").trim().toUpperCase();
        if (["S","A","B","C","D"].includes(value)) return value;
        if (["◎","抜群","絶好","非常に良い"].some((x)=>value.includes(x))) return "S";
        if (["○","良好","好調","上々","動き良い"].some((x)=>value.includes(x))) return "A";
        if (["▲","順調","まずまず","平行線","普通"].some((x)=>value.includes(x))) return "B";
        if (["△","一息","やや重い","物足りない"].some((x)=>value.includes(x))) return "C";
        if (["×","不振","重い","遅れ","低調"].some((x)=>value.includes(x))) return "D";
        return "";
      };
      for (const line of rawLines) {
        const gradeMatch = line.match(/(?:^|[\s:：,、|｜])([SABCD])(?:$|[\s:：,、|｜])/i)
          || line.match(/(◎|○|▲|△|×|抜群|絶好|非常に良い|良好|好調|上々|動き良い|順調|まずまず|平行線|普通|一息|やや重い|物足りない|不振|重い|遅れ|低調)/);
        const grade = normalizeGrade(gradeMatch?.[1]);
        if (!grade) continue;
        const numberMatch = line.match(/^\s*(\d{1,2})(?:\s|番|枠)/);
        let horse = numberMatch ? list.find((h)=>String(h.umaban)===numberMatch[1]) : null;
        if (!horse) {
          const nameCandidates = line.match(/[ァ-ヶー一-龠A-Za-z0-9・･]{2,24}/g) || [];
          for (const candidate of nameCandidates) {
            if (["S","A","B","C","D"].includes(candidate.toUpperCase())) continue;
            horse = findHorse(candidate, list);
            if (horse) break;
          }
        }
        if (horse) { horse.trainingSource="manual";horse.trainingSourceStatus="available";horse.trainingSourceGrade="";horse.training = grade; horse.trainingScore = String(GRADE_TO_TRAINING_100[grade] ?? 70); }
      }
    }
    return list.map((h)=>autoCompleteHorseFactors(h, { track, surface, distance, raceClass }));
  };

  const parsePaceText = (text) => {
    const t = normalizeOcr(text);
    const m = t.match(/(?:ペース|予測)\s*[:：]?\s*([SMH])/i) || t.match(/\n\s*([SMH])\s*\n/);
    if (m) setPaceType(m[1].toUpperCase());
    const course = t.match(new RegExp(`(${JRA_TRACKS.join("|")})\s*(\d{3,4})m?\s*(芝|ダート|ダ)`));
    if (course) { setTrack(course[1]); setDistance(course[2]); setSurface(course[3]==="芝"?"芝":"ダート"); }
  };

  const fileToImage = async (file) => {
    const original = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("画像を読み込めませんでした"));
      reader.readAsDataURL(file);
    });
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error("画像を開けませんでした"));
      node.src = original;
    });
  };

  const preprocessImage = async (file, mode = "table") => {
    const img = await fileToImage(file);
    const targetWidth = mode === "table" ? 2400 : 2000;
    const scale = Math.max(1, Math.min(3, targetWidth / img.width));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("画像処理を開始できませんでした");
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = image.data;
    for (let i = 0; i < d.length; i += 4) {
      const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      let value;
      if (mode === "table") {
        value = gray < 205 ? Math.max(0, (gray - 115) * 1.85) : 255;
      } else {
        value = gray < 225 ? Math.max(0, (gray - 95) * 1.55) : 255;
      }
      d[i] = d[i + 1] = d[i + 2] = value;
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  };


  const cropCanvas = (img, x, y, w, h, scale = 2.2) => {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("画像を切り出せませんでした");
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, x, y, w, h, 0, 0, canvas.width, canvas.height);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < data.data.length; i += 4) {
      const r=data.data[i], g=data.data[i+1], b=data.data[i+2];
      const gray = 0.299*r + 0.587*g + 0.114*b;
      const v = gray < 218 ? Math.max(0, (gray - 95) * 1.72) : 255;
      data.data[i]=data.data[i+1]=data.data[i+2]=v;
    }
    ctx.putImageData(data,0,0);
    return canvas;
  };

  const bestHorseName = (text) => {
    const stop = new Set(["出馬表","タイム指数","近走成績","単勝オッズ","人気","騎手","斤量","馬名","全体","スタート","追走","上がり","コメント","厩舎"]);
    const normalized = normalizeOcr(text)
      .replace(/[○◎△▲☆◇□■●]/g, " ")
      .replace(/\d+(?:\.\d+)?/g, " ")
      .replace(/[一-龠]{1,4}(?:師|騎手|調教師)/g, " ");
    const words = normalized.match(/[ァ-ヶー]{4,20}/g) || [];
    const badFragments = ["サンクス", "ソングス", "グツグツ"];
    return words
      .map((x)=>x.replace(/^[ー]+|[ー]+$/g,""))
      .filter((x)=>x.length>=4 && !stop.has(x) && !badFragments.includes(x))
      .sort((a,b)=>b.length-a.length)[0] || "";
  };

  const rowLayout = (type, img) => {
    const h=img.height, w=img.width;
    if (type === "race") return { x:0.01*w, y:0.278*h, width:0.98*w, height:0.708*h };
    if (type === "standard") return { x:0.01*w, y:0.294*h, width:0.98*w, height:0.696*h };
    if (type === "recent") return { x:0.01*w, y:0.294*h, width:0.98*w, height:0.696*h };
    return { x:0, y:0, width:w, height:h };
  };

  const nameColumnLayout = (type, img) => {
    const w=img.width;
    // 対応画面ごとの「馬名列」だけを切り出す。騎手・斤量・コメントは混ぜない。
    if (type === "race") return { x:0.17*w, width:0.48*w };
    if (type === "standard") return { x:0.075*w, width:0.255*w };
    if (type === "recent") return { x:0.09*w, width:0.23*w };
    return { x:0, width:0 };
  };


  const normalizeHorseNameCandidate = (value) => String(value || "")
    .replace(/[\s・･]/g, "")
    .replace(/[○◎△▲☆◇□■●◯]/g, "")
    .replace(/[0-9０-９A-Za-z]/g, "")
    .replace(/^[ー]+|[ー]+$/g, "");

  const isLikelyHorseName = (value) => {
    const name = normalizeHorseNameCandidate(value);
    if (!/^[ァ-ヶー]{4,22}$/.test(name)) return false;
    const stop = ["タイム指数","スタート","オイカケ","追走指数","アガリ指数","近走成績","タンショウオッズ","コメント","データ分析"];
    return !stop.some((word)=>name.includes(word));
  };

  const recognizeNameColumn = async (Tesseract, img, type, progressBase, progressSpan) => {
    const layout = rowLayout(type, img);
    const col = nameColumnLayout(type, img);
    if (!col.width) return {};
    const tableTop = layout.y;
    const tableHeight = layout.height;
    const nameCanvas = cropCanvas(img, col.x, tableTop, col.width, tableHeight, 3.2);
    const variants = [
      { psm:"6", canvas:nameCanvas },
      { psm:"11", canvas:nameCanvas },
    ];
    const votes = {};
    for (let pass=0; pass<variants.length; pass++) {
      const result = await Tesseract.recognize(variants[pass].canvas, "jpn", {
        tessedit_pageseg_mode: variants[pass].psm,
        preserve_interword_spaces:"1",
        logger:(m)=>{ if(m.status==="recognizing text") setScanProgress(Math.round(progressBase + (pass+(m.progress||0))/variants.length*progressSpan)); }
      });
      const words = result?.data?.words || [];
      words.forEach((word)=>{
        const candidate = normalizeHorseNameCandidate(word.text);
        if (!isLikelyHorseName(candidate)) return;
        const cy = ((word.bbox?.y0 || 0) + (word.bbox?.y1 || 0)) / 2;
        const originalY = cy / 3.2;
        const row = Math.max(1, Math.min(18, Math.floor(originalY / (tableHeight / 11)) + 1));
        const conf = Number(word.confidence || word.conf || 0);
        votes[row] ||= [];
        votes[row].push({ candidate, conf });
      });
      // Tesseract may merge words into lines. Keep one katakana block per OCR line as a fallback.
      const lines = normalizeOcr(result?.data?.text || "").split("\n").map(x=>x.trim()).filter(Boolean);
      lines.forEach((line, index)=>{
        const candidates = (line.match(/[ァ-ヶー]{4,22}/g) || []).map(normalizeHorseNameCandidate).filter(isLikelyHorseName);
        if (!candidates.length) return;
        const row = Math.max(1, Math.min(11, index + 1));
        votes[row] ||= [];
        candidates.forEach(candidate=>votes[row].push({candidate, conf:35}));
      });
    }
    const resultMap = {};
    Object.entries(votes).forEach(([row, rawItems])=>{
      const items = rawItems as Array<{candidate:string; conf:number}>;
      const grouped: Record<string, number> = {};
      items.forEach(({candidate,conf})=>{ grouped[candidate]=(grouped[candidate]||0)+Math.max(1,conf); });
      const selected = Object.entries(grouped).sort((a,b)=>b[1]-a[1] || b[0].length-a[0].length)[0]?.[0];
      if (selected) resultMap[row]=selected;
    });
    return resultMap;
  };

  const recognizeHorseRows = async (Tesseract, file, type, baseList, progressBase, progressSpan) => {
    const img = await fileToImage(file);
    const layout = rowLayout(type, img);
    const nameLayout = nameColumnLayout(type, img);
    const list = baseList.length ? baseList.map((h)=>({...h})) : Array.from({length:11},(_,i)=>({...emptyHorse(),umaban:String(i+1)}));
    const rows = 11;
    // Recognize the complete name column first. This preserves vertical position and avoids
    // mixing jockey names or stable comments into the horse-name field.
    const columnNames = type === "race"
      ? await recognizeNameColumn(Tesseract, img, type, progressBase, progressSpan * 0.28)
      : {};
    Object.entries(columnNames).forEach(([row,name])=>{
      const horse = list.find((x)=>String(x.umaban)===String(row));
      if (horse && isLikelyHorseName(name)) horse.name = name;
    });
    const rowH = layout.height / rows;
    for (let i=0;i<rows;i++) {
      setScanLog(`${SCAN_TYPES.find((x)=>x[0]===type)?.[1] || type}：${i+1}番を解析中…`);
      const pad = rowH * 0.06;
      const rowY = layout.y + i*rowH + pad;
      const rowCanvas = cropCanvas(img, layout.x, rowY, layout.width, rowH-pad*2, 2.25);
      const rowResult = await Tesseract.recognize(rowCanvas, "jpn+eng", {
        tessedit_pageseg_mode: "7",
        preserve_interword_spaces: "1",
        logger:(m)=>{ if(m.status==="recognizing text") setScanProgress(Math.round(progressBase + ((i+(m.progress||0)*0.65)/rows)*progressSpan)); }
      });
      const raw = normalizeOcr(rowResult?.data?.text || "").replace(/\n+/g," ").trim();
      let h = list.find((x)=>String(x.umaban)===String(i+1));
      if (!h) { h={...emptyHorse(),umaban:String(i+1)}; list.push(h); }

      // 馬名は専用の狭い列だけを別OCR。既に出馬表で確定済みなら指数画像では上書きしない。
      if (!h.name && nameLayout.width > 0) {
        const nameCanvas = cropCanvas(img, nameLayout.x, rowY, nameLayout.width, rowH-pad*2, 3.0);
        const attempts = [];
        for (const psm of ["7","13"]) {
          const nameResult = await Tesseract.recognize(nameCanvas, "jpn", {
            tessedit_pageseg_mode: psm,
            preserve_interword_spaces: "1",
            logger:(m)=>{ if(m.status==="recognizing text") setScanProgress(Math.round(progressBase + ((i+0.65+(m.progress||0)*0.35)/rows)*progressSpan)); }
          });
          const candidate = bestHorseName(nameResult?.data?.text || "");
          if (isLikelyHorseName(candidate)) attempts.push(candidate);
        }
        const candidate = attempts.sort((a,b)=>b.length-a.length)[0] || "";
        if (candidate) h.name=candidate;
      }

      if (type === "race") {
        const sex=raw.match(/(牡|牝|セ)\s*(\d{1,2})/); if(sex) h.sex=`${sex[1]}${sex[2]}`;
        const oddsPop=raw.match(/(\d{1,3}(?:\.\d)?)\s*(?:倍)?\s*(\d{1,2})\s*人気/);
        if(oddsPop){h.odds=oddsPop[1];h.ninki=oddsPop[2];}
        const weightMatches=[...(raw.matchAll(/(?:^|\s)([45]\d(?:\.\d)?)(?=\s|$)/g))];
        if(weightMatches.length) h.weight=weightMatches[weightMatches.length-1][1];
        const jockey=raw.match(/([一-龠]{2,5}|[ァ-ヶー]{2,8})\s*(?:△|▲|☆|◇)?\s*[45]\d(?:\.\d)?/);
        if(jockey && jockey[1]!==h.name && !/^(牡|牝|人気|馬名)$/.test(jockey[1])) h.jockey=jockey[1];
      } else if (type === "standard") {
        const vals=(raw.match(/(?<![\d.])-?\d{1,3}(?:\.\d)?\*?/g)||[]).map(v=>v.replace("*","")).filter(v=>Number(v)>=20&&Number(v)<=140);
        if(vals.length>=4){h.best=vals[0];h.start=vals[1];h.oikake=vals[2];h.agari=vals[3];}
        if(vals.length>=5) h.avg5=vals[4];
        if(vals.length>=6) h.dist=vals[5];
        if(vals.length>=7) h.course=vals[6];
      } else if (type === "recent") {
        const vals=(raw.match(/(?<![\d.])-?\d{1,3}(?:\.\d)?\*?/g)||[]).map(v=>v.replace("*","")).filter(v=>Number(v)>=20&&Number(v)<=140);
        if(vals.length) h.avg5=vals[0];
        if(vals.length>=4){h.r3=vals[vals.length-3];h.r2=vals[vals.length-2];h.r1=vals[vals.length-1];}
      }
    }
    return list.sort((a,b)=>Number(a.umaban)-Number(b.umaban));
  };

  const assignCommentsByKnownNames = (text, baseList) => {
    const normalized = normalizeOcr(text);
    const list = baseList.map((h)=>({...h}));
    const found = list
      .filter((h)=>h.name && h.name.length>=4)
      .map((h)=>({ h, pos: normalized.indexOf(h.name) }))
      .filter((x)=>x.pos>=0)
      .sort((a,b)=>a.pos-b.pos);
    found.forEach((item, idx)=>{
      const end = idx+1<found.length ? found[idx+1].pos : normalized.length;
      let block = normalized.slice(item.pos + item.h.name.length, end)
        .replace(/^\s*[【\[].*?[】\]]\s*/, "")
        .replace(/^\s*(?:○|◎|△|▲|☆|◇)+\s*/, "")
        .trim();
      if (block.length > 240) block = block.slice(0,240);
      if (block.length>=6) {
        item.h.comment=block;
        item.h.condition=String(commentScore(block));
        if (/距離短縮.*(?:期待|合う|プラス)|短縮.*好材料/.test(block)) item.h.classFit=String(Math.max(num(item.h.classFit)||50,56));
        if (/芝.*(?:合う|問題ない)|ダート.*(?:合う|問題ない)/.test(block)) item.h.groundFit=String(Math.max(num(item.h.groundFit)||50,56));
      }
    });
    return list;
  };

  const combineOcrTexts = (a, b) => {
    const lines = [...normalizeOcr(a).split("\n"), ...normalizeOcr(b).split("\n")]
      .map((x) => x.trim()).filter(Boolean);
    const seen = new Set();
    return lines.filter((line) => {
      const key = line.replace(/\s/g, "");
      if (key.length < 2 || seen.has(key)) return false;
      seen.add(key); return true;
    }).join("\n");
  };

  const recognizeLocal = async (Tesseract, file, index, total, label) => {
    const tableCanvas = await preprocessImage(file, "table");
    const sparseCanvas = await preprocessImage(file, "text");
    const run = async (image, psm, offset, span) => {
      const result = await Tesseract.recognize(image, "jpn+eng", {
        tessedit_pageseg_mode: String(psm),
        preserve_interword_spaces: "1",
        logger: (m) => {
          if (m.status === "recognizing text") {
            const local = offset + (m.progress || 0) * span;
            setScanProgress(Math.round(((index + local) / total) * 100));
          }
        }
      });
      return result?.data?.text || "";
    };
    setScanLog(`${label}を表モードで解析中…`);
    const first = await run(tableCanvas, 6, 0, 0.56);
    setScanLog(`${label}を文字検出モードで再確認中…`);
    const second = await run(sparseCanvas, 11, 0.56, 0.44);
    return combineOcrTexts(first, second);
  };

  const extractHorseCandidates = (text) => {
    const stop = new Set(["出馬表","タイム指数","近走成績","馬名","騎手","人気","単勝オッズ","全体","スタート","追走","上がり","前走","性齢","斤量"]);
    const candidates = [];
    normalizeOcr(text).split("\n").forEach((line) => {
      const pieces = line.match(/[ァ-ヶー一-龠A-Za-z]{3,18}/g) || [];
      pieces.forEach((word) => {
        const clean = word.replace(/[年月日時芝牝牡人気良稍重不調]/g, "");
        if (clean.length >= 3 && !stop.has(word) && !stop.has(clean)) candidates.push(word);
      });
    });
    return [...new Set(candidates)];
  };

  const enrichRaceFromLooseText = (text, baseList) => {
    let list = parseRaceText(text, baseList);
    const lines = normalizeOcr(text).split("\n").map((x)=>x.trim()).filter(Boolean);
    const names = extractHorseCandidates(text);
    // 馬番を伴わない認識でも、オッズ・人気の並びから行を復元する。
    const oddsRows = [];
    lines.forEach((line) => {
      const m = line.match(/(?:^|\s)(\d{1,2})\s+([^\d]{2,24}?)\s+(\d{1,3}(?:\.\d)?)\s+(\d{1,2})\s*人気/);
      if (m) oddsRows.push({ umaban:m[1], name:m[2].trim(), odds:m[3], ninki:m[4] });
    });
    oddsRows.forEach((r) => {
      let h = list.find((x)=>String(x.umaban)===r.umaban) || findHorse(r.name,list);
      if (!h) { h={...emptyHorse(),...r}; list.push(h); }
      Object.assign(h,r);
    });
    if (list.length < 2 && names.length) {
      const likely = names.filter((n)=>/^[ァ-ヶーA-Za-z]{4,18}$/.test(n)).slice(0,18);
      likely.forEach((name, i)=>{
        if (!findHorse(name,list)) list.push({...emptyHorse(),umaban:String(i+1),name});
      });
    }
    return list.sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99));
  };

  const analyzeWithLocalOcr = async (entries) => {
    const Tesseract = await loadTesseract();
    const texts = { ...scanText };
    for (let i = 0; i < entries.length; i++) {
      const [type, file] = entries[i];
      const label = SCAN_TYPES.find((x)=>x[0]===type)?.[1] || type;
      texts[type] = await recognizeLocal(Tesseract, file, i, entries.length, label);
    }
    setScanText(texts);
    let next = horses.map((h)=>({ ...h }));
    // 対応サイトの表は11行に分割し、馬番を1〜11で固定して読む。
    // 全画面OCRのゴミ文字を馬名として採用しない。
    const selected = Object.fromEntries(entries);
    let rowStep = 0;
    const rowTypes = ["race","standard","recent"].filter((t)=>selected[t]);
    const span = rowTypes.length ? 72 / rowTypes.length : 0;
    for (const t of rowTypes) {
      next = await recognizeHorseRows(Tesseract, selected[t], t, next, 24 + rowStep*span, span);
      rowStep++;
    }
    if (texts.pace) parsePaceText(texts.pace);
    if (texts.comment) next = assignCommentsByKnownNames(texts.comment, next);
    // 行解析で空欄の項目だけ、全画面OCR結果から補う。
    if (texts.race) {
      const loose = parseRaceText(texts.race, next);
      next = next.map((h)=>{
        const x=loose.find((v)=>String(v.umaban)===String(h.umaban));
        return x ? {...x,...Object.fromEntries(Object.entries(h).filter(([,v])=>v!==""))} : h;
      });
    }
    next = next.filter((h)=>h.name || h.best || h.start || h.oikake || h.agari || h.comment || h.odds || h.jockey)
      .sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99));
    next = repairCommentAssignments(next, { track, surface, distance, raceClass });
    setHorses(next);
    return next.filter((h)=>h.name && h.name !== "馬名").length;
  };

  const fileToCompressedDataUrl = async (file) => {
    const img = await fileToImage(file);
    const maxSide = 2200;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.9);
  };


  const azureCell = (value) => String(value || "")
    .replace(/\s+/g, " ")
    .replace(/[｜|]/g, " ")
    .trim();

  const azureNumber = (value, min = -Infinity, max = Infinity) => {
    const m = azureCell(value).replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
    if (!m) return "";
    const n = Number(m[0]);
    return Number.isFinite(n) && n >= min && n <= max ? String(n) : "";
  };

  const azureInteger = (value, min = -Infinity, max = Infinity) => {
    const text = azureCell(value).replace(/,/g, "");
    const m = text.match(/(?:^|\D)(-?\d{1,3})(?:\D|$)/);
    if (!m) return "";
    const n = Number(m[1]);
    return Number.isInteger(n) && n >= min && n <= max ? String(n) : "";
  };

  const INVALID_HORSE_NAMES = new Set([
    "selected", "select", "option", "undefined", "null", "馬名", "騎手", "斤量",
    "人気", "オッズ", "出馬表", "タイム指数", "スタート", "追走", "上がり",
  ]);

  const cleanHorseName = (value) => {
    const raw = String(value || "").replace(/[\s・･]/g, "").trim();
    if (!raw || INVALID_HORSE_NAMES.has(raw.toLowerCase())) return "";
    if (!/^[ァ-ヶーA-Za-z]{3,24}$/.test(raw)) return "";
    return raw;
  };

  const cleanJockeyName = (value, horseName = "") => {
    const raw = azureCell(value).replace(/[△▲☆◇◎○]/g, "").replace(/\s+/g, "").trim();
    if (!raw || /^(馬名|騎手|斤量|人気|オッズ|牡|牝|セ)$/.test(raw)) return "";
    // 馬名の先頭数文字を騎手欄として誤認したケースを除外
    if (horseName && (horseName.startsWith(raw) || raw.startsWith(horseName))) return "";
    // 国内騎手名は通常、漢字を含む。純カタカナは馬名断片の可能性が高いので除外
    if (!/[一-龠々]/.test(raw)) return "";
    const m = raw.match(/[一-龠々]{1,5}(?:[ぁ-ん]{0,3}|[一-龠々]{0,4})/);
    return m?.[0] || "";
  };

  const nameFromComment = (comment) => {
    const text = String(comment || "").replace(/[\s・･]/g, "");
    const beforeStable = text.split(/[【\[]/)[0] || "";
    const candidates = beforeStable.match(/[ァ-ヶー]{3,24}/g) || [];
    return candidates
      .map(cleanHorseName)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)[0] || "";
  };

  const sanitizeHorseRecord = (horse, context = { track, surface, distance, raceClass }) => {
    const h = autoCompleteHorseFactors({ ...horse }, context);
    const cleaned = cleanHorseName(h.name);
    h.name = cleaned || nameFromComment(h.comment);
    const pop = Number(String(h.ninki ?? "").trim());
    h.ninki = Number.isInteger(pop) && pop >= 1 && pop <= 20 ? String(pop) : "";
    const odds = Number(String(h.odds ?? "").trim());
    h.odds = Number.isFinite(odds) && odds > 0 && odds < 10000 ? String(odds) : "";
    const gomaProb = Number(String(h.gomaProb ?? "").trim());
    h.gomaProb = Number.isFinite(gomaProb) && gomaProb > 0 && gomaProb <= 1 ? String(gomaProb) : "";
    h.jockey = cleanJockeyName(h.jockey, h.name) || "";
    // 採点後に入力だけ消すと固定予想を再現できなくなる。数値は負数・突出値も保持する。
    for (const key of ["dist", "course"]) {
      const v = String(h[key] ?? "").trim();
      if (num(v)===null) h[key] = "";
    }
    return h;
  };

  const azureHorseName = (value) => {
    const text = azureCell(value)
      .replace(/[◎○▲△☆◇●◉◯]/g, " ")
      .replace(/(?:牡|牝|セ)\s*\d{1,2}.*/, "")
      .replace(/\d+(?:\.\d+)?.*/, "")
      .trim();
    const candidates = text.match(/[ァ-ヶーA-Za-z]{3,22}/g) || [];
    return candidates
      .map(cleanHorseName)
      .filter(Boolean)
      .filter((x) => !/^(タイム指数|スタート|追走|上がり|オッズ|チェック|切替|人気|出馬表)$/.test(x))
      .sort((a, b) => b.length - a.length)[0] || "";
  };

  const azureHeaderIndex = (rows, aliases, maxHeaderRows = 6) => {
    const limit = Math.min(maxHeaderRows, rows.length);
    let best = -1;
    for (let c = 0; c < Math.max(0, ...rows.slice(0, limit).map((r) => r.length)); c++) {
      const combined = rows.slice(0, limit).map((r) => azureCell(r[c])).join(" ");
      if (aliases.some((a) => combined.includes(a))) { best = c; break; }
    }
    return best;
  };

  const azureLeadingHorseNumber = (value) => {
    const text = azureCell(value)
      .replace(/[①②③④⑤⑥⑦⑧⑨⑩]/g, (ch) => String("①②③④⑤⑥⑦⑧⑨⑩".indexOf(ch) + 1))
      .replace(/^[枠馬番\s:：-]+/, "")
      .trim();
    const exact = text.match(/^(?:0?)([1-9]|1\d|20)$/);
    if (exact) return exact[1];
    // 「1 1 セイリュウ」「10 エストレアボニータ」のような結合セルにも対応
    const lead = text.match(/^([1-9]|1\d|20)(?:\s+([1-9]|1\d|20))?(?=\s|[ァ-ヶーA-Za-z])/);
    if (lead) return lead[2] || lead[1];
    return "";
  };

  const azureRowHorseNumber = (row) => {
    for (let c = 0; c < Math.min(6, row.length); c++) {
      const n = azureLeadingHorseNumber(row[c]);
      if (n) return n;
    }
    const joined = row.slice(0, 6).map(azureCell).join(" ");
    return azureLeadingHorseNumber(joined);
  };


  const azureSpatialLines = (payload) => (payload?.pages || [])
    .flatMap((page) => page?.lines || [])
    .filter((line) => line && line.content)
    .map((line) => ({ ...line, content: azureCell(line.content) }));

  const azureMedian = (values) => {
    const sorted = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (!sorted.length) return 0.018;
    return sorted[Math.floor(sorted.length / 2)];
  };

  const azureRowBands = (payload) => {
    const lines = azureSpatialLines(payload);
    const medianHeight = azureMedian(lines.map((line) => Number(line.height || 0)));
    const anchors = lines
      .map((line) => ({ line, n: azureLeadingHorseNumber(line.content) }))
      .filter((item) => item.n && Number(item.line.centerX) < 0.34 && Number(item.line.centerY) > 0.14)
      .map((item) => ({ n: Number(item.n), y: Number(item.line.centerY), x: Number(item.line.centerX) }))
      .sort((a, b) => a.y - b.y);
    const unique = [];
    for (const anchor of anchors) {
      if (!unique.some((item) => item.n === anchor.n || Math.abs(item.y - anchor.y) < medianHeight * 0.75)) unique.push(anchor);
    }
    return unique.map((anchor, index) => {
      const prevY = index ? unique[index - 1].y : anchor.y - medianHeight * 2.5;
      const nextY = index + 1 < unique.length ? unique[index + 1].y : anchor.y + medianHeight * 2.5;
      const top = (prevY + anchor.y) / 2;
      const bottom = (anchor.y + nextY) / 2;
      const rowLines = lines.filter((line) => Number(line.centerY) >= top && Number(line.centerY) < bottom).sort((a, b) => Number(a.x) - Number(b.x));
      return { umaban: String(anchor.n), y: anchor.y, top, bottom, lines: rowLines, text: rowLines.map((line) => line.content).join(" ") };
    });
  };

  const azureHeaderCenters = (payload, aliases) => {
    const lines = azureSpatialLines(payload);
    const result: any = {};
    Object.entries(aliases as Record<string, string[]>).forEach(([key, words]) => {
      const hit = lines
        .filter((line) => Number(line.centerY) < 0.55 && words.some((word) => line.content.includes(word)))
        .sort((a, b) => Number(b.width || 0) - Number(a.width || 0))[0];
      if (hit) result[key] = Number(hit.centerX);
    });
    return result;
  };

  const nearestSpatialValue = (row, centerX, parser, maxDistance = 0.11) => {
    if (!Number.isFinite(centerX)) return "";
    const candidates = row.lines
      .map((line) => ({ line, distance: Math.abs(Number(line.centerX) - centerX), value: parser(line.content) }))
      .filter((item) => item.value !== "" && item.distance <= maxDistance)
      .sort((a, b) => a.distance - b.distance);
    return candidates[0]?.value || "";
  };

  const mergeAzureRaceSpatial = (payload, baseList) => {
    const rows = azureRowBands(payload);
    const list = baseList.map((h) => ({ ...h }));
    const headers: any = azureHeaderCenters(payload, { name: ["馬名"], jockey: ["騎手"], weight: ["斤量"], odds: ["オッズ", "単勝"], pop: ["人気"] });
    for (const row of rows) {
      let h = list.find((x) => String(x.umaban) === row.umaban);
      if (!h) { h = { ...emptyHorse(), umaban: row.umaban }; list.push(h); }
      const nameCandidates = row.lines
        .filter((line) => Number(line.centerX) > 0.10 && Number(line.centerX) < 0.62)
        .map((line) => azureHorseName(line.content))
        .filter((name) => name && name.length >= 3)
        .sort((a, b) => b.length - a.length);
      const nearestName = nearestSpatialValue(row, headers.name, azureHorseName, 0.22);
      const name = nearestName || nameCandidates[0] || "";
      if (!h.name && name && !/^(馬名|厩舎コメント)$/.test(name)) h.name = name;
      const sex = row.text.match(/(牡|牝|セ)\s*(\d{1,2})/);
      if (sex) h.sex = `${sex[1]}${sex[2]}`;
      const weight = nearestSpatialValue(row, headers.weight, (v) => azureNumber(v, 45, 65), 0.12) || (row.text.match(/(?:牡|牝|セ)\s*\d{1,2}.*?([45]\d(?:\.\d)?)/)?.[1] || "");
      if (!h.weight && weight) h.weight = weight;
      const jockey = nearestSpatialValue(row, headers.jockey, (v) => cleanJockeyName(v, h.name), 0.17);
      if (!h.jockey && jockey) h.jockey = jockey;
      const odds = nearestSpatialValue(row, headers.odds, (v) => azureNumber(v, 1, 9999), 0.12);
      if (!h.odds && odds) h.odds = odds;
      const pop = nearestSpatialValue(row, headers.pop, (v) => azureInteger(v, 1, 20), 0.10) || row.text.match(/(\d{1,2})\s*人気/)?.[1] || "";
      if (!h.ninki && pop) h.ninki = pop;
    }
    return list.sort((a, b) => Number(a.umaban || 99) - Number(b.umaban || 99));
  };

  const mergeAzureIndexSpatial = (payload, baseList, recentMode) => {
    const rows = azureRowBands(payload);
    const list = baseList.map((h) => ({ ...h }));
    const headers: any = azureHeaderCenters(payload, {
      name: ["馬名"], overall: recentMode ? ["総合", "過去1年最高"] : ["全体", "最高"], start: ["スタート"], chase: ["追走"], finish: ["上がり"],
      avg5: ["5走平均"], dist: ["距離"], course: ["コース"], r3: ["3走前", "3走"], r2: ["2走前", "2走"], r1: ["前走"],
    });
    for (const row of rows) {
      let h = list.find((x) => String(x.umaban) === row.umaban);
      if (!h) { h = { ...emptyHorse(), umaban: row.umaban }; list.push(h); }
      if (!h.name) {
        const name = nearestSpatialValue(row, headers.name, azureHorseName, 0.20) || row.lines.map((line) => azureHorseName(line.content)).filter(Boolean).sort((a,b)=>b.length-a.length)[0] || "";
        if (name) h.name = name;
      }
      const assign = (key, center) => {
        if (h[key] !== "" && h[key] !== null && h[key] !== undefined) return;
        const value = nearestSpatialValue(row, center, (v) => azureInteger(v.replace(/\*/g, ""), 20, 120), 0.075);
        if (value) h[key] = value;
      };
      assign("best", headers.overall); assign("start", headers.start); assign("oikake", headers.chase); assign("agari", headers.finish);
      assign("avg5", headers.avg5);
      if (recentMode) {
        assign("r3", headers.r3); assign("r2", headers.r2); assign("r1", headers.r1);
      }
      // 「距離&コース」の結合見出しは同じ数値を複数列へ誤配置しやすいので自動投入しない。

      if (!h.best || !h.start || !h.oikake || !h.agari) {
        const numeric = row.lines
          .filter((line) => Number(line.centerX) > 0.24)
          .map((line) => azureInteger(line.content.replace(/\*/g, ""), 20, 120))
          .filter(Boolean);
        if (!recentMode && numeric.length >= 4) {
          if (!h.best) h.best = numeric[0]; if (!h.start) h.start = numeric[1]; if (!h.oikake) h.oikake = numeric[2]; if (!h.agari) h.agari = numeric[3];
          if (!h.avg5 && numeric[4]) h.avg5 = numeric[4];
        }
      }
    }
    return list.sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99));
  };

  const mergeAzureCommentSpatial = (payload, baseList) => {
    const rows = azureRowBands(payload);
    const list = baseList.map((h) => ({ ...h }));
    for (const row of rows) {
      const h = list.find((x) => String(x.umaban) === row.umaban);
      if (!h) continue;
      const comment = row.lines
        .filter((line) => Number(line.centerX) > 0.08)
        .map((line) => line.content)
        .filter((text) => text !== h.name && !/^(?:[1-9]|1\d|20)$/.test(text))
        .join(" ")
        .replace(new RegExp(`^[○◎△▲]?${h.name ? h.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : ""}\\s*`), "")
        .trim();
      if (comment.length >= 6) { h.comment = comment.slice(0, 500); h.condition = String(commentScore(h.comment)); }
    }
    return list;
  };

  const azureNameCandidates = (value) => {
    const text = azureCell(value)
      .replace(/[◎○▲△☆◇●◉◯]/g, " ")
      .replace(/(?:牡|牝|セ)\s*\d{1,2}/g, " ")
      .replace(/\d+(?:\.\d+)?/g, " ");
    return (text.match(/[ァ-ヶー]{3,24}/g) || [])
      .filter((name) => !/^(タイム指数|スタート指数|追走指数|上がり指数|タイム予測|ポジション|コメント|オッズ|データ分析|レース結果|出馬表|馬名|騎手|斤量|人気)$/.test(name));
  };

  const mergeAzureGenericTextRows = (payload, baseList) => {
    const list = baseList.map((h) => ({ ...h }));
    const lines = azureSpatialLines(payload);
    for (const line of lines) {
      const umaban = azureLeadingHorseNumber(line.content);
      if (!umaban) continue;
      const names = azureNameCandidates(line.content).sort((a, b) => b.length - a.length);
      if (!names.length) continue;
      let h = list.find((x) => String(x.umaban) === String(umaban));
      if (!h) { h = { ...emptyHorse(), umaban: String(umaban) }; list.push(h); }
      if (!h.name || h.name === "馬名") h.name = names[0];
    }
    // Azureが行を分割した場合は、馬番アンカーの直後にある馬名候補を縦位置で割り当てる
    const bands = azureRowBands(payload);
    for (const row of bands) {
      let h = list.find((x) => String(x.umaban) === row.umaban);
      if (!h) { h = { ...emptyHorse(), umaban: row.umaban }; list.push(h); }
      if (h.name && h.name !== "馬名") continue;
      const candidates = row.lines
        .filter((line) => Number(line.centerX) > 0.10 && Number(line.centerX) < 0.70)
        .flatMap((line) => azureNameCandidates(line.content))
        .sort((a, b) => b.length - a.length);
      if (candidates[0]) h.name = candidates[0];
    }
    return list;
  };

  const pickAzureTable = (tables, type) => {
    const scored = (tables || []).map((table) => {
      const rows = table?.rows || [];
      const text = rows.flat().join(" ");
      const horseRows = rows.filter((r) => azureRowHorseNumber(r)).length;
      let score = horseRows * 5 + Math.min(rows.length, 20);
      if (type === "race" && /馬名|オッズ|人気|騎手/.test(text)) score += 35;
      if (type === "standard" && /スタート|追走|上がり|5走平均/.test(text)) score += 40;
      if (type === "recent" && /過去1年|前走|3走前|2走前|5走平均/.test(text)) score += 40;
      if (type === "pace" && /前半3F|後半3F|予測タイム|ペース/.test(text)) score += 35;
      if (type === "comment" && /厩舎|コメント|厩舎の話/.test(text)) score += 25;
      return { table, score };
    }).sort((a, b) => b.score - a.score);
    return scored[0]?.table || null;
  };

  const mergeAzureRaceTable = (payload, baseList) => {
    const table = pickAzureTable(payload.tables, "race");
    if (!table) return mergeAzureGenericTextRows(payload, mergeAzureRaceSpatial(payload, baseList));
    const rows = table.rows || [];
    const nameCol = azureHeaderIndex(rows, ["馬名"]);
    const jockeyCol = azureHeaderIndex(rows, ["騎手"]);
    const weightCol = azureHeaderIndex(rows, ["斤量"]);
    const oddsCol = azureHeaderIndex(rows, ["単勝オッズ", "オッズ"]);
    const popCol = azureHeaderIndex(rows, ["人気"]);
    const sexCol = azureHeaderIndex(rows, ["性齢", "年齢"]);
    const list = baseList.map((h) => ({ ...h }));

    rows.forEach((row) => {
      const umaban = azureRowHorseNumber(row);
      if (!umaban) return;
      let name = nameCol >= 0 ? azureHorseName(row[nameCol]) : "";
      if (!name) {
        const all = row.map(azureHorseName).filter(Boolean);
        name = all.sort((a, b) => b.length - a.length)[0] || "";
      }
      let h = list.find((x) => String(x.umaban) === umaban);
      if (!h) { h = { ...emptyHorse(), umaban }; list.push(h); }
      if (name) h.name = name;
      const rowText = row.map(azureCell).join(" ");
      const sex = sexCol >= 0 ? azureCell(row[sexCol]).match(/(牡|牝|セ)\s*(\d{1,2})/) : rowText.match(/(牡|牝|セ)\s*(\d{1,2})/);
      if (sex) h.sex = `${sex[1]}${sex[2]}`;
      const weight = weightCol >= 0 ? azureNumber(row[weightCol], 45, 65) : "";
      if (weight) h.weight = weight;
      if (jockeyCol >= 0) {
        const jockey = cleanJockeyName(row[jockeyCol], h.name);
        if (jockey) h.jockey = jockey;
      }
      // 「6.5 4人気」のような明示表記を最優先し、オッズと人気の列ずれを防ぐ
      const op = rowText.match(/(\d{1,3}(?:\.\d+)?)\s*(\d{1,2})\s*人気/);
      if (op) {
        h.odds = op[1];
        h.ninki = op[2];
      } else {
        const odds = oddsCol >= 0 ? azureNumber(row[oddsCol], 1, 9999) : "";
        if (odds) h.odds = odds;
        const pop = popCol >= 0 ? azureInteger(row[popCol], 1, 20) : "";
        if (pop) h.ninki = pop;
      }
    });
    const spatial = mergeAzureRaceSpatial(payload, list);
    const generic = mergeAzureGenericTextRows(payload, spatial);
    return generic.sort((a, b) => Number(a.umaban || 99) - Number(b.umaban || 99));
  };

  const mergeAzureIndexTable = (payload, baseList, recentMode) => {
    const table = pickAzureTable(payload.tables, recentMode ? "recent" : "standard");
    if (!table) return mergeAzureIndexSpatial(payload, baseList, recentMode);
    const rows = table.rows || [];
    const list = baseList.map((h) => ({ ...h }));
    const cols = {
      name: azureHeaderIndex(rows, ["馬名"]),
      overall: azureHeaderIndex(rows, recentMode ? ["総合", "過去1年最高"] : ["全体", "最高"]),
      start: azureHeaderIndex(rows, ["スタート"]),
      chase: azureHeaderIndex(rows, ["追走"]),
      finish: azureHeaderIndex(rows, ["上がり"]),
      avg5: azureHeaderIndex(rows, ["5走平均"]),
      dist: azureHeaderIndex(rows, ["距離"]),
      course: azureHeaderIndex(rows, ["コース"]),
      r3: azureHeaderIndex(rows, ["3走前", "3走"]),
      r2: azureHeaderIndex(rows, ["2走前", "2走"]),
      r1: azureHeaderIndex(rows, ["前走"]),
    };
    rows.forEach((row) => {
      const umaban = azureRowHorseNumber(row);
      if (!umaban) return;
      let h = list.find((x) => String(x.umaban) === umaban);
      if (!h) { h = { ...emptyHorse(), umaban }; list.push(h); }
      if (!h.name && cols.name >= 0) {
        const nm = azureHorseName(row[cols.name]);
        if (nm) h.name = nm;
      }
      const setVal = (key, col, min = 0, max = 140) => {
        if (col >= 0) { const v = azureNumber(row[col], min, max); if (v) h[key] = v; }
      };
      setVal("best", cols.overall, 0, 140);
      setVal("start", cols.start, 0, 140);
      setVal("oikake", cols.chase, 0, 140);
      setVal("agari", cols.finish, 0, 140);
      setVal("avg5", cols.avg5, 0, 140);
      if (recentMode) {
        setVal("r3", cols.r3, 0, 140);
        setVal("r2", cols.r2, 0, 140);
        setVal("r1", cols.r1, 0, 140);
      }
      // 距離・コース指数は結合セル誤認識が多いため、確実な専用入力がある時だけ手動補完する。
    });
    // 表認識で一部の馬だけ空欄になった場合は、座標OCRの同じ馬番から「空欄だけ」を補完する。
    // 既に表から取れた値は上書きしないため、オッズ・斤量などの誤配置リスクを抑える。
    const spatial = mergeAzureIndexSpatial(payload, list, recentMode);
    const spatialByNo = new Map(spatial.map((x:any) => [String(x.umaban), x]));
    const fillKeys = recentMode ? ["best","start","oikake","agari","avg5","r3","r2","r1"] : ["best","start","oikake","agari","avg5"];
    list.forEach((h:any) => {
      const src:any = spatialByNo.get(String(h.umaban));
      if (!src) return;
      fillKeys.forEach((key) => {
        if ((h[key] === "" || h[key] === null || h[key] === undefined) && src[key] !== "" && src[key] !== null && src[key] !== undefined) h[key] = src[key];
      });
    });
    return list.sort((a, b) => Number(a.umaban || 99) - Number(b.umaban || 99));
  };

  const mergeAzureComments = (payload, baseList) => {
    const table = pickAzureTable(payload.tables, "comment");
    if (!table) return mergeAzureCommentSpatial(payload, baseList);
    const list = baseList.map((h) => ({ ...h }));
    (table.rows || []).forEach((row) => {
      const umaban = azureRowHorseNumber(row);
      if (!umaban) return;
      const h = list.find((x) => String(x.umaban) === umaban);
      if (!h) return;
      const cells = row.map(azureCell).filter(Boolean);
      const comment = cells
        .filter((x) => x !== umaban && x !== h.name && !/^枠?\d+$/.test(x))
        .sort((a, b) => b.length - a.length)[0] || "";
      if (comment.length >= 6) {
        h.comment = comment.slice(0, 400);
        h.condition = String(commentScore(h.comment));
      }
    });
    return mergeAzureCommentSpatial(payload, list);
  };

  const analyzeWithAzure = async (entries) => {
    const texts = { ...scanText };
    const payloads: any = {};
    for (let i = 0; i < entries.length; i++) {
      const [type, file] = entries[i];
      const label = SCAN_TYPES.find((x)=>x[0]===type)?.[1] || type;
      setScanLog(`${label}をAzure Document Intelligenceで解析中…`);
      setScanProgress(Math.round((i / entries.length) * 90) + 2);
      const image = await fileToCompressedDataUrl(file);
      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image, type }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setAzureDebug((prev)=>({ ...prev, [type]: { httpStatus: response.status, ...payload } }));
        throw new Error(payload?.error || `${label}の解析に失敗しました`);
      }
      payloads[type] = payload;
      texts[type] = payload.text || "";
      // F0無料枠で連続リクエストが集中しないよう、画像間に少し間隔を空ける。
      if (i < entries.length - 1) {
        setScanLog(`${label}の解析完了。次の画像まで待機中…`);
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
    setScanText(texts);
    setAzureDebug(payloads);
    setAzureLastError("");

    // 出馬表を含む新規解析では前回レースの値を持ち越さず、列ずれ・残存値を防ぐ。
    let next = payloads.race ? [] : horses.map((h)=>({ ...h }));
    if (payloads.race) next = mergeAzureRaceTable(payloads.race, next);
    if (payloads.standard) next = mergeAzureIndexTable(payloads.standard, next, false);
    if (payloads.recent) next = mergeAzureIndexTable(payloads.recent, next, true);
    if (payloads.pace) parsePaceText(payloads.pace.text || "");
    if (payloads.comment) next = mergeAzureComments(payloads.comment, next);

    next = next
      .map(h=>sanitizeHorseRecord(h))
      .filter((h)=>h.name || h.best || h.start || h.oikake || h.agari || h.comment || h.odds || h.jockey)
      .sort((a,b)=>Number(a.umaban||99)-Number(b.umaban||99));
    next = repairCommentAssignments(next, { track, surface, distance, raceClass });
    setHorses(next);
    return next.filter((h)=>h.name && h.name !== "馬名").length;
  };

  const analyzeScreenshots = async () => {
    const entries = Object.entries(scanFiles).filter(([,file])=>file);
    if (!entries.length) { flash("スクリーンショットを1枚以上選んでください"); return; }
    const onGitHubPages = typeof window !== "undefined" && /\.github\.io$/i.test(window.location.hostname);
    setScanBusy(true); setScanProgress(1); setScanLog(onGitHubPages ? "端末内OCRを準備しています…" : "Azure解析を準備しています…");
    try {
      let count;
      try {
        if (onGitHubPages) {
          count = await analyzeWithLocalOcr(entries);
          setScanLog(`${count}頭を端末内OCRで反映しました。読み違いだけ表で修正してください。`);
        } else {
          count = await analyzeWithAzure(entries);
          setScanLog(`${count}頭をAzure OCRで反映しました。読み違いだけ表で修正してください。`);
        }
      } catch (azureError) {
        console.warn("Azure OCR failed; falling back to local OCR", azureError);
        const azureMessage = azureError?.message || "設定を確認してください";
        setAzureLastError(azureMessage);
        setScanLog(`Azure解析に失敗したため端末内OCRへ切り替えます：${azureMessage}`);
        count = await analyzeWithLocalOcr(entries);
        setScanLog(`${count}頭を端末内OCRで反映しました。Azure設定も確認してください。`);
      }
      setActiveSavedRaceId(null);
      setResultEntryMode(false);
      setScanProgress(100);
      flash("スクショ解析が完了しました");
    } catch (error) {
      console.error(error);
      setScanLog(`解析に失敗しました: ${error?.message || "通信状態を確認してください"}`);
      flash("スクショ解析に失敗しました");
    } finally { setScanBusy(false); }
  };

  const downloadAzureDebug = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      azureError: azureLastError || null,
      scanText,
      azure: azureDebug,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `jra-azure-debug-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    flash("Azure解析JSONを書き出しました");
  };

  // ---- JSON入出力 ----
  const doExport = () => {
    const data = { raceName, track, surface, distance, going, raceClass, paceType, learningOn, learned, historyCount, horses, weights, agariBonus, oddsOn,experimentalOn, decayScale, oddsStrength };
    setExportText(JSON.stringify(data, null, 2));
  };
  const doImportJson = () => {
    try {
      const data = JSON.parse(exportText);
      if (data.horses) setHorses(repairCommentAssignments(data.horses, data));
      if (data.raceName !== undefined) setRaceName(data.raceName);
          setRaceDate(data.raceDate||"");setRaceNumber(data.raceNumber||"");setScheduledStart(data.scheduledStart||"");
      if (data.track) setTrack(data.track);
      if (data.surface) setSurface(data.surface);
      if (data.distance !== undefined) setDistance(data.distance);
      if (data.going) setGoing(data.going);
      if (data.raceClass) setRaceClass(data.raceClass);
      if (data.paceType) setPaceType(data.paceType);
      if (data.learningOn !== undefined) setLearningOn(data.learningOn);
      if (data.learned) setLearned(normalizeLearnedWeights(data.learned));
      if (data.historyCount !== undefined) setHistoryCount(data.historyCount);
          if (Array.isArray(data.learningHistory)) setLearningHistory(data.learningHistory);
      if (data.weights) setWeights(data.weightsMigrated20261210?data.weights:migrateWeights(data.weights));setWeightsMigrated(true);
      if (data.agariBonus !== undefined) setAgariBonus(data.agariBonus);
      if (data.oddsOn !== undefined) setOddsOn(data.oddsOn);setExperimentalOn(data.experimentalOn===true);
      if (data.decayScale !== undefined) setDecayScale(data.decayScale);
      if (data.oddsStrength !== undefined) setOddsStrength(data.oddsStrength);
      flash("JSONを読み込みました");
    } catch (e) {
      flash("JSONの読み込みに失敗しました");
    }
  };
  const copyExport = async () => {
    try {
      await navigator.clipboard.writeText(exportText);
      flash("コピーしました");
    } catch (e) {
      flash("コピーに失敗しました");
    }
  };

  // ---- スコア計算 ----
  const wSum = weights.best + weights.avg5 + weights.dist + weights.course || 1;

  // 市場データの充足状況。手動設定がOFFでも半数以上そろっていれば市場補正は
  // 計算側(prediction.ts)で自動有効になるため、表示も実効状態に合わせる。
  const marketStatus = useMemo(()=>marketDataStatus(horses),[horses]);
  const effOddsOn = oddsOn || marketStatus.available || marketStatus.popularityAvailable;

  // 材料集計(馬の過去成績・斤量相対・枠・騎手)。保存済み結果から対象日より
  // 前だけを集計する。インデックスは保存データ変更時に一度だけ作り直し、
  // 日付ごとの集計は materialStats 側でキャッシュされる。
  const materialIndex = useMemo(()=>buildMaterialIndex(savedRaces),[savedRaces]);
  const materialAdj = useMemo(()=>materialAdjustments(materialIndex,{raceDate,track,surface},horses),[materialIndex,raceDate,track,surface,horses]);
  const computed = useMemo(()=>computeHorses({horses,weights,agariBonus,surface,distance,oddsOn,oddsStrength,paceType,learningOn,learned,experimentalOn,materialAdj}),[horses,weights,agariBonus,surface,distance,oddsOn,oddsStrength,paceType,learningOn,learned,experimentalOn,materialAdj]);
  const runningTrendRace={raceDate,scheduledStart,track,surface,distance,going,paceType};
  const runningTrendReport=useMemo(()=>prepareRunningTrend(computed,runningTrendRace,runningTrend,runningTrendOn),[computed,raceDate,scheduledStart,track,surface,distance,going,paceType,runningTrend,runningTrendOn]);
  const baselineRanked=useMemo(()=>rankHorses(computed,{surface,oddsOn,experimentalOn}),[computed,surface,oddsOn,experimentalOn]);
  const ranked=useMemo(()=>rankHorses(runningTrendReport.horses,{surface,oddsOn,experimentalOn,runningTrendEnabled:runningTrendReport.applied}),[runningTrendReport,surface,oddsOn,experimentalOn]);
  // 勝負レース表示（表示のみ。印・計算には影響しない）。
  const currentShobu=useMemo(()=>judgeShobuRace(ranked),[ranked]);
  // 影印（検証中）表示（表示のみ。印・計算には影響しない）。
  const currentShadow=useMemo(()=>judgeShadowMarks(ranked),[ranked]);
  const currentTurfShadow=useMemo(()=>judgeTurfFrontShadow({surface,distance,going},ranked),[surface,distance,going,ranked]);
  const horseArchive=useMemo(()=>buildHorseArchive(savedRaces),[savedRaces]);
  const contextReference=useMemo(()=>buildContextReference(savedRaces,{raceDate,raceNumber,scheduledStart,track,surface,distance,going,paceType,environment:raceEnvironment},ranked,horseArchive),[savedRaces,horseArchive,raceDate,raceNumber,scheduledStart,track,surface,distance,going,paceType,raceEnvironment,ranked]);

  const raceAnalytics = useMemo(() => {
    const scored = ranked.filter((h) => h._selectionScore !== null).sort((a,b)=>b._selectionScore-a._selectionScore);
    if (!scored.length) return { chaos: 0, label: "未判定", reasons: [], marked: [], bets: [] };
    const top = scored[0];
    const second = scored[1];
    const third = scored[2];
    let chaos = 28;
    const reasons: string[] = [];
    const gap12 = top && second ? top._selectionScore - second._selectionScore : 8;
    const gap15 = top && scored[4] ? top._selectionScore - scored[4]._selectionScore : 15;
    if (gap12 < 1.5) { chaos += 16; reasons.push("上位2頭が拮抗"); }
    else if (gap12 < 3) { chaos += 9; reasons.push("本命と対抗の差が小さい"); }
    if (gap15 < 7) { chaos += 14; reasons.push("上位勢の指数差が小さい"); }
    const favorite = scored.find((h)=>num(h.ninki)===1);
    if (effOddsOn && (!favorite || favorite._rank >= 4)) { chaos += 15; reasons.push("1番人気の信頼度が低め"); }
    const valueHorses = scored.filter((h)=>effOddsOn && num(h.ninki)!==null && num(h.ninki)>=6 && h._rank<=6);
    if (valueHorses.length >= 2) { chaos += 14; reasons.push("人気薄の高評価馬が複数"); }
    else if (valueHorses.length === 1) { chaos += 7; reasons.push("人気薄の高評価馬あり"); }
    const missing = ranked.filter((h)=>h._finalScore===null).length;
    if (missing >= 2) { chaos += 8; reasons.push("指数欠損馬が多い"); }
    if (paceType === "H") { chaos += 6; reasons.push("ハイペース予測"); }
    if (scored.length >= 16) { chaos += 10; reasons.push("16頭以上の多頭数戦"); }
    else if (scored.length >= 14) { chaos += 5; reasons.push("多頭数戦"); }
    chaos = Math.round(clamp(chaos, 5, 95));
    const label = chaos >= 80 ? "大波乱" : chaos >= 65 ? "波乱" : chaos >= 45 ? "中波乱" : chaos >= 25 ? "やや堅い" : "堅い";

    const enhanced = ranked.map((h) => {
      const popularity = num(h.ninki);
      const valueGap = popularity !== null && h._rank !== null ? popularity - h._rank : 0;
      const odds = num(h.odds);
      const valueScore = Math.round(clamp(50 + valueGap * 7 + (odds && odds >= 10 ? 5 : 0), 20, 95));
      return { ...h, _valueScore: valueScore };
    });
    // 注目馬一覧は自動順位の印を正とする。過去入力に残った重複markで頭数が膨らむのを防ぐ。
    const marked = enhanced.filter((h)=>h._autoMark && h.mark !== "消").map((h)=>({ ...h, _displayMark: h._autoMark }))
      .sort((a,b)=>(MARK_ORDER[a._displayMark]??9)-(MARK_ORDER[b._displayMark]??9) || (a._rank??99)-(b._rank??99));
    const pick = (m) => marked.find((h)=>h._displayMark===m);
    const main = pick("◎"), sub = pick("○"), thirdPick = pick("▲");
    const deltas = marked.filter((h)=>["△","☆"].includes(h._displayMark)).slice(0,3);
    const bets: string[] = [];
    if (main) bets.push(`単勝 ${main.umaban}`);
    if (main && sub) bets.push(`馬連 ${main.umaban}-${sub.umaban}`);
    if (main) deltas.slice(0,2).forEach((h)=>bets.push(`ワイド ${main.umaban}-${h.umaban}`));
    if (main && sub && thirdPick) bets.push(`三連複 ${main.umaban}-${sub.umaban}-${thirdPick.umaban}`);
    return { chaos, label, reasons, marked, bets };
  }, [ranked, paceType, effOddsOn]);

  // ---- AI展開予想（印とは独立した別エンジン） ----
  // 印順位をそのまま並べるのではなく、各地点で重視する要素を変えて隊列を推定する。
  const calculateFlowPrediction = (ranked, {surface,distance,paceType}) => {
    const runners = ranked.filter((h:any)=>h.umaban && (h.name || h._finalScore !== null));
    if (!runners.length) return null;
    const n=runners.length;
    const values=(key:string)=>runners.map((h:any)=>num(h[key])).filter((v:any)=>v!==null) as number[];
    const percentile=(value:any, vals:number[])=>{
      return midPercentile(value,vals);
    };
    const vStart=values('_start'), vChase=values('_oikake'), vAgari=values('_agari'), vBest=values('_best'), vAvg=values('_avg5'), vR1=values('_r1');
    const vDist=values('_detailDistanceFit'), vCourse=values('_detailCourseFit'), vGround=values('_detailGroundFit'), vJockey=values('_jockeyIndex'), vGate=values('_gateFit'), vCond=values('_condition'), vTrain=values('_trainingScore');
    const styleLead:Record<string,number>={"逃":1,"先":0.74,"差":0.36,"追":0.08};
    const paddock:Record<string,number>={S:1,A:0.82,B:0.58,C:0.35,D:0.12};
    const d=Number(distance)||0;
    const sprint=d>0&&d<=1400, long=d>=2200;
    const frontCount=runners.filter((h:any)=>['逃','先'].includes(h.runningStyle)).length;
    const escapeCount=runners.filter((h:any)=>h.runningStyle==='逃').length;
    const fastStart=runners.filter((h:any)=>percentile(h._start,vStart)>=0.75).length;
    const autoPaceScore=escapeCount*16 + Math.max(0,frontCount-Math.ceil(n*0.38))*5 + fastStart*2 + (sprint?8:0) + (surface==='ダート'?4:0);
    const autoPace=autoPaceScore>=48?'H':autoPaceScore>=25?'M':'S';
    // 手動ペース入力も一要素として残す。ただし展開AI自身の判定が異なる時は併記する。
    const pace=paceType || autoPace;
    const paceFactor=pace==='H'?1:pace==='S'?-1:0;
    const totalStarters=Math.max(...runners.map((x:any)=>Number(x.umaban)||0), n);
    const commentBias=(txt:string)=>{
      const t=String(txt||'');
      if(/(?:ハナ|逃げ|前へ|積極|先手|先行)/.test(t)) return 0.9;
      if(/(?:控え|溜め|末脚|差し|終い|しまい)/.test(t)) return -0.55;
      return 0;
    };
    const baseRows=runners.map((h:any)=>{
      const style=styleLead[h.runningStyle] ?? 0.55;
      const corner=num(h.cornerAvg);
      const cornerLead=corner===null?0.5:clamp(1-(corner-1)/Math.max(8,n),0,1);
      const start=percentile(h._start,vStart), chase=percentile(h._oikake,vChase), agari=percentile(h._agari,vAgari);
      const best=percentile(h._best,vBest), avg=percentile(h._avg5,vAvg), recent=percentile(h._r1,vR1);
      const distFit=percentile(h._detailDistanceFit,vDist), courseFit=percentile(h._detailCourseFit,vCourse), groundFit=percentile(h._detailGroundFit,vGround);
      const jockey=percentile(h._jockeyIndex,vJockey), gate=percentile(h._gateFit,vGate), condition=percentile(h._condition,vCond), training=percentile(h._trainingScore,vTrain);
      const pad=paddock[String(h.paddockGrade||'').toUpperCase()] ?? 0.5;
      const body=num(h._bodyChange); const bodyStability=body===null?0.5:clamp(1-Math.max(0,Math.abs(body)-4)/28,0,1);
      const rest=num(h.restWeeks); const restReadiness=rest===null?0.5:rest<=12?0.62:rest<=24?0.5:0.42;
      const surfaceSwitchAdj=h.surfaceSwitch ? (Number(h.surfaceRunNo||0)===1?-0.05:-0.015) : 0;
      const cBias=commentBias(h.comment||'');
      const waku=wakuOf(h.umaban,totalStarters) || 4;
      const inside=1-(waku-1)/7;
      const ability=(best*0.28+avg*0.24+recent*0.18+distFit*0.14+courseFit*0.09+groundFit*0.07);
      // スタート直後: 脚質・ST・過去通過位置・枠・騎手・コメントを最重視。
      const startStage=style*34+start*25+cornerLead*16+gate*7+jockey*5+inside*(sprint?6:3)+training*3+condition*2+bodyStability*1.5+restReadiness*1.5+cBias*5+surfaceSwitchAdj*10;
      // 向正面: 前半位置を引き継ぎつつ追走・距離・馬場・折り合いを反映。
      const cruiseStage=startStage*0.54+chase*22+distFit*8+groundFit*4+condition*4+jockey*3+training*2+pad*1.5+restReadiness*1.5-(paceFactor>0?style*5:paceFactor<0?(1-style)*3:0);
      // 3〜4角: 追走力、上がり準備、コース適性、外回しロスを重視。
      const turnStage=cruiseStage*0.50+chase*13+agari*12+courseFit*8+distFit*5+jockey*4+condition*3+training*2+pad*1.5+inside*1.5-(paceFactor>0?style*4:0);
      // ゴール前: 末脚・基礎能力・近走・消耗度を重視。人気/印は使わない。
      const earlyUse=clamp((style*0.55+start*0.25+cornerLead*0.20) * (pace==='H'?1.15:pace==='S'?0.82:1),0,1.2);
      const finishStage=turnStage*0.28+agari*(long?25:sprint?16:21)+ability*30+distFit*7+groundFit*3+condition*4+training*2+pad*1.5+bodyStability*1.5-earlyUse*(pace==='H'?11:pace==='M'?6:3);
      return {...h,_flow:{style,start,chase,agari,best,avg,recent,distFit,courseFit,groundFit,jockey,gate,condition,training,pad,bodyStability,restReadiness,inside,startStage,cruiseStage,turnStage,finishStage,cBias}};
    });
    const stageOrder=(key:string, alt=false)=>[...baseRows].sort((a:any,b:any)=>{
      let av=Number(a._flow[key]), bv=Number(b._flow[key]);
      if(alt){
        // 対抗シナリオ: スタートのブレと差し進出を少し大きくし、同じ印順位の焼き直しを避ける。
        av += (a._flow.start-0.5)*3 - (a._flow.style-0.5)*2 + (a._flow.agari-0.5)*(key==='finishStage'?5:2);
        bv += (b._flow.start-0.5)*3 - (b._flow.style-0.5)*2 + (b._flow.agari-0.5)*(key==='finishStage'?5:2);
      }
      return bv-av || Number(a.umaban)-Number(b.umaban);
    });
    const keys=[['スタート直後','startStage'],['向正面','cruiseStage'],['3〜4角','turnStage'],['ゴール前','finishStage']] as const;
    const makeStages=(alt=false)=>keys.map(([label,key],i)=>({label,key,confidence:Math.max(58,90-i*7-(n>=16?5:0)-(alt?5:0)),horses:stageOrder(key,alt)}));
    const mainStages=makeStages(false), altStages=makeStages(true);
    const finish=mainStages[3].horses;
    const flowRank=new Map(finish.map((h:any,i:number)=>[h.id,i+1]));
    const advantage=[...baseRows].map((h:any)=>{
      const raw=(h._flow.finishStage-h._flow.turnStage)*0.35 + h._flow.agari*5 + (pace==='H'?(1-h._flow.style)*3:h._flow.style*1.5);
      return {...h,_flowEdge:raw,_flowRank:flowRank.get(h.id)};
    }).sort((a:any,b:any)=>b._flowEdge-a._flowEdge);
    const disadvantages=[...advantage].sort((a:any,b:any)=>a._flowEdge-b._flowEdge);
    const leader=mainStages[0].horses[0], mover=mainStages[2].horses[0], finisher=finish[0];
    const narrative=`${pace}ペース想定（展開AI独自判定 ${autoPace}${autoPace!==pace?` / 入力 ${pace}`:''}）。序盤は${leader?`${leader.umaban} ${leader.name}`:'先行勢'}が前を取りやすく、3〜4角では${mover?`${mover.umaban} ${mover.name}`:'追走力上位'}の進出を予測。ゴール前は${finisher?`${finisher.umaban} ${finisher.name}`:'末脚上位'}が最も浮上しやすい。`;
    return {pace,autoPace,mainStages,altStages,advantages:advantage.slice(0,3),disadvantages:disadvantages.slice(0,3),flowRank,narrative};
  };
  const flowPrediction = useMemo(() => calculateFlowPrediction(ranked,{surface,distance,paceType}),[ranked,track,surface,distance,going,paceType]);

  const flowReason = (h:any) => {
    if(!h?._flow) return '';
    const f=h._flow; const bits:string[]=[];
    if(f.start>=0.72) bits.push('スタート指数上位');
    if(f.style>=0.7) bits.push('前向きな脚質');
    if(f.chase>=0.72) bits.push('追走力上位');
    if(f.agari>=0.72) bits.push('上がり上位');
    if(f.distFit>=0.68) bits.push('距離適性');
    if(f.courseFit>=0.68) bits.push('コース適性');
    if(f.condition>=0.68) bits.push('状態面');
    if(f.training>=0.75) bits.push('調教良好');
    if(f.cBias>0.2) bits.push('コメントから前進気勢');
    if(f.cBias<0) bits.push('溜める示唆');
    return bits.slice(0,4).join('・') || '脚質・近走・適性を総合';
  };

  const parseResultOrder = (raw: string) => {
    const nums = String(raw || "").match(/\d{1,2}/g)?.map(Number) || [];
    if (nums.length !== 3) return { ok: false as const, message: "1着-2着-3着の馬番を3頭入力してください（例: 3-11-5）", order: [] as number[] };
    if (new Set(nums).size !== 3) return { ok: false as const, message: "同じ馬番は重複して入力できません", order: nums };
    const valid = new Set(ranked.map((h:any)=>Number(h.umaban)).filter(Number.isFinite));
    const invalid = nums.filter(n=>!valid.has(n));
    if (invalid.length) return { ok: false as const, message: `存在しない馬番があります: ${invalid.join(", ")}`, order: nums };
    return { ok: true as const, message: "", order: nums };
  };

  const resultTop3Of = actualHorses;

  const learningSummary = useMemo(() => {
    const completed = savedRaces.filter(eligibleRace);
    let topWin=0, topPlace=0, markedTop3=0, totalTop3=0, total=0, topTotal=0;
    completed.forEach((r)=>{
      const all=(r.horses||[]);
      const actual=resultTop3Of(r);
      if(actual.length<3) return;
      total += 1;
      totalTop3 += 3;
      const pred=predictionOrder(r);
      const top=predictionFavorite(r);
      if(top)topTotal++;
      const winner=actual.find((h:any)=>num(h.finish)===1);
      const actualIds=new Set(actual.map((h:any)=>String(h.id||h.umaban)));
      if(top && winner && String(top.id||top.umaban)===String(winner.id||winner.umaban)) topWin += 1;
      if(top && actualIds.has(String(top.id||top.umaban))) topPlace += 1;
      markedTop3 += actual.filter((h:any)=>predictionHorses(r).some(p=>String(p.umaban)===String(h.umaban)&&["◎","○","▲","△","☆"].includes(p.mark))).length;
    });
    return { total, topTotal, topWin, topPlace, markedTop3, totalTop3 };
  }, [savedRaces]);

  const calculateDataQuality = (ranked, oddsOn) => {
    const total = ranked.length;
    if (!total) return { score: 0, label: "未入力", issues: ["出走馬データがありません"], core: 0, training: 0, comments: 0 };
    const core = ranked.filter(h => [h._best,h._avg5,h._dist,h._course].filter(v=>v!==null).length >= 3).length;
    const training = ranked.filter(h => (h.trainingNote || num(h.trainingScore)!==null)).length;
    const comments = ranked.filter(h => String(h.comment||"").trim().length >= 8).length;
    const odds = ranked.filter(h => num(h.odds)!==null && num(h.ninki)!==null).length;
    const unknown=ranked.filter(h=>h._evaluationStatus!=="指数評価").length;
    const score = Math.round(clamp((core/total)*60 + (training/total)*20 + (comments/total)*20, 0, 100));
    const issues:string[]=[];
    if(core<total) issues.push(`主要指数不足 ${total-core}頭`);
    if(training<total) issues.push(`調教不足 ${total-training}頭`);
    if(comments<total) issues.push(`コメント不足 ${total-comments}頭`);
    if(unknown)issues.push(`補助評価・材料不足 ${unknown}頭`);
    if(oddsOn && odds<total) issues.push(`人気・オッズ不足 ${total-odds}頭`);
    return { score, label: score>=85?"良好":score>=65?"概ね良好":score>=45?"注意":"不足", issues, core, training, comments };
  };
  const dataQuality = useMemo(() => calculateDataQuality(ranked,effOddsOn), [ranked,effOddsOn]);

  const confidence = useMemo(()=>confidenceAssessment(ranked,dataQuality,savedRaces,experimentalOn),[ranked,dataQuality,savedRaces,experimentalOn]);

  const buyDecision = useMemo(()=>{
    const main=ranked.find(h=>h._autoMark==="◎" && h.mark!=="消");
    const unknown=ranked.filter(h=>h._evaluationStatus!=="指数評価").length;
    const eligible=savedRaces.filter(r=>eligibleRace(r)&&r.predictionSnapshot?.provenance==='prospective'&&r.modelVersion===MODEL_VERSION && !!r.experimentalOn===experimentalOn&&!!predictionFavorite(r));
    const wins=eligible.filter(r=>String(predictionFavorite(r)?.umaban)===resultNumbers(r)[0]).length;
    return {grade:main?confidence.grade:'-',label:!main?'判定待ち':unknown?'材料不足を含む候補':'予想候補',ticket:main?`◎ ${main.umaban}`:'未判定',reason:`${unknown}頭は補助評価または材料不足。同版の事前固定記録${eligible.length}件。購入・確定払戻の記録がないため収益性は未検証。`,historyN:eligible.length,historyWins:wins,historyWinRate:eligible.length?wins/eligible.length*100:0,breakEven:null,minOdds:null,main};
  },[ranked,confidence,savedRaces,experimentalOn]);

  const buildReview = reviewOf;

  // 保存レースの振り返り用: 固定した入力・設定のまま学習ON/OFFだけを切り替えて
  // 再計算し、◎が変わるかを示す参考表示。保存した予想そのものは変更しない。
  const learningImpactOf = (race:any) => {
    try {
      const snap = race?.predictionSnapshot;
      if (!snap?.horses?.length || !snap.settings?.weights) return null;
      const baseArgs:any = { horses: snap.horses, weights: snap.settings.weights, agariBonus: race.agariBonus, surface: race.surface, distance: race.distance, oddsOn: snap.settings.oddsOn, oddsStrength: race.oddsStrength, paceType: snap.settings.paceType, learned: snap.learned || {}, experimentalOn: !!snap.settings.experimentalOn, materialAdj: materialAdjustments(materialIndex,race,snap.horses) };
      const favoriteOf = (learningOn:boolean) => {
        const c = computeHorses({ ...baseArgs, learningOn });
        const r = rankHorses(c, { surface: race.surface, oddsOn: snap.settings.oddsOn, experimentalOn: !!snap.settings.experimentalOn });
        const f = r.find((h:any) => h._autoMark === "◎");
        return f ? { umaban: String(f.umaban), name: f.name || "" } : null;
      };
      const withLearning = favoriteOf(true);
      const withoutLearning = favoriteOf(false);
      if (!withLearning || !withoutLearning) return null;
      return { withLearning, withoutLearning, changed: withLearning.umaban !== withoutLearning.umaban };
    } catch { return null; }
  };

  const conditionStats = useMemo(()=>{
    const map=new Map<string,any>();
    savedRaces.filter(eligibleRace).forEach(r=>{
      const key=`${r.track} ${r.surface}${r.distance||''}m / ${r.raceClass}`;
      const actual=resultTop3Of(r);
      if(actual.length<3)return;
      const top=predictionFavorite(r);
      if(!top)return;
      const st=map.get(key)||{key,races:0,wins:0,places:0}; st.races++;
      const winner=actual.find((h:any)=>num(h.finish)===1);
      const actualIds=new Set(actual.map((h:any)=>String(h.id||h.umaban)));
      if(top&&winner&&String(top.id||top.umaban)===String(winner.id||winner.umaban))st.wins++;
      if(top&&actualIds.has(String(top.id||top.umaban)))st.places++;
      map.set(key,st);
    });
    return [...map.values()].sort((a,b)=>b.races-a.races);
  },[savedRaces]);

  const missAnalysis = useMemo(()=>{
    const rows:any[]=[];
    savedRaces.filter(eligibleRace).forEach((r:any)=>{
      const actual=resultTop3Of(r);
      if(actual.length<3)return;
      const pred=predictionOrder(r);
      const top=predictionFavorite(r);
      const winner=actual.find((h:any)=>num(h.finish)===1);
      if(!top||!winner||String(top.id||top.umaban)===String(winner.id||winner.umaban))return;
      const fields:any[]=[
        ['全体最高','best'],['ST','start'],['追走','oikake'],['上がり','agari'],['5走平均','avg5'],['前走','r1'],['調教','trainingScore']
      ];
      const diffs=fields.map(([label,key])=>{const a=num(top[key]),b=num(winner[key]);return a===null||b===null?null:{label,diff:b-a};}).filter(Boolean);
      rows.push({r,top,winner,diffs});
    });
    const agg=new Map<string,{label:string,n:number,sum:number,winnerHigher:number}>();
    rows.forEach((row:any)=>row.diffs.forEach((d:any)=>{
      const x=agg.get(d.label)||{label:d.label,n:0,sum:0,winnerHigher:0};
      x.n++;x.sum+=d.diff;if(d.diff>0)x.winnerHigher++;agg.set(d.label,x);
    }));
    const factors=[...agg.values()].map((x:any)=>({...x,avgDiff:x.sum/x.n,rate:x.winnerHigher/x.n})).sort((a:any,b:any)=>Math.abs(b.avgDiff)-Math.abs(a.avgDiff));
    return { misses:rows.length, factors, recent:rows.slice(0,12) };
  },[savedRaces]);

  const backtest = useMemo(()=>{
    const completed=savedRaces.filter(eligibleRace);
    let races=0, topRaces=0, win=0, place=0, top3Capture=0;
    completed.forEach(r=>{
      const actual=resultTop3Of(r);
      if(actual.length<3)return;
      const pred=predictionOrder(r);
      if(!pred.length)return; races++;
      const top=predictionFavorite(r);
      if(top)topRaces++;
      const winner=actual.find((h:any)=>num(h.finish)===1);
      const actualIds=new Set(actual.map((h:any)=>String(h.id||h.umaban)));
      if(top&&winner&&String(top.id||top.umaban)===String(winner.id||winner.umaban))win++;
      if(top&&actualIds.has(String(top.id||top.umaban)))place++;
      top3Capture += actual.filter((h:any)=>predictionHorses(r).some(p=>String(p.umaban)===String(h.umaban)&&['◎','○','▲','△','☆'].includes(p.mark))).length;
    });
    return {races,topRaces,win,place,top3Capture};
  },[savedRaces]);

  const shadowStats = useMemo(()=>aggregateShadowStats(savedRaces),[savedRaces]);

  const buildRaceSnapshot = (context, id: string = crypto.randomUUID(), previous: any = {}): any => {
    const {raceName,raceDate,raceNumber,scheduledStart,track,surface,distance,going,raceClass,paceType,learningOn,learned,weights,agariBonus,oddsOn,experimentalOn,decayScale,oddsStrength,confidence,dataQuality,flowPrediction,ranked}=context;
    const reference=buildContextReference(savedRaces,{raceDate,raceNumber,scheduledStart,track,surface,distance,going,paceType,environment:context.environment},ranked,horseArchive);
    return ({
    ...previous,
    runningTrendSnapshot:ranked.some(h=>h._runningTrendReasons?.length)?{file:ranked.find(h=>h._runningTrendFile)?._runningTrendFile,adjustments:ranked.filter(h=>h._runningTrendReasons?.length).map(h=>({umaban:h.umaban,points:h._runningTrendAdj,reasons:h._runningTrendReasons}))}:null,
    contextReference:reference,environment:context.environment||null,
    id,
    title: raceName.trim() || `${track} ${surface}${distance || ""}m ${raceClass}`.trim(),
    raceName,raceDate,raceNumber,scheduledStart,modelVersion:MODEL_VERSION,learnedSnapshot:{...learned},
    track,
    surface,
    distance,
    going,
    raceClass,
    paceType,
    learningOn,
    weights,
    agariBonus,
    oddsOn,experimentalOn,
    decayScale,
    oddsStrength,
    confidenceSnapshot: confidence,
    dataQualitySnapshot: dataQuality,
    flowSnapshot: flowPrediction ? { pace: flowPrediction.pace, autoPace: flowPrediction.autoPace, narrative: flowPrediction.narrative, stages: flowPrediction.mainStages.map((s:any)=>({label:s.label,confidence:s.confidence,horses:s.horses.map((h:any)=>({umaban:h.umaban,name:h.name}))})) } : null,
    horses: ranked.map((h) => ({ ...sanitizeHorseRecord(h,{track,surface,distance,raceClass}), mark: h.mark==="消"?"消":h._autoMark || "", predictedScore: h._winScore ?? h._selectionScore ?? h._finalScore })),
    // シャドー記録は本番印に影響しない。発走前・全頭実オッズのレースだけ記録する。
    shadowRecord: buildShadowRecord(ranked,{recordedAt:new Date().toISOString(),scheduledStart}),
    status: previous.status || "pending",
    savedAt: previous.savedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  };
  const currentRaceSnapshot = (id: string = crypto.randomUUID(), previous: any = {}): any => buildRaceSnapshot({environment:raceEnvironment,raceName,raceDate,raceNumber,scheduledStart,track,surface,distance,going,raceClass,paceType,learningOn,learned,weights,agariBonus,oddsOn,experimentalOn,decayScale,oddsStrength,confidence,dataQuality,flowPrediction,ranked},id,previous);

  // 一括保存・一括更新で共通の計算経路。最新市場データを反映して再計算する。
  // previous を渡すと id・savedAt・status を保持した更新用スナップショットになる。
  const computeBundleSnapshot = (bundle, previous: any = null) => {
    const r=bundle.race;
    const inputHorses=applyMarketToHorses(r.horses.map(h=>autoCompleteHorseFactors({...cleanHorse(h),id:crypto.randomUUID(),finish:'',mark:h.entryStatus==='取消'?'消':'',_sourceBundle:{acquiredAt:bundle.acquiredAt,sourceIds:bundle.sourceIds}},r)),latestMarketEntry(marketHistory,r));
    const effectiveWeights=weightsMigrated?weights:migrateWeights(weights);if(!weightsMigrated){setWeights(effectiveWeights);setWeightsMigrated(true);}const settings={...r,weights:effectiveWeights,agariBonus,oddsOn,oddsStrength,learningOn,learned,experimentalOn,decayScale};
    const batchComputed=computeHorses({...settings,horses:inputHorses,materialAdj:materialAdjustments(materialIndex,r,inputHorses)});
    const batchTrend=prepareRunningTrend(batchComputed,r,runningTrend,runningTrendOn);
    const batchRanked=rankHorses(batchTrend.horses,{...settings,runningTrendEnabled:batchTrend.applied});
    const quality=calculateDataQuality(batchRanked,oddsOn);
    const snapshot=previous
      ? buildRaceSnapshot({...settings,ranked:batchRanked,dataQuality:quality,confidence:confidenceAssessment(batchRanked,quality,savedRaces,experimentalOn),flowPrediction:calculateFlowPrediction(batchRanked,r)},previous.id,previous)
      : buildRaceSnapshot({...settings,ranked:batchRanked,dataQuality:quality,confidence:confidenceAssessment(batchRanked,quality,savedRaces,experimentalOn),flowPrediction:calculateFlowPrediction(batchRanked,r)});
    snapshot.predictionSnapshot=freezePrediction(snapshot);
    return snapshot;
  };

  const saveAllSourceRaces = async () => {
    if(!loaded || bulkSaveLock.current)return;
    bulkSaveLock.current=true;setBulkSaving(true);
    try {
      const rows=validateSourceCollection({type:'jra-ai-source-collection',version:1,bundles:sourceCollection});
      const plan=planBulkSave(rows,savedRaces,Date.now());
      if(!plan.pending.length){setSourceMessage(`新規保存 0件 ／ 保存済み ${plan.existing}件 ／ 発走済み・日時不明 ${plan.unavailable}件`);return;}
      const additions=plan.pending.map(bundle=>computeBundleSnapshot(bundle));
      // Calculation can cross a start time: never persist such a race as a new pre-race prediction.
      const finishedAt=Date.now();
      const ready=additions.filter(r=>Date.parse(r.scheduledStart)>finishedAt);
      const next=[...ready,...savedRaces];
      if(ready.length){
        await window.storage.set('jra-saved-races',JSON.stringify(next));
        setSavedRaces(next);
      }
      setSourceMessage(`一括保存完了：新規 ${ready.length}件 ／ 保存済み ${plan.existing}件 ／ 発走済み・日時不明 ${plan.unavailable+additions.length-ready.length}件。保存済みレースから確認できます。`);
    } catch(e) {
      setSourceMessage(`一括保存できませんでした：${e instanceof Error?e.message:'保存エラー'}。空き容量などを確認して再試行してください。`);
    } finally {bulkSaveLock.current=false;setBulkSaving(false);}
  };

  // 保存済み予想の一括更新（2026-12-12追加）。前夜に保存→朝にオッズだけ
  // 読み込んだ場合、保存スナップショットに市場ブレンド材料が無く🔥表示が
  // 出ないため、発走前・結果未入力の保存済みレースだけ最新市場データで
  // 再計算して更新する。旧スナップショットは predictionHistory に残す。
  const updateSavedSourceRaces = async () => {
    if(!loaded || bulkSaveLock.current)return;
    bulkSaveLock.current=true;setBulkSaving(true);
    try {
      const rows=validateSourceCollection({type:'jra-ai-source-collection',version:1,bundles:sourceCollection});
      const plan=planBulkUpdate(rows,savedRaces,Date.now());
      const updates=new Map();
      for(const {bundle,saved} of plan.targets){
        const snapshot=computeBundleSnapshot(bundle,saved);
        snapshot.predictionHistory=[...(Array.isArray(saved.predictionHistory)?saved.predictionHistory:[]),
          ...(saved.predictionSnapshot?[{replacedAt:new Date().toISOString(),predictionSnapshot:saved.predictionSnapshot}]:[])];
        updates.set(saved.id,snapshot);
      }
      // Calculation can cross a start time: never update such a race after post.
      const finishedAt=Date.now();
      let updated=0, lateSkipped=0;
      const next=savedRaces.map(race=>{
        const snapshot=updates.get(race.id);
        if(!snapshot)return race;
        if(Date.parse(snapshot.scheduledStart)<=finishedAt){lateSkipped++;return race;}
        updated++;return snapshot;
      });
      if(updated){
        await window.storage.set('jra-saved-races',JSON.stringify(next));
        setSavedRaces(next);
      }
      setSourceMessage(`一括更新完了：更新 ${updated}件 ／ スキップ 発走済み・日時不明 ${plan.unavailable+lateSkipped}件・結果入力済み ${plan.completed}件・保存なし ${plan.noSaved}件。保存済みレースから確認できます。`);
    } catch(e) {
      setSourceMessage(`一括更新できませんでした：${e instanceof Error?e.message:'保存エラー'}。空き容量などを確認して再試行してください。`);
    } finally {bulkSaveLock.current=false;setBulkSaving(false);}
  };

  const saveRaceForLater = () => {
    if (!horses.length) { flash("先に出走馬を解析してください"); return; }
    const usable = horses.filter((h) => h.name || h.umaban);
    if (!usable.length) { flash("保存できるレース情報がありません"); return; }
    if(!/^\d{4}-\d{2}-\d{2}$/.test(raceDate)||!/^([1-9]|1[0-2])$/.test(raceNumber)){flash("開催日とレース番号（1〜12）を入力してください");return;}
    if(scheduledStart && new Date(Date.parse(scheduledStart)+9*3600000).toISOString().slice(0,10)!==raceDate){flash("開催日と発走日時の日本日付が一致していません");return;}
    const existing = savedRaces.find((r) => r.id === activeSavedRaceId);
    if(existing?.status==='completed'){flash("結果済みの固定予想は変更できません。結果修正から着順を訂正できます");return;}
    if(existing?.scheduledStart && Date.now()>=Date.parse(existing.scheduledStart)){flash("発走時刻後の予想は上書きできません");return;}
    const identity=eventKey({raceDate,track,raceNumber});
    if(identity && savedRaces.some(r=>r.id!==existing?.id && eventKey(r)===identity)){flash("同じ開催日・競馬場・Rが保存済みです。既存レースを開いてください");return;}
    const id = existing?.id || crypto.randomUUID();
    const snapshot = currentRaceSnapshot(id, existing || {});
    snapshot.status = "pending";
    snapshot.predictionSnapshot=freezePrediction(snapshot);
    setSavedRaces((prev) => migrateRaces([snapshot, ...prev.filter((r) => r.id !== id)]));
    setActiveSavedRaceId(id);
    setResultEntryMode(false);
    flash(existing ? "保存済みレースを更新しました" : "解析結果を保存しました");
  };

  const loadSavedRace = (race: any, forResult = false) => {
    setRaceEnvironment(race.environment||null);
    setRaceName(race.raceName || "");setRaceDate(race.raceDate||"");setRaceNumber(race.raceNumber||"");setScheduledStart(race.scheduledStart||"");
    setTrack(race.track || "東京");
    setSurface(race.surface || "芝");
    setDistance(race.distance || "");
    setGoing(race.going || "良");
    setRaceClass(race.raceClass || "3勝");
    setPaceType(race.paceType || "M");
    if (race.weights) setWeights(race.weights);
    if (race.agariBonus !== undefined) setAgariBonus(race.agariBonus);
    if (race.oddsOn !== undefined) setOddsOn(race.oddsOn);setExperimentalOn(race.experimentalOn===true);
    if (race.decayScale !== undefined) setDecayScale(race.decayScale);
    if (race.oddsStrength !== undefined) setOddsStrength(race.oddsStrength);
    setHorses(applyMarketToHorses((race.horses || []).map((h) => ({ ...sanitizeHorseRecord(h), finish: h.finish || "" })),latestMarketEntry(marketHistory,race)));
    setActiveSavedRaceId(race.id);
    setResultEntryMode(forResult);
    setAppPage(forResult?"results":"prediction");
    if (forResult) {
      const existingOrder=(race.horses||[]).filter((h:any)=>{const f=num(h.finish); return f!==null&&f>=1&&f<=3;}).sort((a:any,b:any)=>num(a.finish)-num(b.finish)).map((h:any)=>h.umaban).join("-");
      setResultOrderInput(existingOrder);
    } else {
      setResultOrderInput("");
    }
    setSavedRacesOpen(false);
    if (forResult) {
      // Reactの描画完了を待ってから、結果入力欄へ確実に移動して入力欄へフォーカス。
      requestAnimationFrame(() => {
        setTimeout(() => {
          const panel = document.getElementById("result-entry-panel");
          panel?.scrollIntoView({ behavior: "smooth", block: "start" });
          setTimeout(() => document.getElementById("result-order-input")?.focus({ preventScroll: true }), 350);
        }, 180);
      });
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    flash(forResult ? "保存済みレースを読み込みました。1着-2着-3着の馬番を入力してください" : "保存済みレースを読み込みました");
  };

  const deleteSavedRace = (id: string) => {
    if (!confirm("この保存済みレースを削除しますか？")) return;
    installReplay(savedRaces.filter(r=>r.id!==id));
    if (activeSavedRaceId === id) {
      setActiveSavedRaceId(null);
      setResultEntryMode(false);
    }
    flash("保存済みレースを削除しました");
  };

  const installReplay = (records:any[]) => {
    const replay=replayLearning(records,DEFAULT_LEARNED,learnFromRace);
    setLearned(replay.next);setHistoryCount(replay.count);setLearningHistory(replay.history);setSavedRaces(replay.races);
    return replay;
  };
  const saveResultAndLearn = () => {
    const active=savedRaces.find(r=>r.id===activeSavedRaceId);
    if(!active){flash("保存済みレースから対象を開いてください");return;}
    if(active.scheduledStart && Date.now()<Date.parse(active.scheduledStart)){flash("発走時刻前のため結果は登録できません");return;}
    const raw=String(resultOrderInput).normalize('NFKC').trim();
    const candidate={...active,resultOrder:raw};const order=resultNumbers(candidate);
    if(order.length!==3){flash("対象レースの異なる馬番3頭を入力してください（例 3-11-5）");return;}
    const keepImported=active.resultImport&&resultNumbers(active).join('-')===order.join('-');
    const updated={...active,learningEnabledAtResult:learningOn,status:'completed',completedAt:active.completedAt||new Date().toISOString(),resultOrder:order.join('-'),
      resultImport:keepImported?active.resultImport:null,resultPayouts:keepImported?active.resultPayouts:[],
      resultImportHistory:!keepImported&&active.resultImport?[...(active.resultImportHistory||[]),{...active.resultImport,payouts:active.resultPayouts,correctedAt:new Date().toISOString()}]:active.resultImportHistory,
      horses:keepImported?active.horses:active.horses.map(h=>({...h,finish:order.includes(String(h.umaban))?String(order.indexOf(String(h.umaban))+1):''}))};
    const records=[updated,...savedRaces.filter(r=>r.id!==active.id)];
    installReplay(records);
    startNewRace(false);setSavedRacesOpen(true);
    flash("固定予想を保持して結果を保存しました。矛盾・重複候補は学習と成績から除外します");
  };
  const importResultFile = () => {
    const input=document.createElement("input");input.type="file";input.accept="application/json,.json";
    input.onchange=async()=>{try{
      const file=input.files?.[0];if(!file)return;
      const data=validateResultCollection(JSON.parse(await file.text()));
      planResultImport(savedRaces,data);
      setResultImportData(data);setResultImportMessage("照合結果を確認して「結果を反映する」を押してください。");
    }catch(e){setResultImportData(null);setResultImportMessage(e instanceof Error?e.message:"結果ファイルを読み込めませんでした");}};
    input.click();
  };
  const applyResultFile = async () => {
    if(!resultImportData)return;
    try {
      const plan=planResultImport(savedRaces,resultImportData);
      if(!plan.updated){setResultImportMessage("新しく反映できる結果はありません。");return;}
      const replay=replayLearning(plan.records,DEFAULT_LEARNED,learnFromRace);
      await window.storage.set("jra-saved-races",JSON.stringify(replay.races));
      setLearned(replay.next);setHistoryCount(replay.count);setLearningHistory(replay.history);setSavedRaces(replay.races);
      setResultImportMessage(`${plan.updated}レースの結果を保存し、回顧・学習を更新しました。${plan.report.filter(r=>r.status==='skip').length}レースは確認が必要です。`);
      setSavedRacesOpen(true);
    } catch(e){setResultImportMessage(e instanceof Error?e.message:"保存できませんでした。再度お試しください。");}
  };
  const relearnAllCompleted = () => {
    const replay=installReplay(savedRaces);
    flash(`整合性確認後の${replay.count}レースで学習を再構築しました。除外${replay.races.filter(r=>r.integrity?.quarantined).length}件`);
  };

  useEffect(()=>{
    if(loaded && savedRaces.length && savedRaces.some(r=>r.learningRebuiltVersion!==MODEL_VERSION)) installReplay(savedRaces);
  },[loaded,savedRaces]);
  const integrityStats=useMemo(()=>evaluateRecords(savedRaces),[savedRaces]);

  const correctRaceIdentity = () => {
    if(!activeSavedRaceId||!raceDate||!/^([1-9]|1[0-2])$/.test(raceNumber)){flash("対象レースの開催日とRを入力してください");return;}
    const previous=savedRaces.find(r=>r.id===activeSavedRaceId);
    if(previous && previous.track!==track){flash("保存元と競馬場が異なります。対象を開き直してください");return;}
    installReplay(savedRaces.map(r=>r.id===activeSavedRaceId?{...r,raceDate,raceNumber,identityCorrections:[...(r.identityCorrections||[]),{at:new Date().toISOString(),before:{raceDate:r.raceDate,raceNumber:r.raceNumber},after:{raceDate,raceNumber}}]}:r));
    flash("開催情報を訂正し、重複・矛盾を再確認しました");
  };

  const setW = (key, val) => setWeights((w) => ({ ...w, [key]: Number(val) }));

  const scrollToSection = (id: string) => {
    const destination:AppPage = ["buy-decision","marked-summary","race-flow"].includes(id)?"prediction":"input";
    setAppPage(destination);
    setTimeout(() => {const element=document.getElementById(id);const details=element?.closest("details");if(details)details.open=true;element?.scrollIntoView({ behavior: "smooth", block: "start" });}, 30);
  };

  const colHeaderCls = "px-2 py-2 text-xs font-bold text-gray-600 whitespace-nowrap border-b border-gray-300";
  const cellBase = "px-2 py-1.5 text-sm text-center border-b border-gray-100 whitespace-nowrap";

  return (
    <div className={`${nightMode?"dark-app":"light-app"} min-h-screen app-shell pb-16`}>
<header className="app-header"><div className="app-brand"><PixelHorse />JRA タイム指数予想帳</div><div className="app-header-meta">中央競馬対応版</div><button type="button" className="app-theme-toggle" onClick={()=>setNightMode(v=>!v)} aria-label={nightMode?"昼表示に切り替え":"夜表示に切り替え"}>{nightMode?"☀ 昼表示":"☾ 夜表示"}</button>{status && <div role="status" className="app-status">{status}</div>}</header>
{isDeploymentUrl && (
        <div className="mx-3 mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
          <div className="font-black">⚠ このURLはDeployment固有URLです</div>
          <div className="mt-1">保存データはURLごとに別になります。普段は固定のProductionドメインから開いてください。古いDeploymentのデータは、その古いURLを開いて「全データ保存」→固定URLで「全データ読込」で移せます。</div>
        </div>
      )}
{bulkSaving&&<div role="dialog" aria-modal="true" aria-label="一括保存中" className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/90 text-white"><div role="status">全レースの予想を保存しています。画面を閉じずにお待ちください。</div></div>}
{(raceName || horses.length>0) && <div className="app-race-context"><span>{raceDate || "開催日未入力"} · {track}{raceNumber ? " "+raceNumber+"R" : ""}</span><strong>{raceName || "レース名未入力"}</strong><span>{surface}{distance}m · {horses.length}頭</span></div>}
{appPage==="input" && <main id="page-input" role="tabpanel" aria-labelledby="tab-input" className="app-page" tabIndex={-1}>
<div className="app-page-heading"><h1>予想データを入力</h1><p>ファイルの読み込み・レース選択・出走馬の編集</p></div>
<div className="mx-3 mt-3 rounded-lg border border-emerald-700 p-3 text-xs">
        <div className="rounded border border-sky-500 p-3 mb-3">
          <div className="text-sm font-black mb-1">オッズだけ読み込む</div><p className="text-xs mb-2">朝オッズだけの軽いJSONを読み込み、単勝オッズ・人気を予想計算へ反映します。先に予想ファイルを読み込んでから使ってください。保存済みの印は自動では書き換えません（下の「保存済み予想を一括更新」で反映できます）。</p><button disabled={!marketReady} onClick={importMarketFile} className="rounded bg-sky-700 px-3 py-2 font-bold">オッズだけファイルを選ぶ</button>
          <p className="text-xs mt-2">履歴 {marketHistory.length}件 ／ 30分間隔の取得目安：{savedRaces.filter(r=>marketDue(r,marketHistory,marketClock)).map(r=>`${r.track}${r.raceNumber}R`).join('、')||'なし'}</p>
          <FoldSection plain className="mt-2" title="オッズだけ読み込みの詳細・履歴" sub="仕組みの説明と直近の取り込み履歴" defaultOpen={marketHistory.length>0}>
            <p className="text-xs">単勝オッズ・人気・取得時刻を別保存し、表示中のレース／取得データ／一括保存時の予想計算へ反映します。保存済みレースの印・スナップショットは自動では書き換えず、「保存済み予想を一括更新」を押したときだけ発走前・結果未入力のレースを更新します。バックグラウンドでの自動取得はしません。</p>
            {marketHistory.length===0 && <p className="text-xs mt-2">取り込み履歴はまだありません。</p>}
            {marketHistory.slice(-5).reverse().map((e,i)=><p key={i} className="text-xs mt-1">{e.raceDate} {e.track}{e.raceNumber}R：{marketReadiness(e)} ／ オッズ {e.snapshot.counts.withOdds}/{e.snapshot.counts.starters}頭 ／ {e.snapshot.capturedAt||'取得時刻不明'}{e.snapshot.issues.length?' ／ '+e.snapshot.issues.join('、'):''}{e.snapshot.missingReason?' ／ '+e.snapshot.missingReason:''}</p>)}
          </FoldSection>
          {marketMessage&&<p role="status" className="text-sm whitespace-pre-wrap mt-2">{marketMessage}</p>}
        </div>
        <button disabled={bulkSaving} onClick={importAutoSource} className="rounded bg-emerald-700 px-3 py-2 font-bold">取得データを読み込む</button>
        <div className="mt-2">まとめて取得したJSONを1回読み込み、レースを選んで使えます。過去の予想・結果は保持します。</div>
        {sourceCollection.length>0&&<div className="mt-3 flex flex-wrap gap-2">
          <label className="w-full">取得済み {sourceCollection.length}レース
            <select aria-label="取得済みレース" value={sourceSelection} onChange={e=>setSourceSelection(e.target.value)} className="mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-3 text-base">
              {sourceCollection.map(b=><option key={sourceRaceKey(b)} value={sourceRaceKey(b)}>{b.race.raceDate} {b.race.track}{b.race.raceNumber}R {b.race.raceName}（{b.race.horses.length}頭）</option>)}
            </select>
          </label>
          <button disabled={bulkSaving} onClick={openSelectedSource} className="rounded bg-emerald-700 px-3 py-2 font-bold">選んだレースを開く</button>
          <button disabled={!loaded || bulkSaving} onClick={saveAllSourceRaces} className="rounded bg-indigo-600 px-3 py-3 font-bold text-white disabled:opacity-50">{bulkSaving?'処理中…':'未保存の全レースを予想・保存'}</button>
          <button disabled={!loaded || bulkSaving} onClick={updateSavedSourceRaces} className="rounded bg-amber-600 px-3 py-3 font-bold text-white disabled:opacity-50">{bulkSaving?'処理中…':'保存済み予想を一括更新（発走前のみ）'}</button>
          <FoldSection plain className="w-full" title="取得データの注記・取得日時" defaultOpen={false}>
            <div className="text-xs leading-relaxed">現在の評価設定でまとめて保存します。保存済み・発走済みのレースはスキップします。一括更新は、発走前・結果未入力の保存済みレースだけを最新オッズで再計算して更新します（旧予想は履歴に残ります。発走済み・結果入力済みは更新しません）。</div>
            {sourceCollection.find(b=>sourceRaceKey(b)===sourceSelection)?.notes?.map((note,i)=><div key={i} className="mt-1 text-xs leading-relaxed text-amber-300">{note}</div>)}
            <div className="mt-1 text-xs leading-relaxed">取得日時（日本時間）：{new Date(sourceCollection.find(b=>sourceRaceKey(b)===sourceSelection)?.acquiredAt).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})}。オッズ・馬体重・馬場は取得時点の情報です。</div>
          </FoldSection>
        </div>}
        {sourceMessage&&<div role="status" className="mt-3 whitespace-pre-wrap">{sourceMessage}</div>}
      </div>
{horses.some(h=>Object.keys(h._rawRepairs||{}).some(k=>!k.startsWith('_'))) && <div className="mx-3 mt-3 text-xs text-amber-500">数値欄に文字混入があった馬があります。該当値は評価から外しました。出馬表・指数表を確認して再入力してください。</div>}
<div id="race-info" className="bg-white mx-3 mt-3 scroll-mt-24 rounded-xl shadow-sm border border-gray-200 p-3">
        <div className="mb-2 flex items-center justify-between"><div className="text-sm font-black text-gray-800">レース情報</div><button onClick={()=>scrollToSection("bulk-input")} className="rounded-lg bg-emerald-50 px-2.5 py-1 text-[10px] font-black text-emerald-700">入力へ ↓</button></div>
        <div className="grid grid-cols-2 gap-2 mb-2">
          <label className="text-xs">開催日<input type="date" value={raceDate} onChange={e=>setRaceDate(e.target.value)} className="w-full border rounded p-1" /></label>
          <label className="text-xs">レース番号<input type="number" min="1" max="12" value={raceNumber} onChange={e=>setRaceNumber(e.target.value)} className="w-full border rounded p-1" /></label>
          <label className="col-span-2 text-xs">発走日時（日本時間・事前検証に使用）<input type="datetime-local" value={scheduledStart?new Date(Date.parse(scheduledStart)+9*3600000).toISOString().slice(0,16):''} onChange={e=>setScheduledStart(e.target.value?new Date(e.target.value+':00+09:00').toISOString():'')} className="w-full border rounded p-1" /></label>

          <input
            value={raceName}
            onChange={(e) => setRaceName(e.target.value)}
            placeholder="レース名（例: 函館記念）"
            className="col-span-2 border border-gray-300 rounded px-2 py-1.5 text-sm"
          />
          <select value={track} onChange={(e) => setTrack(e.target.value)} className="border border-gray-300 rounded px-2 py-1.5 text-sm">
            {JRA_TRACKS.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <div className="flex gap-1">
            <button
              onClick={() => setSurface("芝")}
              className={`flex-1 rounded px-2 py-1.5 text-sm font-bold border ${surface === "芝" ? "bg-green-600 text-white border-green-600" : "border-gray-300 text-gray-500"}`}
            >芝</button>
            <button
              onClick={() => setSurface("ダート")}
              className={`flex-1 rounded px-2 py-1.5 text-sm font-bold border ${surface === "ダート" ? "bg-amber-800 text-white border-amber-800" : "border-gray-300 text-gray-500"}`}
            >ダート</button>
          </div>
          <input
            value={distance}
            onChange={(e) => setDistance(e.target.value)}
            placeholder="距離(m) 例: 2000"
            className="border border-gray-300 rounded px-2 py-1.5 text-sm"
          />
          <select value={going} onChange={(e) => setGoing(e.target.value)} className="border border-gray-300 rounded px-2 py-1.5 text-sm">
            {GOINGS.map((x) => <option key={x}>{x}</option>)}
          </select>
          <select value={raceClass} onChange={(e) => setRaceClass(e.target.value)} className="border border-gray-300 rounded px-2 py-1.5 text-sm">
            {RACE_CLASSES.map((x) => <option key={x}>{x}</option>)}
          </select>
          <select value={paceType} onChange={(e) => setPaceType(e.target.value)} className="border border-gray-300 rounded px-2 py-1.5 text-sm">
            {PACE_TYPES.map((x) => <option key={x} value={x}>展開 {x}</option>)}
          </select>
        </div>
        {CLASS_CONFIDENCE[raceClass] && (
          <div className="mt-2 text-[11px] text-gray-500">
            クラス目安（過去実績ベースの参考値・予想計算には未使用）: {CLASS_CONFIDENCE[raceClass].label}の◎3着内率は {CLASS_CONFIDENCE[raceClass].rate}%（2026年10〜12月の保存 {CLASS_CONFIDENCE[raceClass].n}レースで実測）
            {CLASS_CONFIDENCE[raceClass].n < 30 ? " ※件数が少ないため参考値" : ""}
          </div>
        )}
        {surface === "芝" && (
          <label className="flex items-center gap-2 text-xs text-gray-600">
            <input type="checkbox" checked={agariBonus} onChange={(e) => setAgariBonus(e.target.checked)} />
            芝レース: 上がり指数を追加考慮（末脚重視）
          </label>
        )}
      </div>
<div className="app-actions mx-3 mt-3">
<button type="button" onClick={()=>startNewRace(true)} className="app-action">＋ 新しいレース</button>
<button type="button" onClick={addHorse} className="app-action">＋ 1頭追加</button>
<button type="button" onClick={()=>setImportOpen(v=>!v)} className="app-action">一括貼り付け</button>
<button type="button" onClick={doExport} className="app-action">JSON書き出し</button>
{!resultEntryMode && <button type="button" onClick={autoCompleteCurrentHorses} className="app-action">不足項目を補完</button>}
<button type="button" onClick={saveRaceForLater} className="app-action app-action-primary" disabled={resultEntryMode}>レースを保存</button>
<button type="button" onClick={()=>openPage("prediction")} className="app-action">AI予想を見る →</button>
{horses.length>0 && <button type="button" onClick={clearAll} className="app-action">入力を全削除</button>}
</div>
{importOpen && (
        <div className="bg-white mx-3 mt-2 rounded-lg shadow-sm border border-gray-200 p-3">
          <div className="text-xs text-gray-500 mb-1">
            列順: 馬番,予想印,馬名,全体,スタート,追走,上がり,5走平均,距離,コース,3走,2走,前走,性齢,斤量,騎手。
            「タイム指数マスター」画面のコピーをそのまま貼り付けてOK（改行が崩れても「牡4」等の性齢を目印に自動補正します。前後に余計な文章が混ざっても大丈夫です）
          </div>
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            rows={6}
            className="w-full border border-gray-300 rounded p-2 text-xs font-mono"
            placeholder="1	--	ボーンディスウェイ	101	97	96	107	97	109	102	89	96	100	牡7	56.0	丸山元気"
          />
          <div className="flex gap-2 mt-2">
            <button onClick={runBulkImport} className="bg-green-600 text-white text-xs font-bold px-3 py-2 rounded">取り込む</button>
            <button onClick={() => setImportOpen(false)} className="text-xs text-gray-500 px-3 py-2">閉じる</button>
          </div>
        </div>
      )}
{exportText && (
        <div className="bg-white mx-3 mt-2 rounded-lg shadow-sm border border-gray-200 p-3">
          <textarea value={exportText} onChange={(e) => setExportText(e.target.value)} rows={6} className="w-full border border-gray-300 rounded p-2 text-xs font-mono" />
          <div className="flex gap-2 mt-2">
            <button onClick={copyExport} className="bg-blue-700 text-white text-xs font-bold px-3 py-2 rounded">コピー</button>
            <button onClick={doImportJson} className="bg-green-600 text-white text-xs font-bold px-3 py-2 rounded">このJSONを読み込む</button>
            <button onClick={() => setExportText("")} className="text-xs text-gray-500 px-3 py-2">閉じる</button>
          </div>
        </div>
      )}
<div id="bulk-input" className="mx-3 mt-3 scroll-mt-24 overflow-hidden rounded-2xl border border-emerald-200 bg-white shadow-sm">
        <button onClick={()=>setScanOpen((v)=>!v)} className="flex w-full items-center justify-between bg-emerald-50 px-4 py-3 text-left">
          <div><div className="font-black text-emerald-900">📝 テキスト一括入力</div><div className="mt-0.5 text-[11px] text-emerald-700">各サイトの表示内容をコピーして、対応する欄へそのまま貼り付けます</div></div>
          <span className="text-emerald-700">{scanOpen ? "▲" : "▼"}</span>
        </button>
        {scanOpen && <div className="p-3">
          <label className="block mb-3 text-sm"><input type="checkbox" checked={useNetFallback} onChange={e=>setUseNetFallback(e.target.checked)}/> 調教・コメントをnetkeibaで一時代用（通常は競馬ブック）</label>
          {useNetFallback && <p className="mb-3 text-sm">調教は「前走」付きの馬番・馬名から貼り付け。コメントは馬番・馬名・担当者・Q行・本文の順です。空欄は既存コメントを消さず保持します。JSONでは未取得を明示できます。</p>}
          <div className="mb-3 rounded-xl bg-emerald-50 p-3 text-[11px] leading-relaxed text-emerald-900"><span className="font-black">入力はこの順番で上から貼るだけ。</span> 最後に「テキストを一括反映」を押すと、そのまま全頭評価へ移動します。</div>
          <div className="grid gap-3 lg:grid-cols-2">
            {SCAN_TYPES.map(([type,label,desc], index)=><div key={type} className="rounded-xl border border-gray-200 bg-gray-50 p-3 shadow-sm">
              <div className="flex items-center gap-2"><span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-[11px] font-black text-white">{index+1}</span><div className="text-xs font-black text-gray-800">{label}</div></div>
              <div className="mb-1 mt-0.5 text-[10px] text-gray-500">{desc}</div>
              <textarea
                rows={type === "details" ? 12 : type === "comment" ? 8 : 6}
                value={scanText[type]}
                onChange={(e)=>setScanText((v)=>({...v,[type]:e.target.value}))}
                placeholder={`${label}のテキストを貼り付け`}
                className="w-full rounded-lg border border-gray-300 bg-white p-2 text-[11px] font-mono outline-none focus:border-emerald-500"
              />
            </div>)}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={()=>{
              // 「出馬表」はそのレースのマスターとして扱う。前レースの horses を土台にすると、
              // 次レースで馬番が同じだけの別馬へ指数・コメント等が残るため、まず空配列から構築する。
              // 解析が5頭未満しか成功しなかった場合だけ反映を止め、既存データ自体は保護する。
              const before = horses.map(h=>({...h}));
              const usableBefore = before.filter((h)=>h.umaban && h.name && !["--","取消","馬名"].includes(String(h.name).trim()));
              let next = before.map(h=>({...h}));
              if(scanText.race) {
                let fresh:any[] = [];
                fresh=parseRaceText(scanText.race,fresh);
                // 通常の出馬表欄へ詳細版を貼った場合も自動で拾う。
                fresh=parseDetailRaceText(scanText.race,fresh);
                const freshValid=fresh.filter((h:any)=>h.umaban && h.name && !["--","取消","馬名"].includes(String(h.name).trim()));
                if(freshValid.length>0 && freshValid.length<5){
                  flash(`⚠️ 出馬表から${freshValid.length}頭しか認識できませんでした。前レース混入防止のため反映を中止しました`);
                  return;
                }
                if(freshValid.length>=5) next=fresh;
              }
              try {
                if(scanText.standard) next=parseIndexText(scanText.standard,next,false);
                if(scanText.recent) next=parseIndexText(scanText.recent,next,true);
              } catch(e) {flash(e instanceof Error?e.message:"指数形式を確認してください");return;}
              if(scanText.pace) parsePaceText(scanText.pace);
              try {
                if(scanText.comment) next=useNetFallback?parseNetkeibaComments(scanText.comment,next).horses:parseCommentText(scanText.comment,next);
                if(scanText.training) next=useNetFallback?parseNetkeibaTraining(scanText.training,next).horses:parseTrainingText(scanText.training,next);
                if(useNetFallback) next=next.map(h=>h.comment?h:{...h,commentSource:'netkeiba',commentSourceStatus:'unavailable'});
              } catch(e) {flash(e instanceof Error?e.message:"代用データを確認してください");return;}
              if(scanText.details) next=parseDetailRaceText(scanText.details,next);

              const validBefore = usableBefore;
              const validNext = next.filter((h)=>h.umaban && h.name && h.name !== "--" && h.name !== "取消");
              // 既に全頭がいる状態で入力後に頭数が大幅減するのは異常。反映を中止する。
              if (validBefore.length >= 5 && validNext.length < Math.max(5, Math.ceil(validBefore.length * 0.6))) {
                flash(`⚠️ 頭数異常を検出（${validBefore.length}頭→${validNext.length}頭）。全頭データを保護して反映を中止しました`);
                return;
              }
              // 新規レースでも1〜4頭しか認識できない場合は、壊れた予想を作らない。
              if (validBefore.length === 0 && validNext.length > 0 && validNext.length < 5) {
                flash(`⚠️ ${validNext.length}頭しか認識できませんでした。入力形式を確認してください（データは反映していません）`);
                return;
              }
              setHorses(next);
              flash(`${validNext.length}頭へテキストを反映しました`);
              scrollToSection("horse-evaluation");
            }} className="rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-black text-white shadow">テキストを一括反映</button>
            <button onClick={()=>setScanText({race:"",standard:"",recent:"",pace:"",comment:"",training:"",details:""})} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-gray-600">入力欄をクリア</button>
          </div>
          <div className="mt-2 text-[10px] leading-relaxed text-gray-500">入力できない欄は空のままでOKです。「出馬表（詳細）」では、脚質・近5走通過順・当該距離/コース/道悪実績・馬体増減・騎手コンビ・休養・パドックを自動抽出します。実績指数は小標本を50へ縮め、1戦だけの好走を過大評価しません。</div>
        </div>}
      </div>
<FoldSection className="mx-3 mt-3" title="⚖️ 馬体重だけ後から反映" sub="事前予想後、馬体重発表時に一覧を貼るだけ。増減を反映して全頭を自動再計算します。" defaultOpen={false}>
          <textarea
            rows={4}
            value={bodyWeightText}
            onChange={(e)=>setBodyWeightText(e.target.value)}
            placeholder={"JRA等の出馬表をそのまま貼り付けOK\n例: 馬番・馬名・騎手・オッズ・人気・馬体重が混ざった一覧"}
            className="w-full rounded-lg border border-gray-300 bg-white p-2 text-[11px] font-mono outline-none focus:border-sky-500"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button onClick={applyBodyWeights} className="rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-black text-white shadow">馬体重を反映・再計算</button>
            <button onClick={()=>setBodyWeightText("")} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-gray-600">クリア</button>
          </div>
          <div className="mt-2 text-[10px] leading-relaxed text-gray-500">出馬表をそのまま貼り付けできます。馬番と馬体重・増減だけを自動抽出し、馬名・騎手・オッズ・人気・タイム指数・調教・コメント等は上書きしません。</div>
      </FoldSection>
<div id="horse-evaluation" className="mx-3 mt-3 scroll-mt-24">
        <div className="mb-2 flex items-center justify-between gap-2"><div><div className="text-sm font-black text-gray-800">全頭評価・編集</div><div className="text-[10px] text-gray-500">横にスワイプして各指数を確認できます</div></div><button onClick={()=>scrollToSection("buy-decision")} className="shrink-0 rounded-lg bg-emerald-600 px-3 py-2 text-[11px] font-black text-white shadow-sm">AI予想を見る →</button></div>
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-x-auto">
        <table className="min-w-full border-collapse">
          <thead>
            <tr className="bg-gray-50">
              <th className={colHeaderCls}>枠 / 馬番</th>
              <th className={colHeaderCls}>印</th>
              <th className={colHeaderCls}>馬名</th>
              <th className={colHeaderCls}>性齢</th>
              <th className={colHeaderCls}>斤量</th>
              <th className={colHeaderCls}>騎手</th>
              <th className={colHeaderCls}>全体</th>
              <th className={colHeaderCls}>ST</th>
              <th className={colHeaderCls}>追走</th>
              <th className={colHeaderCls}>上がり</th>
              <th className={colHeaderCls}>5走平均</th>
              <th className={colHeaderCls}>距離</th>
              <th className={colHeaderCls}>コース</th>
              <th className={colHeaderCls}>3走</th>
              <th className={colHeaderCls}>2走</th>
              <th className={colHeaderCls}>前走</th>
              <th className={colHeaderCls}>オッズ</th>
              <th className={colHeaderCls}>人気</th>
              <th className={colHeaderCls}>脚質</th>
              <th className={colHeaderCls}>調教</th>
              <th className={colHeaderCls}>馬場</th>
              <th className={colHeaderCls}>クラス</th>
              <th className={colHeaderCls}>騎手</th>
              <th className={colHeaderCls}>枠</th>
              <th className={colHeaderCls}>馬体増減</th>
              <th className={colHeaderCls}>血統</th>
              <th className={colHeaderCls}>状態</th>
                            <th className={colHeaderCls}>総合指数</th>
              <th className={colHeaderCls}></th>
            </tr>
          </thead>
          <tbody>
            {ranked
              .slice()
              .sort((a, b) => Number(a.umaban || 0) - Number(b.umaban || 0))
              .map((h) => {
                const totalStarters = Math.max(...ranked.map((x:any)=>Number(x.umaban)||0), ranked.length || 0);
                const waku = h.umaban && !Number.isNaN(Number(h.umaban)) ? wakuOf(h.umaban, totalStarters) : null;
                const wc = waku ? WAKU_COLORS[waku] : { bg: "#eee", text: "#999", border: "#ccc" };
                return (
                  <tr key={h.id} className="hover:bg-gray-50">
                    <td className={cellBase}>
                      <div className="flex items-center justify-center gap-1">
                        <span
                          className="inline-flex h-6 min-w-6 items-center justify-center rounded-[4px] border px-1 text-[10px] font-black shadow-sm"
                          style={{ background: wc.bg, color: wc.text, borderColor: wc.border }}
                          title={`${waku || "-"}枠`}
                        >
                          {waku || "-"}
                        </span>
                        <span
                          className="inline-flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-black shadow-sm"
                          style={{ background: wc.bg, color: wc.text, borderColor: wc.border }}
                          title={`${h.umaban || "-"}番`}
                        >
                          {h.umaban || "-"}
                        </span>
                      </div>
                    </td>
                    <td className={cellBase}>
                      <select
                        value={h.mark === "消" ? "消" : (h._autoMark || "")}
                        onChange={(e) => updateHorse(h.id, "mark", e.target.value === "消" ? "消" : "")}
                        className="bg-transparent text-red-600 font-bold text-sm"
                        aria-label={`${h.name || h.umaban}の印`}
                      >
                        <option value={h._autoMark || ""}>{h._autoMark || "—"}</option>
                        <option value="消">消</option>
                      </select>
                    </td>
                    <td className={`${cellBase} text-left font-bold text-gray-800 w-28`}>
                      <input
                        value={h.name}
                        onChange={(e) => updateHorse(h.id, "name", e.target.value)}
                        className="w-full border-none bg-transparent text-sm font-bold"
                        placeholder="馬名"
                      />
                      {h.comment && <div className="text-[9px] text-gray-400 font-normal leading-tight mt-1 max-w-40" title={h.comment}>{h.comment.slice(0,32)}{h.comment.length>32?"…":""}</div>}
                    </td>
                    <td className={cellBase}>
                      <input value={h.sex} onChange={(e) => updateHorse(h.id, "sex", e.target.value)} className="w-10 text-center border-none bg-transparent" />
                    </td>
                    <td className={cellBase}>
                      <input value={h.weight} onChange={(e) => updateHorse(h.id, "weight", e.target.value)} className="w-10 text-center border-none bg-transparent" />
                    </td>
                    <td className={`${cellBase} w-20`}>
                      <input value={h.jockey} onChange={(e) => updateHorse(h.id, "jockey", e.target.value)} className="w-full text-center border-none bg-transparent" />
                    </td>
                    {["best", "start", "oikake", "agari", "avg5", "dist", "course", "r3", "r2", "r1"].map((f) => (
                      <td key={f} className={`${cellBase} ${cellClass(num(h[f]))}`}>
                        <input
                          value={h[f]}
                          onChange={(e) => updateHorse(h.id, f, e.target.value)}
                          className="w-10 text-center bg-transparent border-none font-bold"
                          placeholder="未"
                        />
                      </td>
                    ))}
                    <td className={cellBase}>
                      <input value={h.odds} onChange={(e) => updateHorse(h.id, "odds", e.target.value)} className="w-12 text-center border-none bg-transparent" placeholder="—" />
                    </td>
                    <td className={cellBase}>
                      <input value={h.ninki} onChange={(e) => updateHorse(h.id, "ninki", e.target.value)} className="w-8 text-center border-none bg-transparent" placeholder="—" />
                    </td>
                    <td className={cellBase}><select value={h.runningStyle || ""} onChange={(e)=>updateHorse(h.id,"runningStyle",e.target.value)} className="bg-transparent text-xs"><option value="">未取得</option>{RUNNING_STYLES.map(x=><option key={x} value={x}>{x}</option>)}</select></td>
                    <td className={cellBase}><select value={h.training || "B"} onChange={(e)=>updateHorse(h.id,"training",e.target.value)} className="bg-transparent text-xs">{["S","A","B","C","D"].map(x=><option key={x}>{x}</option>)}</select></td>
                    {[["groundFit","馬場"],["classFit","級"],["jockeyIndex","騎"],["gateFit","枠"],["bodyChange","増減"],["pedigreeFit","血"],["condition","状"]].map(([f,p]) => (
                      <td key={f} className={cellBase}><input value={h[f] ?? ""} onChange={(e)=>updateHorse(h.id,f,e.target.value)} className="w-10 text-center border-none bg-transparent" placeholder="未" title={`${p}: 元データがない場合は未入力（総合指数では中立扱い）`}/></td>
                    ))}
                    
                    <td className={`${cellBase} font-black text-base ${h._rank === 1 ? "text-red-600" : h._rank === 2 ? "text-blue-600" : "text-gray-700"}`}>
                      {h._selectionScore !== null ? h._selectionScore.toFixed(1) : "-"}
                    </td>
                    <td className={cellBase}>
                      <button onClick={() => removeHorse(h.id)} className="text-gray-300 hover:text-red-500 text-xs">✕</button>
                    </td>
                  </tr>
                );
              })}
            {horses.length === 0 && (
              <tr>
                <td colSpan={resultEntryMode ? 30 : 29} className="text-center text-sm text-gray-400 py-8">
                  出走馬データがありません。「一括貼り付け」または「＋1頭追加」で入力してください。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      </div>
<FoldSection plain className="mx-3 mt-2" title="総合指数の見方・補足" defaultOpen={false}>
        <div className="text-xs leading-relaxed">※不足項目は「不足項目を補完」で中立値（適性50・馬体増減0）を自動入力できます。実データがある項目は上書きしません。</div>
        <div className="mt-1 text-xs leading-relaxed">※総合指数 = タイム4軸 ＋ 近走トレンド ＋ スタート/追走/上がり ＋ 展開・調教・馬場・クラス・騎手・枠・馬体重・血統・状態補正
        {surface === "芝" && agariBonus ? " ＋ 上がり補正" : ""}
        {effOddsOn ? ` ＋ 市場人気補正（低オッズを弱く加点・上限あり）${oddsOn ? "" : "※オッズ・人気データが半数以上そろっているため自動で有効"}` : ""} ＋ 材料集計補正（保存済み結果から対象日より前だけを集計した、馬の過去3着内率・斤量の相対・会場×馬場×枠の成績・騎手勝率）。</div>
        <div className="mt-1 text-xs leading-relaxed">◎は、オッズが半数以上の馬にそろうレースではモデル勝率とオッズから逆算した市場勝率を半々に混ぜた「市場ブレンド」で選びます（○▲☆は従来方式）。</div>
        <div className="mt-1 text-xs leading-relaxed">「未」は全体最高から自動推定した参考値です。解析後は「レースを保存」、レース終了後は「保存済みレース」から結果を入力します。</div>
      </FoldSection>
</main>}
{appPage==="prediction" && <main id="page-prediction" role="tabpanel" aria-labelledby="tab-prediction" className="app-page" tabIndex={-1}>
<div className="app-page-heading"><h1>AI予想</h1><p>信頼度・注目馬・買い目・展開を確認</p></div>
{fallbackSourceLabel(horses)&&<div className="mx-3 mt-3 rounded-xl border border-amber-500 p-3 text-sm" role="status">{fallbackSourceLabel(horses)}</div>}
{predNav&&predNavTrackShown&&<div className="app-race-nav mx-3 mt-3">
<div className="app-race-nav-label">🏇 レースを選ぶ（{predNav.date}）</div>
<div className="app-venue-tabs" role="tablist" aria-label="会場を選ぶ">{predNav.tracks.map(t=><button key={t} type="button" role="tab" aria-selected={predNavTrackShown===t} onClick={()=>openPredNavTrack(t)} className={`app-venue-tab ${predNavTrackShown===t?"app-venue-tab-active":""}`}>{t}</button>)}</div>
<div className="app-rnum-tabs" role="tablist" aria-label="レース番号を選ぶ">{Array.from({length:12},(_,i)=>String(i+1)).map(n=>{const entry=predNav.byTrack.get(predNavTrackShown)?.get(n);const shobu=entry?(entry.isCurrent?currentShobu:(entry.saved?judgeSavedShobuRace(entry.saved):null)):null;return <button key={n} type="button" role="tab" aria-selected={!!entry?.isCurrent} disabled={!entry} onClick={()=>entry&&openPredNavRace(entry)} title={entry?`${entry.raceName||`${predNavTrackShown}${n}R`}${shobu?`（勝負レース${shobu.gomaAgree?"・ごま一致":""}）`:""}`:`${predNavTrackShown}${n}R（データなし）`} className={`app-rnum-tab ${entry?.isCurrent?"app-rnum-tab-active":""}`}>{n}R{shobu?<span className="app-rnum-shobu" aria-label={`勝負レース${shobu.gomaAgree?"・ごま一致":""}`}>🔥</span>:null}{entry?.saved&&!entry?.bundle?<span className="app-rnum-dot" aria-label="保存済みのみ">●</span>:null}</button>;})}</div>
<div className="app-race-nav-note">{predNavTrackShown===track&&raceDate===predNav.date?`${track}${raceNumber}R${raceName?` ${raceName}`:""}を表示中（🔥は勝負レース）`:`${predNavTrackShown}の番号を選ぶと、そのレースの予想に切り替わります（●は保存済みのみ・🔥は勝負レース）`}</div>
</div>}
{sourceCollection.length>0 && <div className="app-race-picker mx-3 mt-3"><label htmlFor="ai-race-picker">レースを選ぶ</label><div><select id="ai-race-picker" value={sourceSelection} onChange={e=>setSourceSelection(e.target.value)}>{sourceCollection.map(b=><option key={sourceRaceKey(b)} value={sourceRaceKey(b)}>{b.race.raceDate} {b.race.track}{b.race.raceNumber}R {b.race.raceName}</option>)}</select><button type="button" className="app-action" onClick={openSelectedSource}>開く</button></div></div>}

<div className="mx-3 mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-sky-200 bg-white p-3 shadow-sm">
          <div className="flex items-center justify-between"><div className="font-black text-sky-900">🛡️ 予想信頼度</div><div className="text-2xl font-black text-sky-700">{confidence.grade} <span className="text-sm">{confidence.score}/100</span></div></div>
          <div className="mt-2 text-[11px] text-gray-600">{confidence.reasons.join("・")}</div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-white p-3 shadow-sm">
          <div className="flex items-center justify-between"><div className="font-black text-emerald-900">✅ データ品質</div><div className="text-xl font-black text-emerald-700">{dataQuality.score}/100</div></div>
          <div className="mt-1 text-xs font-bold">{dataQuality.label}</div><div className="mt-1 text-[10px] text-gray-500">{dataQuality.issues.length?dataQuality.issues.join("・"):"主要データが揃っています"}</div>
        </div>
      </div>
<div className="app-empty mx-3 mt-3"><h2>今回の印 {ranked.filter(h=>h._autoMark && h.mark!=="消").length}頭</h2><p>{selectionOrder(ranked).filter(h=>h._autoMark).map(h=>`${h._autoMark} ${h.umaban} ${h.name}`).join(' ／ ')||'評価待ち'}</p><p>上位3頭を維持し、相手は出走頭数に応じて追加します（8頭以下5頭・9〜12頭6頭・13〜16頭7頭・17頭以上8頭）。</p>{(()=>{const honmei=ranked.find(h=>h._autoMark==="◎"&&h.mark!=="消");if(!honmei?._blendApplied)return null;return <p>◎は市場ブレンド（モデル勝率とオッズ勝率を半々）で選定{honmei._blendProb!=null?`・ブレンド勝率${(honmei._blendProb*100).toFixed(1)}%`:""}{honmei._blendChanged&&honmei._blendModelHonmei?`。モデル単独の◎は${honmei._blendModelHonmei.umaban} ${honmei._blendModelHonmei.name}`:""}。</p>;})()}{currentShobu&&<p className="shobu-line"><span className={`shobu-badge${currentShobu.gomaAgree?" shobu-badge-agree":""}`}>🔥勝負レース{currentShobu.gomaAgree?"・ごま一致":""}</span><span>◎{currentShobu.honmeiUmaban} {currentShobu.honmeiName} ブレンド勝率{(currentShobu.blendProb*100).toFixed(1)}%・単勝{currentShobu.odds}倍・期待値{currentShobu.ev.toFixed(2)}（条件: 勝率20%以上・期待値1.0以上）{currentShobu.gomaAgree?"・ごま軸と一致":currentShobu.gomaAxisUmaban?`・ごま軸は${currentShobu.gomaAxisUmaban}番`:""}</span></p>}{currentShadow&&<p className="shadow-mark-line"><span className="shadow-mark-badge">影印（検証中）</span><span>{currentShadow.horses.map(h=>`${h.mark} ${h.umaban} ${h.name}`).join(' ／ ')}（三連複BOX {currentShadow.boxPoints}点{currentShadow.sixthIncluded?'・6位はスコア同等で追加':''}）</span></p>}{currentTurfShadow&&<p className="shadow-mark-line"><span className="shadow-mark-badge">影・芝逃先（検証中）</span><span>{currentTurfShadow.reason}で逃先+2なら上位5頭: {currentTurfShadow.horses.map(h=>`${h.umaban} ${h.name}`).join(' ／ ')}{currentTurfShadow.changed?'（現行上位5頭と顔ぶれ変化）':'（現行上位5頭と同じ）'}</span></p>}</div>
<RunningTrendPanel file={runningTrend} report={runningTrendReport} enabled={runningTrendOn} onToggle={setRunningTrendOn} onImport={importRunningTrend} message={runningTrendMessage} ranked={ranked} baseline={baselineRanked} />
<ContextReferencePanel key={`${raceDate}|${track}|${raceNumber}`} value={contextReference} />
{activeSavedRaceId && (()=>{const r=savedRaces.find(x=>x.id===activeSavedRaceId);return r?<div className="mx-3 mt-3 rounded-lg border border-indigo-500 p-3 text-xs"><div className="font-bold">保存した予想（回顧・成績の基準）</div><div className="mt-1">{predictionOrder(r).filter(h=>h.mark).map(h=>`${h.mark}${h.umaban} ${h.name}`).join(" ／ ")}</div><div className="mt-1">以下の全頭評価は現行方式による参考再評価です。結果登録で保存予想を上書きしません。</div><button onClick={correctRaceIdentity} className="mt-2 rounded bg-indigo-700 p-2">入力中の開催日・Rで開催情報を訂正</button></div>:null;})()}
{!buyDecision.main && <div className="app-empty mx-3 mt-3"><h2>予想に必要なデータを入力してください</h2><p>取得データを読み込むか、入力ページで出走馬と指数を入力すると予想が表示されます。</p><button type="button" onClick={()=>openPage("input")} className="app-action">入力ページへ</button></div>}
{buyDecision.main && (
        <div id="buy-decision" className="mx-3 mt-3 scroll-mt-24 rounded-2xl border-2 border-emerald-300 bg-white p-4 shadow-md">
          <div className="flex items-start justify-between gap-3">
            <div><div className="text-[11px] font-black tracking-wide text-emerald-700">💰 AI買い判定</div><div className="mt-1 text-2xl font-black text-slate-900">{buyDecision.grade} <span className="text-base text-emerald-700">{buyDecision.label}</span></div></div>
            <div className="rounded-xl bg-emerald-50 px-3 py-2 text-center"><div className="text-[10px] font-bold text-emerald-700">推奨</div><div className="text-lg font-black text-emerald-900">{buyDecision.ticket}</div></div>
          </div>
          <div className="mt-3 rounded-xl bg-slate-50 p-3">
            <div className="text-xs font-black text-slate-800">◎ {buyDecision.main.umaban} {buyDecision.main.name || ""} <span className="font-normal text-slate-500">{buyDecision.main.ninki ? `${buyDecision.main.ninki}人気` : "人気未入力"}{buyDecision.main.odds ? ` / ${buyDecision.main.odds}倍` : ""}</span></div>
            <div className="mt-1 text-[11px] leading-relaxed text-slate-600">{buyDecision.reason}</div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-center text-xs">
            <div className="rounded-lg bg-indigo-50 p-2"><div className="text-[10px] text-indigo-600">同版・同方式の事前固定記録</div><div className="mt-0.5 font-black text-indigo-900">勝率 {buyDecision.historyN ? buyDecision.historyWinRate.toFixed(1) : "-"}% <span className="text-[9px] font-normal">({buyDecision.historyWins}/{buyDecision.historyN})</span></div></div>
            <div className="rounded-lg bg-amber-50 p-2"><div className="text-[10px] text-amber-700">収益性：購入・払戻記録が必要</div><div className="mt-0.5 font-black text-amber-900">{buyDecision.minOdds!==null ? `${buyDecision.minOdds.toFixed(1)}倍〜` : "未検証"} <span className="text-[9px] font-normal">{buyDecision.breakEven!==null ? `/ ${buyDecision.breakEven.toFixed(1)}%` : ""}</span></div></div>
          </div>
          <div className="mt-2 text-[10px] leading-relaxed text-gray-400">※過去成績は保存済み結果から自動集計。払戻データを使った回収率保証ではありません。3連系は相手抜けが残るため通常は推奨しません。</div>
        </div>
      )}
<div className="app-actions mx-3 mt-3"><button type="button" onClick={saveRaceForLater} className="app-action app-action-primary" disabled={resultEntryMode}>レースを保存</button><button type="button" onClick={()=>scrollToSection("horse-evaluation")} className="app-action">全頭評価・入力を確認</button><button type="button" onClick={()=>scrollToSection("marked-summary")} className="app-action">印・買い目へ</button><button type="button" onClick={()=>scrollToSection("race-flow")} className="app-action">展開へ</button></div>
{raceAnalytics.marked.length > 0 && (
        <div id="marked-summary" className="mx-3 mt-3 scroll-mt-24 grid gap-3 lg:grid-cols-3">
          <div className="rounded-xl border border-indigo-200 bg-white p-3 shadow-sm lg:col-span-2">
            <div className="mb-2 flex items-center justify-between"><div className="font-black text-indigo-900">🎯 印を付けた注目馬</div><div className="text-[10px] text-gray-400">印順</div></div>
            <p className="mb-2 text-xs text-slate-500 sm:hidden">調教・コメントなどの詳細は「全頭評価・入力を確認」へ</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-xs"><thead><tr className="bg-indigo-50 text-indigo-800"><th className="p-2">印</th><th>馬番</th><th className="text-left">馬名</th><th>総合</th><th>調教</th><th>コメント</th><th>人気</th><th>オッズ</th><th>期待値</th></tr></thead>
              <tbody>{raceAnalytics.marked.map((h)=><tr key={`marked-${h.id}`} className="border-t border-gray-100"><td className="p-2 text-center text-lg font-black">{h._displayMark}</td><td className="text-center font-bold">{h.umaban}</td><td className="font-bold">{h.name}<span className="ml-1 text-[9px] text-amber-600">{h._evaluationStatus!=="指数評価"?h._evaluationStatus:""}</span>{h._materialDetail&&Math.abs(h._materialAdj)>=0.05?<div className="text-[9px] font-normal text-gray-500">材料{h._materialAdj>=0?"+":""}{h._materialAdj.toFixed(1)}（過去{h._materialDetail.horse>=0?"+":""}{h._materialDetail.horse.toFixed(1)}・斤量{h._materialDetail.burden>=0?"+":""}{h._materialDetail.burden.toFixed(1)}・枠{h._materialDetail.gate>=0?"+":""}{h._materialDetail.gate.toFixed(1)}・騎手{h._materialDetail.jockey>=0?"+":""}{h._materialDetail.jockey.toFixed(1)}）</div>:null}</td><td className="text-center font-black">{(h._selectionScore ?? h._finalScore)?.toFixed(1) ?? "-"}</td><td className="text-center">{h._trainingScore ?? "-"}</td><td className="text-center">{h._commentScore ?? "-"}</td><td className="text-center">{h.ninki || "-"}</td><td className="text-center">{h.odds || "-"}</td><td className="text-center font-bold">{h._valueScore}</td></tr>)}</tbody></table>
            </div>
          </div>
          <div className="rounded-xl border border-rose-200 bg-white p-3 shadow-sm">
            <div className="font-black text-rose-900">🌊 波乱度</div>
            <div className="mt-1 flex items-end gap-2"><span className="text-4xl font-black text-rose-600">{raceAnalytics.chaos}</span><span className="pb-1 text-lg font-black">{raceAnalytics.label}</span></div>
            <div className="mt-2 h-2 overflow-hidden rounded bg-gray-100"><div className="h-full bg-rose-500" style={{width:`${raceAnalytics.chaos}%`}} /></div>
            <div className="mt-2 space-y-1 text-[11px] text-gray-600">{raceAnalytics.reasons.slice(0,4).map((r)=><div key={r}>・{r}</div>)}</div>
            {raceAnalytics.bets.length > 0 && <div className="mt-3 rounded-lg bg-amber-50 p-2"><div className="text-[11px] font-black text-amber-900">参考買い目</div>{raceAnalytics.bets.map((b)=><div key={b} className="mt-1 text-xs font-bold text-amber-800">{b}</div>)}</div>}
          </div>
        </div>
      )}
<details className="app-flow-details mx-3 mt-3"><summary>展開予測を見る</summary>{flowPrediction && (
        <div id="race-flow" className="mx-3 mt-3 scroll-mt-24 rounded-2xl border border-violet-800/70 bg-slate-900/95 p-4 shadow-xl shadow-violet-950/20">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-[11px] font-black tracking-[0.16em] text-violet-300">🏇 ORIGINAL RACE FLOW AI</div>
              <div className="mt-1 text-xl font-black text-white">AI展開予想図</div>
              <div className="mt-1 text-[10px] leading-relaxed text-slate-400">印予想とは別計算。脚質・通過位置・ST・追走・上がり・枠・コース・距離・馬場・騎手・調教・コメント・馬体・休養・近走を地点別に再配分します。</div>
            </div>
            <div className="rounded-xl border border-violet-700 bg-violet-950/60 px-4 py-2 text-center">
              <div className="text-[10px] font-bold text-violet-300">想定ペース</div>
              <div className="text-2xl font-black text-white">{flowPrediction.pace}</div>
              <div className="text-[9px] text-slate-400">独自判定 {flowPrediction.autoPace}</div>
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <button onClick={()=>setFlowScenario('main')} className={`rounded-lg px-3 py-1.5 text-[11px] font-black ${flowScenario==='main'?'bg-violet-600 text-white':'border border-slate-700 bg-slate-800 text-slate-300'}`}>本線シナリオ</button>
            <button onClick={()=>setFlowScenario('alt')} className={`rounded-lg px-3 py-1.5 text-[11px] font-black ${flowScenario==='alt'?'bg-fuchsia-600 text-white':'border border-slate-700 bg-slate-800 text-slate-300'}`}>対抗シナリオ</button>
          </div>

          <div className="mt-4 space-y-3">
            {(flowScenario==='main'?flowPrediction.mainStages:flowPrediction.altStages).map((stage:any,stageIdx:number)=>{
              const total=Math.max(...stage.horses.map((x:any)=>Number(x.umaban)||0),stage.horses.length);
              return <div key={stage.label} className="overflow-hidden rounded-xl border border-slate-700 bg-[#08111f]">
                <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
                  <div className="font-black text-slate-100">{stage.label} <span className="ml-1 text-[10px] font-normal text-slate-500">進行方向 ←</span></div>
                  <div className="text-[10px] text-slate-400">信頼度 <span className="font-black text-cyan-300">{stage.confidence}</span></div>
                </div>
                <div className="relative h-[112px] overflow-hidden bg-[linear-gradient(90deg,rgba(15,23,42,.15),rgba(30,41,59,.35)),repeating-linear-gradient(0deg,transparent,transparent_36px,rgba(148,163,184,.08)_37px)]">
                  <div className="absolute inset-y-0 left-[6%] border-l border-dashed border-cyan-500/30" />
                  <div className="absolute bottom-1 left-2 text-[9px] text-cyan-500/60">前</div><div className="absolute bottom-1 right-2 text-[9px] text-slate-600">後</div>
                  {stage.horses.map((h:any,i:number)=>{
                    const w=wakuOf(h.umaban,total)||4; const wc=WAKU_COLORS[w];
                    const left=6+(i/Math.max(1,stage.horses.length-1))*86;
                    const lane=((Number(h.umaban)||i)%3)*30+9;
                    return <button key={`${stage.label}-${h.id}`} title={`${h.umaban} ${h.name}｜${flowReason(h)}`} className="absolute -translate-x-1/2 rounded-full border-2 shadow-lg transition-transform hover:scale-110" style={{left:`${left}%`,top:`${lane}px`,background:wc.bg,color:wc.text,borderColor:wc.border,width:'28px',height:'28px',fontSize:'11px',fontWeight:900}}>{h.umaban}</button>
                  })}
                </div>
                <div className="flex gap-1 overflow-x-auto border-t border-slate-800 px-2 py-2">
                  {stage.horses.slice(0,6).map((h:any,i:number)=><span key={`order-${stage.label}-${h.id}`} className="shrink-0 rounded-md bg-slate-800 px-2 py-1 text-[9px] text-slate-300"><b className="text-white">{i+1}</b> {h.umaban} {h.name}<span className="ml-1 text-[9px] text-amber-600">{h._evaluationStatus!=="指数評価"?h._evaluationStatus:""}</span></span>)}
                </div>
              </div>
            })}
          </div>

          <div className="mt-4 rounded-xl border border-slate-700 bg-slate-950/70 p-3">
            <div className="text-[11px] font-black text-violet-300">AIの読み</div>
            <div className="mt-1 text-xs leading-relaxed text-slate-200">{flowPrediction.narrative}</div>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-emerald-800/70 bg-emerald-950/30 p-3"><div className="text-[11px] font-black text-emerald-300">↑ 展開追い風</div><div className="mt-2 space-y-1">{flowPrediction.advantages.map((h:any)=><div key={`adv-${h.id}`} className="flex items-center justify-between text-xs"><span className="font-bold text-slate-100">{h.umaban} {h.name}<span className="ml-1 text-[9px] text-amber-600">{h._evaluationStatus!=="指数評価"?h._evaluationStatus:""}</span></span><span className="text-[10px] text-emerald-300">{flowReason(h)}</span></div>)}</div></div>
            <div className="rounded-xl border border-rose-900/70 bg-rose-950/25 p-3"><div className="text-[11px] font-black text-rose-300">↓ 展開逆風</div><div className="mt-2 space-y-1">{flowPrediction.disadvantages.map((h:any)=><div key={`dis-${h.id}`} className="flex items-center justify-between text-xs"><span className="font-bold text-slate-100">{h.umaban} {h.name}<span className="ml-1 text-[9px] text-amber-600">{h._evaluationStatus!=="指数評価"?h._evaluationStatus:""}</span></span><span className="text-[10px] text-rose-300">前半消耗・位置取りを警戒</span></div>)}</div></div>
          </div>

          <div className="mt-3 rounded-xl border border-cyan-900/70 bg-cyan-950/20 p-3">
            <div className="text-[11px] font-black text-cyan-300">印 × 展開の乖離チェック</div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">{ranked.filter((h:any)=>h._autoMark).sort((a:any,b:any)=>(MARK_ORDER[a._autoMark]??9)-(MARK_ORDER[b._autoMark]??9)).map((h:any)=>{
              const fr=flowPrediction.flowRank.get(h.id)||99; const pr=h._rank||99; const diff=fr-pr;
              const msg=diff>=3?'能力評価上位だが展開は逆風':diff<=-3?'展開恩恵が大きい': '印と展開が概ね一致';
              return <div key={`gap-${h.id}`} className="rounded-lg bg-slate-900 px-3 py-2 text-xs"><div className="flex items-center justify-between"><span className="font-black text-white">{h._autoMark} {h.umaban} {h.name}<span className="ml-1 text-[9px] text-amber-600">{h._evaluationStatus!=="指数評価"?h._evaluationStatus:""}</span></span><span className={`text-[10px] font-bold ${diff>=3?'text-rose-300':diff<=-3?'text-emerald-300':'text-slate-400'}`}>{msg}</span></div><div className="mt-1 text-[9px] text-slate-500">総合順位 {pr}位 / 展開ゴール前 {fr}位</div></div>
            })}</div>
          </div>
          <div className="mt-2 text-[9px] leading-relaxed text-slate-500">※展開図は位置取りシミュレーションで、印順位そのものではありません。人気・オッズは隊列決定には使用せず、保存時に展開スナップショットを残します。</div>
        </div>
      )}</details>
</main>}
{appPage==="results" && <main id="page-results" role="tabpanel" aria-labelledby="tab-results" className="app-page" tabIndex={-1}>
<div className="app-page-heading"><h1>成績・結果</h1><p>保存した予想の振り返りと、結果の登録</p></div>
<div className="app-result-overview mx-3 mt-3"><h2>事前に保存した予想の成績</h2><div className="app-stat-grid"><div><span>対象</span><strong>{integrityStats.prospective.topN}<small> R</small></strong></div><div><span>◎勝利</span><strong>{integrityStats.prospective.wins}<small> R</small></strong></div><div><span>◎勝率</span><strong>{integrityStats.prospective.topN?Math.round(integrityStats.prospective.wins/integrityStats.prospective.topN*100):0}<small> %</small></strong></div></div><p>旧記録・隔離された記録はこの集計に含めません。</p></div>
<div className="mx-3 mt-3 rounded-xl border border-teal-200 bg-white p-3 shadow-sm">
<h2 className="font-black text-teal-900">シャドー記録（本番印は不変）</h2>
<p className="mt-1 text-[11px] leading-relaxed text-gray-600">将来の採用判定用に裏で記録している候補です。本番◎は、各候補が記録された同じレース集合で比較しています。200レース程度蓄積してから採用を判定します。</p>
<div className="mt-3 space-y-2">{shadowStats.map((row:any)=>{
  const pct=(n:number,d:number)=>d?`${(n/d*100).toFixed(1)}%`:"-";
  const roi=(st:any)=>st.payoutRaces?`${(st.winReturn/(st.payoutRaces*100)*100).toFixed(1)}%`:"-";
  const line=(label:string,st:any)=><div className="flex flex-wrap gap-x-3 gap-y-1"><span className="font-black">{label}</span><span>◎1着 {pct(st.wins,st.completed)}</span><span>3着内 {pct(st.places,st.completed)}</span><span>単勝回収 {roi(st)}</span>{row.hasMarks&&<span>全捕捉 {pct(st.captures,st.completed)}</span>}</div>;
  return <div key={row.key} className="rounded-lg bg-teal-50 p-2 text-xs text-teal-950">
    <div className="flex flex-wrap justify-between gap-2"><span className="font-black">{row.label}</span><span>記録{row.candidate.recorded}R／結果{row.candidate.completed}R</span></div>
    <div className="mt-1 space-y-1">{line("候補",row.candidate)}{line("本番",row.production)}</div>
  </div>;
})}</div>
</div>
<CoursePerformance records={savedRaces} />
<ContextReferenceResults records={savedRaces} />
{resultEntryMode && (
        <div id="result-entry-panel" className="mx-3 mt-3 scroll-mt-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-3 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-black text-amber-900">🏁 レース後結果入力</div>
              <div className="mt-1 text-[11px] text-amber-700">1着 → 2着 → 3着の馬番をまとめて入力してください。</div>
            </div>
            <button onClick={() => setResultEntryMode(false)} className="shrink-0 rounded border border-amber-300 bg-white px-2 py-1 text-[10px] font-bold text-amber-800">閉じる</button>
          </div>
          <div className="mt-3 rounded-xl border border-amber-200 bg-white p-3">
            <label className="block text-xs font-black text-gray-700">1着-2着-3着</label>
            <input
              id="result-order-input"
              value={resultOrderInput}
              onChange={(e)=>setResultOrderInput(e.target.value.replace(/[→＞>]/g,"-").replace(/[、,\s]+/g,"-"))}
              inputMode="text"
              placeholder="例: 3-11-5"
              className="mt-2 w-full rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-center text-2xl font-black tracking-widest text-amber-950 outline-none focus:border-amber-500"
              aria-label="1着2着3着の馬番"
            />
            <div className="mt-2 text-[10px] text-gray-500">「3-11-5」「3 11 5」「3,11,5」「3→11→5」のどれでもOK。4着以下の入力は不要です。</div>
            {parseResultOrder(resultOrderInput).ok && <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
              {parseResultOrder(resultOrderInput).order.map((u,i)=>{const h=ranked.find((x:any)=>Number(x.umaban)===u); return <div key={u} className="rounded-lg bg-amber-100 p-2"><div className="font-black text-amber-900">{i+1}着</div><div className="mt-1 font-bold">{u} {h?.name||""}</div></div>})}
            </div>}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={saveResultAndLearn} className="rounded-lg bg-purple-700 px-4 py-2.5 text-sm font-black text-white shadow-sm">結果保存・学習</button>
            <button onClick={() => setResultOrderInput("")} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-gray-600">入力をクリア</button>
          </div>
        </div>
      )}
<div className="mx-3 mt-3 rounded-lg border border-purple-600 p-3 text-xs">
        <button onClick={importResultFile} className="rounded bg-purple-700 px-3 py-2 font-bold">結果ファイルを読み込む</button>
        <div className="mt-2">開催日・競馬場・Rと全頭の馬番・馬名を照合します。保存した予想を保持して着順・払戻を反映し、回顧と学習を更新します。</div>
        {resultImportPlan&&<div className="mt-3">
          <div className="font-bold">反映可能 {resultImportPlan.updated}件 ／ 反映済み {resultImportPlan.report.filter(r=>r.status==='same').length}件 ／ 要確認 {resultImportPlan.report.filter(r=>r.status==='skip').length}件</div>
          <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto">{resultImportPlan.report.map((r,i)=><li key={i} className={r.status==='skip'?'text-amber-400':''}>{r.label}：{r.reason}</li>)}</ul>
          <button disabled={!resultImportPlan.updated} onClick={applyResultFile} className="mt-3 rounded bg-purple-700 px-3 py-2 font-bold disabled:opacity-40">結果を反映する</button>
        </div>}
        {resultImportMessage&&<div role="status" className="mt-3 whitespace-pre-wrap">{resultImportMessage}</div>}
      </div>
<div className="app-actions mx-3 mt-3"><button type="button" onClick={()=>openPage("saved")} className="app-action">保存レースから結果を入力</button></div>
<div className="mx-3 mt-3 rounded-xl border border-indigo-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap gap-2 border-b pb-2">
          <button onClick={()=>setAnalysisTab("review")} className={`rounded px-3 py-1.5 text-xs font-black ${analysisTab==='review'?'bg-indigo-700 text-white':'bg-gray-100'}`}>AI自動回顧</button>
          <button onClick={()=>setAnalysisTab("conditions")} className={`rounded px-3 py-1.5 text-xs font-black ${analysisTab==='conditions'?'bg-indigo-700 text-white':'bg-gray-100'}`}>条件別成績</button>
          <button onClick={()=>setAnalysisTab("misses")} className={`rounded px-3 py-1.5 text-xs font-black ${analysisTab==='misses'?'bg-indigo-700 text-white':'bg-gray-100'}`}>◎敗因分析</button>
          <button onClick={()=>setAnalysisTab("backtest")} className={`rounded px-3 py-1.5 text-xs font-black ${analysisTab==='backtest'?'bg-indigo-700 text-white':'bg-gray-100'}`}>バックテスト</button>
        </div>
        {analysisTab==='review' && <div className="mt-3 text-xs text-gray-700">結果保存時に自動回顧を生成します。保存レースページの「AI回顧」から、見逃した好走馬・過大評価した本命・改善候補を確認できます。</div>}
        {analysisTab==='conditions' && <div className="mt-3 space-y-2">
          <div className="rounded bg-amber-50 p-2 text-[10px] text-amber-800">10R未満は参考値。条件別係数を自動で強く動かさない安全設計です。</div>
          {conditionStats.length?conditionStats.slice(0,14).map(s=><div key={s.key} className="flex justify-between rounded bg-gray-50 p-2 text-xs"><span className="font-bold">{s.key}</span><span className={s.races<10?'text-gray-400':'font-bold'}>{s.races}R / ◎勝{Math.round(s.wins/s.races*100)}% / 複{Math.round(s.places/s.races*100)}%</span></div>):<div className="text-xs text-gray-400">結果データがまだありません</div>}
        </div>}
        {analysisTab==='misses' && <div className="mt-3 space-y-3">
          <div className="rounded bg-rose-50 p-3 text-xs"><span className="font-black">◎敗戦 {missAnalysis.misses}R</span><span className="ml-2 text-gray-600">勝ち馬−◎ の平均差を集計</span></div>
          <div className="grid grid-cols-2 gap-2">{missAnalysis.factors.slice(0,8).map((f:any)=><div key={f.label} className="rounded border border-gray-200 bg-white p-2 text-xs"><div className="font-black">{f.label}</div><div className={f.avgDiff>0?'text-rose-600':'text-blue-600'}>勝ち馬との差 {f.avgDiff>0?'+':''}{f.avgDiff.toFixed(1)}</div><div className="text-[10px] text-gray-500">勝ち馬が上 {Math.round(f.rate*100)}% / {f.n}R</div></div>)}</div>
          <div className="text-[10px] text-gray-500">※ 原因の断定ではなく、◎と実際の勝ち馬のズレを診断する画面です。</div>
        </div>}
        {analysisTab==='backtest' && <div className="mt-3 grid grid-cols-2 gap-2 text-center text-xs sm:grid-cols-4"><div className="rounded bg-indigo-50 p-3"><div>対象</div><b>{backtest.races}R（◎あり{backtest.topRaces}R）</b></div><div className="rounded bg-indigo-50 p-3"><div>◎勝率</div><b>{backtest.topRaces?Math.round(backtest.win/backtest.topRaces*100):0}%</b></div><div className="rounded bg-indigo-50 p-3"><div>◎複勝率</div><b>{backtest.topRaces?Math.round(backtest.place/backtest.topRaces*100):0}%</b></div><div className="rounded bg-indigo-50 p-3"><div>印の3着内捕捉</div><b>{backtest.races?Math.round(backtest.top3Capture/(backtest.races*3)*100):0}%</b></div></div>}
      </div>
</main>}
{appPage==="saved" && <main id="page-saved" role="tabpanel" aria-labelledby="tab-saved" className="app-page" tabIndex={-1}>
<div className="app-page-heading"><h1>保存レース</h1><p>保存した予想・結果・回顧を開く</p></div>
<div className="app-archive-filters mx-3 mt-3"><label>開催日<select value={archiveDate} onChange={e=>setArchiveDate(e.target.value)}><option value="">すべての日付</option>{[...new Set(savedRaces.map(r=>r.raceDate).filter(Boolean))].sort().reverse().map(date=><option key={date} value={date}>{date}</option>)}</select></label><label>競馬場<select value={archiveTrack} onChange={e=>setArchiveTrack(e.target.value)}><option value="">すべての競馬場</option>{JRA_TRACKS.map(t=><option key={t}>{t}</option>)}</select></label><p>{savedRaces.filter(r=>(!archiveDate||r.raceDate===archiveDate)&&(!archiveTrack||r.track===archiveTrack)).length}件を表示</p></div>
<div className="app-actions mx-3 mt-3"><button type="button" onClick={exportFullBackup} className="app-action">全データ保存</button><button type="button" onClick={importFullBackup} className="app-action">全データ読込</button></div>
{true && (
        <div className="mx-3 mt-2 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
          <div className="mb-2 flex items-center justify-between">
            <div>
              <div className="font-black text-slate-800">保存済みレース</div>
              <div className="text-[10px] text-slate-500">予想を保存し、レース終了後に「結果を入力」から呼び出します。</div>
            </div>
            
          </div>
          {savedRaces.length === 0 ? (
            <div className="rounded bg-slate-50 p-4 text-center text-xs text-slate-400">保存済みレースはありません。</div>
          ) : (
            <div className="space-y-2">
              {savedRaces.filter(r=>(!archiveDate||r.raceDate===archiveDate)&&(!archiveTrack||r.track===archiveTrack)).map((race) => (
                <div key={race.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-black text-slate-800">{race.title || "名称未設定のレース"}</div>
                      <div className="mt-0.5 text-[10px] text-slate-500">{race.raceDate||"開催日未確認"}・{race.track}・{race.surface}{race.distance || ""}m・{race.going}・{race.raceClass}／{race.horses?.length || 0}頭</div>
                      <div className="mt-1 text-[10px] text-slate-400">保存: {race.savedAt ? new Date(race.savedAt).toLocaleString("ja-JP") : "-"}</div>
                    </div>
                    <span className="flex shrink-0 flex-col items-end gap-1">{(()=>{const shobu=judgeSavedShobuRace(race);return shobu?<span className={`shobu-chip${shobu.gomaAgree?" shobu-badge-agree":""}`} title={`◎${shobu.honmeiUmaban} ${shobu.honmeiName} ブレンド勝率${(shobu.blendProb*100).toFixed(1)}%・単勝${shobu.odds}倍・期待値${shobu.ev.toFixed(2)}`}>🔥勝負レース{shobu.gomaAgree?"・ごま一致":""}</span>:null;})()}<span className={`rounded px-2 py-1 text-[10px] font-bold ${race.status === "completed" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>{race.status === "completed" ? "結果入力済み" : "結果待ち"}</span></span>
                  </div>
                  {race.resultImport&&<details className="mt-2 text-xs text-slate-700"><summary>取得した結果・払戻 {race.resultOrder}（100円あたり）</summary>
                    <div className="mt-1">{race.horses.map(h=>`${h.umaban} ${h.name}：${h.finish}${/^\d+$/.test(h.finish)?'着':''}`).join(' ／ ')}</div>
                    {race.resultPayouts?.length?race.resultPayouts.map((p,i)=><div key={i}>{p.type} {p.combination.join('-')}：{p.amount.toLocaleString('ja-JP')}円</div>):<div>払戻未取得</div>}
                    <div>購入額の記録がないため回収率は計算しません。</div>
                  </details>}
                  {race.integrity?.quarantined && <div className="mt-2 text-xs text-red-500">要確認・学習と成績から除外：{race.integrity.issues.join("／")}</div>}
                  <div className="mt-1 text-xs text-slate-500">{race.predictionSnapshot?.provenance==='prospective'?'発走前の固定予想':'事前予想の検証対象外'}・◎ {predictionFavorite(race)?.umaban||'なし'}</div>{(()=>{const shadow=judgeSavedShadowMarks(race);if(!shadow)return null;const sr=race.status==="completed"?judgeShadowResult(race):null;return <div className="shadow-mark-line"><span className="shadow-mark-badge">影印（検証中）</span><span>{shadow.horses.map(h=>`${h.mark}${h.umaban}`).join(' ')}（三連複BOX {shadow.boxPoints}点）{sr?sr.hit?`・🎯的中${sr.payout!=null?` ${sr.payout.toLocaleString('ja-JP')}円`:''}`:'・不的中':''}</span></div>;})()}{(()=>{const ts=judgeSavedTurfFrontShadow(race);if(!ts)return null;return <div className="shadow-mark-line"><span className="shadow-mark-badge">影・芝逃先</span><span>{ts.reason} 逃先+2上位5頭: {ts.horses.map(h=>h.umaban).join(' ')}{ts.changed?'（変化あり）':'（変化なし）'}</span></div>;})()}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button onClick={() => loadSavedRace(race, false)} className="rounded bg-slate-100 px-3 py-1.5 text-[11px] font-bold text-slate-700">保存予想・参考再評価</button>
                    <button onClick={() => loadSavedRace(race, true)} className="rounded bg-purple-700 px-3 py-1.5 text-[11px] font-bold text-white">{race.status === "completed" ? "結果を修正" : "結果を入力"}</button>
                    {race.status === "completed" && <button onClick={()=>setReviewRaceId(reviewRaceId===race.id?null:race.id)} className="rounded bg-indigo-700 px-3 py-1.5 text-[11px] font-bold text-white">AI回顧</button>}
                    <button onClick={() => deleteSavedRace(race.id)} className="rounded border border-red-200 px-3 py-1.5 text-[11px] font-bold text-red-500">削除</button>
                  </div>
                  {reviewRaceId===race.id && (()=>{const rv=buildReview(race); const li=learningImpactOf(race); return rv?<div className="mt-3 rounded-lg border border-indigo-100 bg-indigo-50 p-3"><div className="font-black text-indigo-900">AI回顧 評価 {rv.grade}</div><div className="mt-1 text-xs">実着順: {rv.actual.map((h:any)=>`${h.finish}着 ${h.umaban} ${h.name}`).join(" / ")}</div><div className="mt-2 space-y-1 text-[11px] text-indigo-900">{rv.notes.map((n:string,i:number)=><div key={i}>・{n}</div>)}</div>{li && <div className="mt-2 text-[11px] text-indigo-900">学習の影響（固定入力での参考再計算）: 学習OFFでは◎は{li.changed?`${li.withoutLearning.umaban} ${li.withoutLearning.name}に変わります（学習ONの再計算: ${li.withLearning.umaban} ${li.withLearning.name}）`:`${li.withoutLearning.umaban} ${li.withoutLearning.name}のままで変わりません`}</div>}</div>:<div className="mt-2 text-xs text-gray-400">回顧に必要な着順が不足しています</div>})()}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
</main>}
{appPage==="settings" && <main id="page-settings" role="tabpanel" aria-labelledby="tab-settings" className="app-page" tabIndex={-1}>
<div className="app-page-heading"><h1>設定</h1><p>予想の設定・検証モード・学習状況</p></div>
<div className="mx-3 mt-3 rounded-lg border border-slate-600 p-3 text-xs">
        v3.13.4-context3・頭数別印版 ／ 事前固定の検証 {integrityStats.prospective.n}件（◎あり{integrityStats.prospective.topN}件）・◎勝利 {integrityStats.prospective.wins}件 ／ 旧記録 {integrityStats.legacy.n}件 ／ 除外 {savedRaces.filter(r=>r.integrity?.quarantined).length}件
        <label className="mt-2 mb-2 flex gap-2"><input type="checkbox" checked={experimentalOn} onChange={e=>setExperimentalOn(e.target.checked)} />新しい評価方式を検証する（指数不足の補助評価・固定頭数。過去比較で優位性未確認）</label>
        <div className="mt-1">旧記録の予想は保存値を保持します。修正後の再予想を過去の的中実績には加えません。発走日時未入力の新規記録も事前検証とは分けます。</div>
      </div>
<div className="mx-3 mt-3 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <button onClick={()=>setSettingsOpen(v=>!v)} className="flex w-full items-center justify-between px-4 py-3 text-left">
          <div><div className="text-sm font-black text-slate-800">⚙️ 詳細設定</div><div className="text-[10px] text-slate-500">普段は閉じたままでOK。ウェイト・市場補正・学習設定</div></div>
          <span className="text-slate-500">{settingsOpen ? "▲" : "▼"}</span>
        </button>
        {settingsOpen && <div className="border-t border-slate-100 pb-3">
      {/* 4軸ウェイト設定 */}
      <div className="bg-white mx-3 mt-3 rounded-lg shadow-sm border border-gray-200 p-3">
        <div className="text-xs font-bold text-gray-500 mb-2">4軸ウェイト設定（合計 {wSum}）</div><div className="text-[11px] text-gray-500 mb-2">2026-12-10検証で初期値を全体最高0・5走平均40・距離0・コース20へ変更しました。旧初期値（35・20・36・20）のまま保存されていた設定は自動で移行します。</div>
        {[
          ["best", "全体最高"],
          ["avg5", "5走平均"],
          ["dist", "距離指数"],
          ["course", "コース指数"],
        ].map(([key, label]) => (
          <div key={key} className="flex items-center gap-2 mb-1">
            <span className="text-xs w-16 text-gray-600">{label}</span>
            <input type="range" min="0" max="60" value={weights[key]} onChange={(e) => setW(key, e.target.value)} className="flex-1" />
            <span className="text-xs w-8 text-right font-mono">{weights[key]}</span>
          </div>
        ))}
      </div>

      {/* オッズ補正 */}
      <div className="bg-white mx-3 mt-3 rounded-lg shadow-sm border border-gray-200 p-3">
        <label className="flex items-center gap-2 text-xs font-bold text-gray-600 mb-2">
          <input type="checkbox" checked={oddsOn} onChange={(e) => setOddsOn(e.target.checked)} />
          市場人気補正を有効化（低オッズを弱く加点）
        </label>
        {oddsOn && (
          <div>
            <div className="text-xs text-gray-500 mb-1">補正強度: {oddsStrength}%（推奨 6〜12）</div>
            <input type="range" min="0" max="20" value={oddsStrength} onChange={(e) => setOddsStrength(Number(e.target.value))} className="w-full" />
          </div>
        )}
        {!oddsOn && marketStatus.available && (
          <div className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[11px] font-bold text-emerald-700">
            市場補正は自動で有効です（現在のレースはオッズ・人気データが {marketStatus.ok}/{marketStatus.total}頭にそろっています）
          </div>
        )}
        {marketStatus.dummyOdds?.isDummyRace && (
          <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] font-bold text-amber-700">
            ⚠ ダミーオッズを検出しました。オッズは欠損扱いにし、人気のみ使用します（人気 {marketStatus.popularityOk}/{marketStatus.total}頭）
          </div>
        )}
        {!oddsOn && !marketStatus.available && marketStatus.popularityAvailable && !marketStatus.dummyOdds?.isDummyRace && (
          <div className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[11px] font-bold text-emerald-700">
            人気補正は自動で有効です（人気データ {marketStatus.popularityOk}/{marketStatus.total}頭。オッズ加点・市場ブレンドは実オッズがある場合だけ使います）
          </div>
        )}
        {!oddsOn && !marketStatus.available && !marketStatus.popularityAvailable && marketStatus.ok > 0 && (
          <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] font-bold text-amber-700">
            ⚠ オッズ・人気データが {marketStatus.ok}/{marketStatus.total}頭のみのため市場補正は無効です（半数以上そろうと自動で有効になります）
          </div>
        )}
      </div>

      <div className="bg-white mx-3 mt-3 rounded-lg shadow-sm border border-gray-200 p-3">
        <label className="flex items-center gap-2 text-xs font-bold text-gray-600">
          <input type="checkbox" checked={learningOn} onChange={(e) => setLearningOn(e.target.checked)} />
          結果学習を予想へ反映（学習済み {historyCount}レース）
        </label>
        <div className="text-[11px] text-gray-400 mt-1">解析後は「レースを保存」。レース終了後は「3-11-5」のように1〜3着の馬番だけ入力すると、自動回顧と学習を行います。</div>
      </div>

        </div>}
      </div>
<div className="mx-3 mt-3 rounded-xl border border-violet-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><div className="font-black text-violet-900">🧠 自動学習</div><div className="text-[10px] text-gray-500">結果保存時に好走馬と凡走馬を比較して重みを自動調整</div></div><div className="text-sm font-black text-violet-700">{historyCount}レース学習</div></div>
        <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs"><div className="rounded bg-violet-50 p-2"><div className="text-gray-500">◎勝率</div><div className="font-black">{learningSummary.topTotal ? Math.round(learningSummary.topWin/learningSummary.topTotal*100) : 0}% <span className="text-[9px] text-gray-400">({learningSummary.topWin}/{learningSummary.topTotal})</span></div></div><div className="rounded bg-violet-50 p-2"><div className="text-gray-500">◎複勝率</div><div className="font-black">{learningSummary.topTotal ? Math.round(learningSummary.topPlace/learningSummary.topTotal*100) : 0}% <span className="text-[9px] text-gray-400">({learningSummary.topPlace}/{learningSummary.topTotal})</span></div></div><div className="rounded bg-violet-50 p-2"><div className="text-gray-500">印の3着内捕捉率</div><div className="font-black">{learningSummary.totalTop3 ? Math.round(learningSummary.markedTop3/learningSummary.totalTop3*100) : 0}% <span className="text-[9px] text-gray-400">({learningSummary.markedTop3}/{learningSummary.totalTop3})</span></div></div></div>
        <div className="mt-2 flex flex-wrap items-center gap-2"><button onClick={relearnAllCompleted} className="rounded bg-violet-700 px-3 py-1.5 text-[10px] font-black text-white">既存結果から全再学習</button><span className="text-[10px] text-gray-500">1〜3着だけで、上位3頭とその他を比較。差が小さい項目は動かしません。</span></div>
        {learningHistory.length>0 && <div className="mt-2 rounded bg-violet-50 p-2 text-[10px] text-violet-900"><div className="font-black">直近の学習変更</div><div className="mt-1">{Object.entries(learningHistory[0].changes||{}).map(([k,v]:any)=>`${k} ${v>0?"+":""}${Number(v).toFixed(3)}`).join(" / ") || "変更なし"}</div></div>}
        <div className="mt-2 flex flex-wrap gap-1 text-[10px] text-gray-600">{Object.entries(learned).map(([k,v])=><span key={k} className="rounded bg-gray-100 px-2 py-1">{k}: {Number(v).toFixed(2)}</span>)}</div>
        <div className="mt-1 text-[10px] text-gray-400">係数の可動範囲: training 0.75〜1.15 / comment・condition 0.75〜1.10 / value 0.65〜1.20 / pace・ground・classFit・jockey・gate・body・pedigree 0.75〜1.25（範囲外には動かしません）。各レースへの学習の影響は、保存レースの「AI回顧」で学習OFF再計算との比較として表示します。</div>
      </div>
</main>}
<nav aria-label="メインメニュー" className="app-bottom-nav"><div role="tablist" aria-label="ページを切り替え" className="app-tabs">
{APP_PAGES.map((page,index)=><button key={page.id} id={`tab-${page.id}`} type="button" role="tab" aria-selected={appPage===page.id} aria-controls={`page-${page.id}`} tabIndex={appPage===page.id?0:-1} onClick={()=>openPage(page.id)} onKeyDown={event=>{
if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?APP_PAGES.length-1:(index+(event.key==='ArrowRight'?1:-1)+APP_PAGES.length)%APP_PAGES.length;
openPage(APP_PAGES[next].id);document.getElementById(`tab-${APP_PAGES[next].id}`)?.focus();
}} className={`app-tab ${appPage===page.id?'app-tab-active':''}`}><span aria-hidden="true" className="app-tab-icon">{page.icon}</span><span>{page.label}</span></button>)}
</div></nav>
</div>
  );
}

