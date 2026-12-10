// 市場情報(単勝オッズ・人気)の固定保存。採点への使用設定(marketOn / oddsOn)とは独立。
// - lockedAt(予想を固定した時刻)と capturedAt(オッズを取得した時刻)は別々に保存する。
// - 時刻の根拠がなければ capturedAt は null、basis は 'unknown'。推測で補わない。
// - 全頭分の取得状況・欠損理由を残す。欠けていれば市場候補は「生成不可」と記録する。
// - 空データで既存の市場情報を上書きしない(mergeMarketSnapshots)。
export const MARKET_SNAPSHOT_VERSION = 'market-snapshot-v1';
export const MARKET_ISSUE_LIMIT = 30;
export const MARKET_REASON_UNSTATED = '理由未記載';
export const MARKET_ATTEMPT_LIMIT = 20;

const NON_STARTER = ['取消', '除外', 'DNS'];
const isNonStarter = (status: any) => NON_STARTER.includes(String(status ?? ''));

// 旧形式(文字列)・新形式(数値/null/未指定)を同じ文字列表現にそろえる。値の解釈はしない。
export function marketText(v: any, max = 100): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'string') return v.length > max ? '' : v;
  return '';
}

export function validOdds(v: any): number | null {
  const text = marketText(v).replace(/,/g, '').trim();
  if (!/^\d{1,4}(?:\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 1 && n < 10000 ? n : null;
}

export function validPopularity(v: any): number | null {
  const text = marketText(v).trim();
  if (!/^\d{1,2}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 20 ? n : null;
}

export function validGomaProb(v: any): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : null;
}

export interface DummyOddsDetection {
  isDummyRace: boolean;
  sentinelCount: number;
  highSentinelCount: number;
  lowSentinelCount: number;
  reason: string | null;
}

// 2026-10-24・25の38レースで確認したダミー型は、999.9が多数並び、
// 残りのオッズも同じ値の大量重複を伴う合成値で、人気だけが実値だった。
// 実オッズの誤検出を避けるため、999.9が1頭だけの場合はその値だけを
// センチネルとして欠損扱いにし、レース全体のオッズは捨てない。
// レース全体をダミーと判定するのは次のいずれか:
//   1) 1.0以下のオッズがある（単勝オッズとして成立しないプレースホルダ）
//   2) 999以上のオッズが2頭以上ある
//   3) 999以上のオッズが1頭で、別の同じオッズが3頭以上重複する
// 390レース＋朝オッズ61レース＋日付なし288レースでは、この規則で
// ダミー38レースだけが該当し、実オッズ側の該当は0だった。
export function detectDummyOdds(rows: any[]): DummyOddsDetection {
  const starters = (rows || []).filter(r => !isNonStarter(r?.raceStatus));
  const values = starters.map(r => validOdds(r?.odds)).filter((v): v is number => v !== null);
  const highSentinelCount = values.filter(v => v >= 999).length;
  const lowSentinelCount = values.filter(v => v <= 1).length;
  const sentinelCount = highSentinelCount + lowSentinelCount;
  const otherCounts = new Map<number, number>();
  for (const v of values) {
    if (v >= 999 || v <= 1) continue;
    otherCounts.set(v, (otherCounts.get(v) || 0) + 1);
  }
  const maxDuplicate = otherCounts.size ? Math.max(...otherCounts.values()) : 0;
  const isDummyRace = lowSentinelCount > 0 || highSentinelCount >= 2 || (highSentinelCount === 1 && maxDuplicate >= 3);
  return {
    isDummyRace,
    sentinelCount,
    highSentinelCount,
    lowSentinelCount,
    reason: isDummyRace
      ? `ダミーオッズ検出（999.9等のセンチネル${sentinelCount}頭）。オッズは欠損扱いにし、人気のみ使用します`
      : sentinelCount
        ? `センチネルオッズ${sentinelCount}頭を欠損扱いにしました`
        : null,
  };
}

export function isSentinelOdds(v: any): boolean {
  const n = validOdds(v);
  return n !== null && (n >= 999 || n <= 1);
}

// 計算に使えるオッズ。ダミーレースでは全オッズ、通常レースでも
// センチネル値そのものは欠損として扱う。人気は別に保持・使用する。
export function usableOdds(rows: any[], row: any): number | null {
  if (detectDummyOdds(rows).isDummyRace || isSentinelOdds(row?.odds)) return null;
  const n = validOdds(row?.odds);
  return n !== null && n > 1 ? n : null;
}

export function isoOrNull(v: any): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export type MarketRowStatus = 'ok' | 'missing' | 'invalid' | 'dummy' | 'scratched';

export interface MarketRow {
  umaban: string;
  name: string;
  odds: string;
  ninki: string;
  // ごま推定勝率（任意・シャドー記録専用）。本番印の計算には使わない。
  gomaProb?: string | null;
  raceStatus: string;
  captureStatus: MarketRowStatus;
  missingReason: string | null;
  oddsDisplay: string | null;   // 取得元ページに表示されていた文字列そのまま(例 "0.0")。入力にあるときだけ。
}

export interface MarketSnapshot {
  version: string;
  status: 'complete' | 'partial' | 'missing';
  source: { name: string | null; url: string | null };
  capturedAt: string | null;
  capturedAtBasis: 'declared' | 'page' | 'unknown';
  siteUpdatedAt: string | null;
  siteUpdatedAtBasis: 'declared' | 'unknown';
  rows: MarketRow[];
  counts: { total: number; starters: number; scratched: number; withOdds: number; withPopularity: number; withGomaProb: number; missing: number; invalid: number; dummy: number };
  dummyOdds?: DummyOddsDetection;
  goma?: { generatedAt: string | null; version: string | null; complete: boolean; sum: number | null };
  issues: string[];
  missingReason: string | null;
  attempts?: any[];
}

export interface BuildMarketInput {
  rows: any[];
  capturedAt?: any;          // 取得時刻の根拠(market.capturedAt)。無ければ pageCapturedAt を弱い根拠として使う。
  pageCapturedAt?: any;      // 出馬表ページ全体の取得時刻(旧形式)。同じページのオッズ取得時刻とみなす。
  siteUpdatedAt?: any;
  sourceName?: any;
  sourceUrl?: any;
  missingReason?: any;
  gomaGeneratedAt?: any;
  gomaVersion?: any;
}

// 出走馬全頭分の取得状況を作る。値が無い/不正でも例外にしない(理由を残して続行)。
export function buildMarketSnapshot(input: BuildMarketInput): MarketSnapshot {
  const reason = typeof input.missingReason === 'string' && input.missingReason.trim() ? input.missingReason.trim().slice(0, 200) : null;
  const dummyOdds = detectDummyOdds(input.rows || []);
  const rows: MarketRow[] = (input.rows || []).map((r: any) => {
    const odds = marketText(r?.odds), ninki = marketText(r?.ninki), raceStatus = marketText(r?.raceStatus);
    const goma = validGomaProb(r?.gomaProb);
    const display = typeof r?.oddsDisplay === 'string' && r.oddsDisplay.trim() ? r.oddsDisplay.trim().slice(0, 50) : null;
    const rowReason = typeof r?.oddsMissingReason === 'string' && r.oddsMissingReason.trim() ? r.oddsMissingReason.trim().slice(0, 200) : null;
    let captureStatus: MarketRowStatus;
    if (isNonStarter(raceStatus)) captureStatus = 'scratched';
    else if (odds.trim() === '') captureStatus = 'missing';
    else if (validOdds(odds) === null) captureStatus = 'invalid';
    else if (dummyOdds.isDummyRace || isSentinelOdds(odds)) captureStatus = 'dummy';
    else captureStatus = 'ok';
    return {
      umaban: marketText(r?.umaban), name: marketText(r?.name), odds, ninki,
      gomaProb: goma === null ? null : String(goma),
      raceStatus, captureStatus, oddsDisplay: display,
      missingReason: captureStatus === 'ok' || captureStatus === 'scratched' ? null
        : captureStatus === 'dummy' ? (dummyOdds.reason || 'ダミーオッズのため欠損扱い')
        : rowReason || reason || MARKET_REASON_UNSTATED
    };
  });
  const starters = rows.filter(r => r.captureStatus !== 'scratched');
  const withOdds = starters.filter(r => r.captureStatus === 'ok').length;
  // 人気はダミーオッズのレースでも実値だったため、オッズの状態とは独立に数える。
  const withPopularity = starters.filter(r => validPopularity(r.ninki) !== null).length;
  const gomaValues = starters.map(r => validGomaProb(r.gomaProb));
  const withGomaProb = gomaValues.filter(v => v !== null).length;
  const gomaSum = withGomaProb ? gomaValues.reduce((sum, v) => sum + (v || 0), 0) : null;
  const gomaComplete = starters.length > 0 && withGomaProb === starters.length && gomaSum !== null && Math.abs(gomaSum - 1) <= 0.02;
  const missing = starters.filter(r => r.captureStatus === 'missing').length;
  const invalid = starters.filter(r => r.captureStatus === 'invalid').length;
  const dummy = starters.filter(r => r.captureStatus === 'dummy').length;
  const counts = { total: rows.length, starters: starters.length, scratched: rows.length - starters.length, withOdds, withPopularity, withGomaProb, missing, invalid, dummy };
  const issues: string[] = [];
  if (starters.length === 0) issues.push('出走馬がありません');
  if (dummyOdds.reason) issues.push(dummyOdds.reason);
  if (missing) issues.push(`オッズ未取得 ${missing}/${starters.length}頭`);
  if (invalid) issues.push(`オッズ不正 ${invalid}/${starters.length}頭`);
  if (withPopularity < starters.length) issues.push(`人気未取得または不正 ${starters.length - withPopularity}/${starters.length}頭`);
  if (withGomaProb > 0 && !gomaComplete) issues.push(`ごま推定勝率が不完全です（${withGomaProb}/${starters.length}頭、合計${gomaSum === null ? '不明' : gomaSum.toFixed(3)}）`);
  // 同じ表示オッズの順位差は警告しない。大小関係が逆転した組だけを数える。
  // ダミー・センチネルは計算対象から外す。
  const ranked=starters.filter(r=>r.captureStatus==='ok'&&validOdds(r.odds)!==null&&validPopularity(r.ninki)!==null);
  let inversions=0;
  for(let i=0;i<ranked.length;i++)for(let j=i+1;j<ranked.length;j++){
    const a=ranked[i],b=ranked[j];
    if((validOdds(a.odds)!-validOdds(b.odds)!)*(validPopularity(a.ninki)!-validPopularity(b.ninki)!)<0)inversions++;
  }
  const popularity=ranked.map(r=>validPopularity(r.ninki));
  if(inversions||new Set(popularity).size!==popularity.length)issues.push(`人気とオッズの整合性を要確認（逆転${inversions}組${new Set(popularity).size!==popularity.length?'・人気重複あり':''}）`);
  const status: MarketSnapshot['status'] = withOdds === 0 ? 'missing' : withOdds === starters.length && withPopularity === starters.length ? 'complete' : 'partial';
  const declared = isoOrNull(input.capturedAt), page = isoOrNull(input.pageCapturedAt);
  // オッズ・人気・ごま推定のいずれも無いときだけ、取得時刻を持たせない。
  // ダミーオッズでも人気・ごま推定の取得証拠として時刻は保持する。
  const capturedAt = withOdds === 0 && withPopularity === 0 && withGomaProb === 0 ? null : declared || (input.capturedAt === undefined ? page : null);
  const siteUpdatedAt = isoOrNull(input.siteUpdatedAt);
  const gomaGeneratedAt = isoOrNull(input.gomaGeneratedAt);
  return {
    version: MARKET_SNAPSHOT_VERSION,
    status,
    source: { name: typeof input.sourceName === 'string' ? input.sourceName.slice(0, 100) : null, url: typeof input.sourceUrl === 'string' ? input.sourceUrl.slice(0, 500) : null },
    capturedAt,
    capturedAtBasis: capturedAt === null ? 'unknown' : declared ? 'declared' : 'page',
    siteUpdatedAt,
    siteUpdatedAtBasis: siteUpdatedAt === null ? 'unknown' : 'declared',
    rows, counts, dummyOdds,
    goma: { generatedAt: gomaGeneratedAt, version: typeof input.gomaVersion === 'string' && input.gomaVersion.trim() ? input.gomaVersion.trim().slice(0, 100) : null, complete: gomaComplete, sum: gomaSum },
    issues: issues.slice(0, MARKET_ISSUE_LIMIT),
    missingReason: reason
  };
}

export type MarketTiming = 'pre-start-verified' | 'capture-time-unknown' | 'captured-after-lock' | 'captured-after-start' | 'start-time-unknown' | 'locked-after-start';

// capturedAt <= lockedAt < 発走時刻 を確認する。満たさない/確認できない場合は理由を返す。
export function marketTiming(snapshot: MarketSnapshot | null | undefined, lockedAt: any, scheduledStart: any): MarketTiming {
  const captured = Date.parse(String(snapshot?.capturedAt ?? '')), locked = Date.parse(String(lockedAt ?? '')), start = Date.parse(String(scheduledStart ?? ''));
  if (!Number.isFinite(captured)) return 'capture-time-unknown';
  if (!Number.isFinite(locked)) return 'capture-time-unknown';
  if (!Number.isFinite(start)) return 'start-time-unknown';
  if (captured >= start) return 'captured-after-start';
  if (captured > locked) return 'captured-after-lock';
  if (locked >= start) return 'locked-after-start';
  return 'pre-start-verified';
}

const TIMING_REASON: Record<MarketTiming, string> = {
  'pre-start-verified': '',
  'capture-time-unknown': 'オッズ取得時刻が不明です',
  'captured-after-lock': 'オッズ取得が予想固定より後です',
  'captured-after-start': 'オッズ取得が発走後です',
  'start-time-unknown': '発走時刻が不明で、取得が発走前か確認できません',
  'locked-after-start': '予想固定が発走後です'
};

export interface MarketCandidateStatus { usable: boolean; reason: string | null; timing: MarketTiming }

// 市場を使う候補(市場のみ・市場+モデル)を作れるか。欠けていれば「生成不可」と理由を返す。
export function marketCandidateStatus(snapshot: MarketSnapshot | null | undefined, timing: MarketTiming): MarketCandidateStatus {
  if (!snapshot) return { usable: false, reason: '生成不可: 市場情報が保存されていません', timing };
  if (snapshot.status !== 'complete') return { usable: false, reason: `生成不可: 全頭のオッズ・人気がそろっていません(${snapshot.issues.join('、') || snapshot.missingReason || '理由未記載'})`, timing };
  if (timing !== 'pre-start-verified') return { usable: false, reason: `生成不可: ${TIMING_REASON[timing]}`, timing };
  return { usable: true, reason: null, timing };
}

// 市場情報の優劣。取得時刻の新旧より先に「全頭そろっているか」を見る。
const rank = (s: MarketSnapshot | null | undefined) => (!s ? -1 : s.status === 'complete' ? 2 : s.status === 'partial' ? 1 : 0);

export interface MergeResult { snapshot: MarketSnapshot | null; adopted: 'incoming' | 'existing' | 'none'; reason: string }

// 取得失敗・欠損の再取得で、既存の市場情報を空データや劣るデータで上書きしない。
// 採用条件: 取得できた頭数が既存以上、かつ(取得時刻が既存以後 または 既存の時刻が不明)。
export function mergeMarketSnapshots(existing: MarketSnapshot | null | undefined, incoming: MarketSnapshot | null | undefined, now: string = new Date().toISOString()): MergeResult {
  const note = (snap: MarketSnapshot, outcome: string, reason: string) => ({
    ...snap,
    attempts: [...(existing?.attempts || []), { at: now, incomingStatus: incoming?.status ?? 'none', incomingCapturedAt: incoming?.capturedAt ?? null, withOdds: incoming?.counts.withOdds ?? 0, outcome, reason }].slice(-MARKET_ATTEMPT_LIMIT)
  });
  if (!incoming && !existing) return { snapshot: null, adopted: 'none', reason: '市場情報なし' };
  if (!incoming) return { snapshot: existing!, adopted: 'existing', reason: '新しい取得なし。既存を保持' };
  if (!existing || existing.counts.withOdds === 0) {
    return { snapshot: note(incoming, 'adopted', existing ? '既存はオッズなし' : '初回取得'), adopted: 'incoming', reason: existing ? '既存はオッズなし' : '初回取得' };
  }
  if (marketIdentity(existing.rows) !== marketIdentity(incoming.rows)) return {snapshot: note(incoming, 'adopted', '出走馬が変わったため今回の取得を採用'), adopted: 'incoming', reason: '出走馬が変わったため今回の取得を採用'};
  if (incoming.counts.withOdds === 0) {
    return { snapshot: note(existing, 'kept-existing', '新しい取得にオッズがないため既存を保持'), adopted: 'existing', reason: '新しい取得にオッズがないため既存を保持' };
  }
  if (rank(incoming) < rank(existing) || incoming.counts.withOdds < existing.counts.withOdds) {
    return { snapshot: note(existing, 'kept-existing', '新しい取得の方が欠けているため既存を保持'), adopted: 'existing', reason: '新しい取得の方が欠けているため既存を保持' };
  }
  if (existing.capturedAt && !incoming.capturedAt) return {snapshot: note(existing, 'kept-existing', '取得時刻不明のデータには置き換えない'), adopted: 'existing', reason: '取得時刻不明のデータには置き換えない'};
  const a = Date.parse(String(incoming.capturedAt ?? '')), b = Date.parse(String(existing.capturedAt ?? ''));
  if (Number.isFinite(a) && Number.isFinite(b) && a < b) {
    return { snapshot: note(existing, 'kept-existing', '新しい取得の方が古い取得時刻のため既存を保持'), adopted: 'existing', reason: '新しい取得の方が古い取得時刻のため既存を保持' };
  }
  return { snapshot: note(incoming, 'adopted', '同等以上の内容で新しい取得'), adopted: 'incoming', reason: '同等以上の内容で新しい取得' };
}

// 取り込み時に、既存の下書き馬データの市場項目(odds/ninki/gomaProb)を保持する。
// 馬番+馬名が一致する馬だけ。ダミー・センチネル・不正オッズは欠損として運ぶ。
export function keepExistingMarketOnHorses(incomingHorses: any[], existingHorses: any[]): any[] {
  const key = (h: any) => `${h?.umaban}|${String(h?.name ?? '').normalize('NFKC').replace(/[\s・･]/g, '')}`;
  const old = new Map((existingHorses || []).map(h => [key(h), h]));
  const dummy = detectDummyOdds(existingHorses || []).isDummyRace;
  return incomingHorses.map(h => {
    const o = old.get(key(h));
    if (!o) return h;
    const odds = dummy || isSentinelOdds(o.odds) ? '' : marketText(o.odds);
    const goma = validGomaProb(o.gomaProb);
    return { ...h, odds, ninki: validPopularity(o.ninki) === null ? '' : marketText(o.ninki), gomaProb: goma === null ? '' : String(goma) };
  });
}

const marketIdentity = (rows:any[]) => JSON.stringify(rows.map(h=>[String(h.umaban),String(h.name).normalize('NFKC').replace(/[\s・･]/g,'')]).sort((a,b)=>Number(a[0])-Number(b[0])));
const marketValues = (rows:any[]) => {
  const dummy = detectDummyOdds(rows || []).isDummyRace;
  return JSON.stringify((rows || []).map(h => {
    const odds = dummy || isSentinelOdds(h.odds) || validOdds(h.odds) === null ? '' : marketText(h.odds);
    const ninki = validPopularity(h.ninki) === null ? '' : marketText(h.ninki);
    const goma = validGomaProb(h.gomaProb);
    return [String(h.umaban), String(h.name), odds, ninki, goma === null ? '' : String(goma), marketText(h.raceStatus)];
  }).sort((a,b)=>Number(a[0])-Number(b[0])));
};

// 馬データの inputSources に入れる市場の取得情報(kind='market')。
export function marketSourceEntry(snapshot: MarketSnapshot | null | undefined): any | null {
  if (!snapshot) return null;
  // 行ごとの欠損理由(入力JSONの oddsMissingReason)。馬データには載らないので、取得の記録に持たせて固定まで運ぶ。
  // ページ全体の理由と同じものは snapshot.missingReason から復元できるので重ねて持たない。
  const rowReasons: Record<string, string> = Object.fromEntries((snapshot.rows || [])
    .filter(r => (r.captureStatus === 'missing' || r.captureStatus === 'invalid' || r.captureStatus === 'dummy') && r.missingReason && r.missingReason !== MARKET_REASON_UNSTATED && r.missingReason !== snapshot.missingReason)
    .map(r => [String(r.umaban), r.missingReason as string]));
  // 元の表示文字列(oddsDisplay)。数値化した値・欠損理由・取得時刻とは別に残し、後から「本当に0.0表示だったか」を確認できるようにする。
  const rowDisplays: Record<string, string> = Object.fromEntries((snapshot.rows || [])
    .filter(r => typeof r.oddsDisplay === 'string' && r.oddsDisplay)
    .map(r => [String(r.umaban), r.oddsDisplay as string]));
  return {
    valuesSignature: marketValues(snapshot.rows),
    kind: 'market', url: snapshot.source.url, source: snapshot.source.name, capturedAt: snapshot.capturedAt, capturedAtBasis: snapshot.capturedAtBasis,
    siteUpdatedAt: snapshot.siteUpdatedAt, status: snapshot.status, missingReason: snapshot.missingReason,
    dummyOdds: snapshot.dummyOdds || null, goma: snapshot.goma || null,
    ...(Object.keys(rowReasons).length ? { rowReasons } : {}),
    ...(Object.keys(rowDisplays).length ? { rowDisplays } : {}),
    ...(snapshot.attempts ? { attempts: snapshot.attempts } : {})
  };
}

// 保存する馬データ(oddsが入っている)から、固定用のスナップショットを作る。
// 全頭の取得証拠と市場値が一致する場合だけ取得時刻を使用する。ページ時刻だけの過去データは不明。
export function snapshotFromHorses(horses: any[], sourceName?: string | null): MarketSnapshot {
  const entries = (horses || []).flatMap(h => h?.inputSources || []);
  const markets = (horses || []).map(h => (h.inputSources || []).find((p:any) => p?.kind === 'market'));
  const market = markets[0];
  const matches = !!market && markets.every(m => m && JSON.stringify(m) === JSON.stringify(market)) && market.valuesSignature === marketValues(horses);
  const reasons = matches && market.rowReasons && typeof market.rowReasons === 'object' ? market.rowReasons : {};
  const displays = matches && market.rowDisplays && typeof market.rowDisplays === 'object' ? market.rowDisplays : {};
  const reasonOf = (h: any) => { const v = reasons[String(h?.umaban)]; return typeof v === 'string' && v.trim() ? v : undefined; };
  const displayOf = (h: any) => { const v = displays[String(h?.umaban)]; return typeof v === 'string' && v.trim() ? v : undefined; };
  const snap = buildMarketSnapshot({
    rows: (horses || []).map(h => (reasonOf(h) || displayOf(h) ? { ...h, ...(reasonOf(h) ? { oddsMissingReason: reasonOf(h) } : {}), ...(displayOf(h) ? { oddsDisplay: displayOf(h) } : {}) } : h)),
    capturedAt: matches ? market.capturedAt : null,
    pageCapturedAt: null,
    siteUpdatedAt: matches ? market.siteUpdatedAt : null,
    sourceName: market?.source ?? sourceName ?? null,
    sourceUrl: market?.url ?? null,
    missingReason: matches ? market?.missingReason : null,
    gomaGeneratedAt: matches ? market?.goma?.generatedAt : null,
    gomaVersion: matches ? market?.goma?.version : null
  });
  return market?.attempts ? { ...snap, attempts: market.attempts } : snap;
}

// 予想固定(lock)に入れる最終形。lockedAt と capturedAt は別項目で、発走前の順序と候補の生成可否も一緒に残す。
export function lockMarketSnapshot(snapshot: MarketSnapshot, lockedAt: string, scheduledStart: any) {
  const timing = marketTiming(snapshot, lockedAt, scheduledStart);
  return { ...snapshot, lockedAt, scheduledStart: scheduledStart || null, timing, candidate: marketCandidateStatus(snapshot, timing) };
}
