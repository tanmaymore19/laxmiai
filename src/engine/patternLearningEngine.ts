import type { LiveQuantitativeSignal } from './riskEngine.ts';
import type {
  AutoStrategyRanking,
  BrokerProvider,
  BtcMacroTrendState,
  EmaAlignmentState,
  LearnedPatternCategory,
  LearnedPatternRecord,
  LearningOutcomeKind,
  LearningSnapshotRecord,
  LivePatternMatchEvaluation,
  MarketRegimeBucket,
  MarketTicker,
  PatternMemorySummary,
  PreTradeAuditResult,
  TradeDirection,
  TradeMistakeCategory,
  TradeReflectionRule,
} from '../types/trading.ts';

export const MIN_PROMOTION_SAMPLES = 10;

export interface EntryMarketContext {
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  marketRegime: MarketRegimeBucket;
  rsi14: number;
  macdHist: number;
  emaAlignment: EmaAlignmentState;
  volumeRatio: number;
  spreadPct: number;
  atrPct: number;
  confluenceScore: number;
  hourIst: number;
  timeBucketIst: string;
  entryQuality: string;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function sanitizePairKey(pair: string): string {
  const cleaned = String(pair || '')
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]/g, '')
    .slice(0, 36);
  return cleaned.length >= 3 ? cleaned : 'BTCINR';
}

export function extractBaseAsset(pair: string): string {
  const p = sanitizePairKey(pair);
  if (/^(C|P)-([A-Z0-9]+)-/.test(p)) {
    const m = p.match(/^(?:C|P)-([A-Z0-9]+)-/);
    if (m?.[1]) return m[1];
  }
  return p
    .replace(/(USDT|USDC|USD|INR)$/i, '')
    .replace(/[-_]+$/g, '') || p.slice(0, 6);
}

export function getIstTimeContext(tsMs = Date.now()): {
  hourIst: number;
  timeBucketIst: string;
} {
  // IST is UTC + 5h30m (19,800,000 ms)
  const istDate = new Date(tsMs + 5.5 * 60 * 60 * 1000);
  const hourIst = clamp(istDate.getUTCHours(), 0, 23);
  let timeBucketIst = '08:00-12:00 IST';
  if (hourIst < 4) timeBucketIst = '00:00-04:00 IST';
  else if (hourIst < 8) timeBucketIst = '04:00-08:00 IST';
  else if (hourIst < 12) timeBucketIst = '08:00-12:00 IST';
  else if (hourIst < 16) timeBucketIst = '12:00-16:00 IST';
  else if (hourIst < 20) timeBucketIst = '16:00-20:00 IST';
  else timeBucketIst = '20:00-24:00 IST';
  return { hourIst, timeBucketIst };
}

export function classifyEmaAlignment(sig?: LiveQuantitativeSignal | null): EmaAlignmentState {
  if (!sig) return 'NEUTRAL_FLAT';
  if (sig.ema9Inr > sig.ema21Inr * 1.0008 && sig.lastCloseInr >= sig.ema9Inr * 0.998) {
    return 'BULLISH_STACK';
  }
  if (sig.ema9Inr < sig.ema21Inr * 0.9992 && sig.lastCloseInr <= sig.ema9Inr * 1.002) {
    return 'BEARISH_STACK';
  }
  return 'NEUTRAL_FLAT';
}

export function classifyMarketRegime(
  sig?: LiveQuantitativeSignal | null,
  ticker?: MarketTicker | null
): MarketRegimeBucket {
  if (!sig) {
    const absChg = Math.abs(ticker?.change24hPct ?? 0);
    if (absChg >= 6) return 'High Volatility';
    if (absChg >= 2.5) return 'Trending';
    return 'Sideways';
  }
  const emaGapPct =
    sig.ema21Inr > 0 ? Math.abs((sig.ema9Inr - sig.ema21Inr) / sig.ema21Inr) * 100 : 0;
  if (sig.volumeRatio >= 1.55 && sig.macdHist > 0 && sig.lastCloseInr > sig.vwapInr) {
    return 'Breakout';
  }
  if (sig.atrPct >= 1.85 || Math.abs(ticker?.change24hPct ?? 0) >= 6.5) {
    return 'High Volatility';
  }
  if (emaGapPct >= 0.25 && (sig.rsi14 >= 54 || sig.rsi14 <= 42)) {
    return 'Trending';
  }
  return 'Sideways';
}

export function classifyEntryQuality(
  confluenceScore: number,
  volumeRatio: number,
  spreadPct: number
): string {
  if (confluenceScore >= 76 && volumeRatio >= 1.25 && spreadPct <= 0.35) return 'High Confluence';
  if (confluenceScore >= 64 && volumeRatio >= 1.05) return 'Strong Momentum';
  if (confluenceScore >= 52) return 'Standard Setup';
  return 'Cautious Entry';
}

export function buildEntryContext(params: {
  sig?: LiveQuantitativeSignal | null;
  ticker?: MarketTicker | null;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  tsMs?: number;
}): EntryMarketContext {
  const { sig, ticker, marketType } = params;
  const tsMs = params.tsMs ?? Date.now();
  const { hourIst, timeBucketIst } = getIstTimeContext(tsMs);
  const spreadPct =
    ticker && ticker.bidInr > 0 && ticker.askInr > 0
      ? round2(clamp(((ticker.askInr - ticker.bidInr) / ticker.askInr) * 100, 0, 100))
      : 0.12;
  const confluenceScore = round2(clamp(sig?.confluenceScore ?? 55, 0, 100));
  const volumeRatio = round2(clamp(sig?.volumeRatio ?? 1.0, 0, 1000));
  return {
    marketType,
    marketRegime: classifyMarketRegime(sig, ticker),
    rsi14: round2(clamp(sig?.rsi14 ?? 50, 0, 100)),
    macdHist: round2(clamp(sig?.macdHist ?? 0, -100_000_000, 100_000_000)),
    emaAlignment: classifyEmaAlignment(sig),
    volumeRatio,
    spreadPct,
    atrPct: round2(clamp(sig?.atrPct ?? 0.8, 0, 100)),
    confluenceScore,
    hourIst,
    timeBucketIst,
    entryQuality: classifyEntryQuality(confluenceScore, volumeRatio, spreadPct),
  };
}

export function createLearningSnapshot(params: {
  pair: string;
  broker: BrokerProvider;
  outcomeKind: LearningOutcomeKind;
  strategyUsed: string;
  context: EntryMarketContext;
  holdDurationSec: number;
  feesInr: number;
  netPnlInr: number;
  maxDrawdownPct: number;
  exitReason: string;
  recordedAtMs?: number;
}): LearningSnapshotRecord {
  const now = params.recordedAtMs ?? Date.now();
  const id = `lsnap_${now}_${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    pair: sanitizePairKey(params.pair),
    broker: params.broker,
    marketType: params.context.marketType,
    outcomeKind: params.outcomeKind,
    marketRegime: params.context.marketRegime,
    strategyUsed: String(params.strategyUsed || 'LaxmiAI Quant').trim().slice(0, 80) || 'LaxmiAI Quant',
    rsi14: round2(clamp(params.context.rsi14, 0, 100)),
    macdHist: round2(clamp(params.context.macdHist, -100_000_000, 100_000_000)),
    emaAlignment: params.context.emaAlignment,
    volumeRatio: round2(clamp(params.context.volumeRatio, 0, 1000)),
    spreadPct: round2(clamp(params.context.spreadPct, 0, 100)),
    atrPct: round2(clamp(params.context.atrPct, 0, 100)),
    confluenceScore: round2(clamp(params.context.confluenceScore, 0, 100)),
    hourIst: clamp(Math.trunc(params.context.hourIst), 0, 23),
    timeBucketIst: String(params.context.timeBucketIst || '08:00-12:00 IST').slice(0, 32),
    entryQuality: String(params.context.entryQuality || 'Standard Setup').slice(0, 40),
    holdDurationSec: Math.round(clamp(params.holdDurationSec, 0, 31_536_000)),
    feesInr: round2(clamp(params.feesInr, 0, 100_000_000)),
    netPnlInr: round2(clamp(params.netPnlInr, -1_000_000_000, 1_000_000_000)),
    maxDrawdownPct: round2(clamp(params.maxDrawdownPct, 0, 100)),
    exitReason: String(params.exitReason || 'Completed').trim().slice(0, 140) || 'Completed',
    recordedAtMs: now,
  };
}

function getVolumeBucket(volRatio: number): 'HIGH_VOL' | 'NORMAL_VOL' | 'LOW_VOL' {
  if (volRatio >= 1.35) return 'HIGH_VOL';
  if (volRatio <= 0.85) return 'LOW_VOL';
  return 'NORMAL_VOL';
}

function getRsiBucket(rsi: number): 'RSI_STRONG' | 'RSI_MID' | 'RSI_OVEREXTENDED' {
  if (rsi >= 68) return 'RSI_OVEREXTENDED';
  if (rsi >= 52) return 'RSI_STRONG';
  return 'RSI_MID';
}

function slugId(signatureKey: string): string {
  const clean = signatureKey
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 90);
  return `pat_${clean || 'general'}`;
}

interface CandidateCluster {
  signatureKey: string;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS' | 'ALL';
  marketRegime: MarketRegimeBucket | 'ALL';
  pairFilter: string;
  timeBucketIst: string;
  defaultTitle: string;
  defaultSummaryWinning: string;
  defaultSummaryTrap: string;
  snapshots: LearningSnapshotRecord[];
}

export function discoverPatternsDeterministically(params: {
  snapshots: LearningSnapshotRecord[];
  existingPatterns?: LearnedPatternRecord[];
  rankings?: AutoStrategyRanking[];
  nowMs?: number;
}): LearnedPatternRecord[] {
  const nowMs = params.nowMs ?? Date.now();
  const tradeSnapshots = params.snapshots.filter(
    (s) => s.outcomeKind === 'COMPLETED_TRADE' || s.outcomeKind === 'PAPER_TRADE'
  );
  if (tradeSnapshots.length === 0) {
    return [];
  }

  const existingBySig = new Map<string, LearnedPatternRecord>(
    (params.existingPatterns ?? []).map((p) => [p.signatureKey, p])
  );
  const rankings = params.rankings ?? [];

  const clusters = new Map<string, CandidateCluster>();
  const addToCluster = (
    signatureKey: string,
    meta: Omit<CandidateCluster, 'signatureKey' | 'snapshots'>,
    snap: LearningSnapshotRecord
  ) => {
    const existing = clusters.get(signatureKey);
    if (existing) {
      existing.snapshots.push(snap);
    } else {
      clusters.set(signatureKey, {
        signatureKey,
        ...meta,
        snapshots: [snap],
      });
    }
  };

  for (const s of tradeSnapshots) {
    const volBucket = getVolumeBucket(s.volumeRatio);
    const volLabel =
      volBucket === 'HIGH_VOL'
        ? 'High-Volume'
        : volBucket === 'LOW_VOL'
          ? 'Low-Volume'
          : 'Normal-Volume';
    const rsiBucket = getRsiBucket(s.rsi14);
    const rsiLabel =
      rsiBucket === 'RSI_OVEREXTENDED'
        ? 'Overextended RSI (>68)'
        : rsiBucket === 'RSI_STRONG'
          ? 'Bullish RSI (52–68)'
          : 'Soft RSI (<52)';
    const baseAsset = extractBaseAsset(s.pair);
    const mktLabel =
      s.marketType === 'FUTURES' ? 'Futures' : s.marketType === 'OPTIONS' ? 'Options' : 'Spot';

    // Dimension 1: MarketType + Regime + Volume Bucket
    addToCluster(
      `MKT_VOL|${s.marketType}|${s.marketRegime}|${volBucket}`,
      {
        marketType: s.marketType,
        marketRegime: s.marketRegime,
        pairFilter: 'ALL',
        timeBucketIst: 'ALL',
        defaultTitle: `${volLabel} ${s.marketRegime} in ${mktLabel}`,
        defaultSummaryWinning: `${volLabel} ${s.marketRegime.toLowerCase()} setups in ${mktLabel} delivered consistent net profits with controlled drawdown.`,
        defaultSummaryTrap: `${volLabel} ${s.marketRegime.toLowerCase()} setups in ${mktLabel} repeatedly produced false moves or stop-outs.`,
      },
      s
    );

    // Dimension 2: MarketType + Regime + IST Time Window
    addToCluster(
      `MKT_TIME|${s.marketType}|${s.marketRegime}|${s.timeBucketIst}`,
      {
        marketType: s.marketType,
        marketRegime: s.marketRegime,
        pairFilter: 'ALL',
        timeBucketIst: s.timeBucketIst,
        defaultTitle: `${mktLabel} ${s.marketRegime} (${s.timeBucketIst})`,
        defaultSummaryWinning: `${mktLabel} ${s.marketRegime.toLowerCase()} trades during ${s.timeBucketIst} showed repeatable positive net expectancy.`,
        defaultSummaryTrap: `${mktLabel} ${s.marketRegime.toLowerCase()} entries during ${s.timeBucketIst} frequently whipsawed and eroded net P&L.`,
      },
      s
    );

    // Dimension 3: Asset + MarketType + Regime
    addToCluster(
      `ASSET_REG|${baseAsset}|${s.marketType}|${s.marketRegime}`,
      {
        marketType: s.marketType,
        marketRegime: s.marketRegime,
        pairFilter: baseAsset,
        timeBucketIst: 'ALL',
        defaultTitle: `${baseAsset} ${mktLabel} · ${s.marketRegime}`,
        defaultSummaryWinning: `${baseAsset} ${mktLabel} trades in ${s.marketRegime.toLowerCase()} conditions consistently cleared fees and locked net gains.`,
        defaultSummaryTrap: `${baseAsset} ${mktLabel} trades in ${s.marketRegime.toLowerCase()} conditions repeatedly underperformed after fees.`,
      },
      s
    );

    // Dimension 4: Regime + RSI Zone + EMA Alignment
    addToCluster(
      `TECH_SIG|${s.marketType}|${s.marketRegime}|${rsiBucket}|${s.emaAlignment}`,
      {
        marketType: s.marketType,
        marketRegime: s.marketRegime,
        pairFilter: 'ALL',
        timeBucketIst: 'ALL',
        defaultTitle: `${mktLabel} ${s.marketRegime} · ${rsiLabel}`,
        defaultSummaryWinning: `${rsiLabel} with ${s.emaAlignment.replace('_', ' ').toLowerCase()} in ${s.marketRegime.toLowerCase()} ${mktLabel} setups produced high-quality entries.`,
        defaultSummaryTrap: `Chasing ${rsiLabel.toLowerCase()} in ${s.marketRegime.toLowerCase()} ${mktLabel} regimes frequently triggered quick reversals.`,
      },
      s
    );
  }

  const patterns: LearnedPatternRecord[] = [];
  for (const cluster of clusters.values()) {
    const sampleCount = cluster.snapshots.length;
    // Skip single noisy one-off clusters if we already have enough data across clusters
    if (sampleCount < 2 && tradeSnapshots.length >= 6) continue;

    let wins = 0;
    let totalNetPnl = 0;
    let totalDd = 0;
    let liveTradesCount = 0;
    let paperTradesCount = 0;
    for (const snap of cluster.snapshots) {
      if (snap.netPnlInr > 0) wins += 1;
      totalNetPnl += snap.netPnlInr;
      totalDd += snap.maxDrawdownPct;
      if (snap.outcomeKind === 'COMPLETED_TRADE') liveTradesCount += 1;
      if (snap.outcomeKind === 'PAPER_TRADE') paperTradesCount += 1;
    }

    const winRatePct = round2((wins / sampleCount) * 100);
    const avgNetPnlInr = round2(totalNetPnl / sampleCount);
    const totalNetPnlInr = round2(totalNetPnl);
    const avgMaxDrawdownPct = round2(totalDd / sampleCount);

    // Classify as WINNING vs LOSING_TRAP (skip ambiguous flat mid-range clusters unless promoted)
    let category: LearnedPatternCategory | null = null;
    if (winRatePct >= 56 && avgNetPnlInr > 0) {
      category = 'WINNING';
    } else if (winRatePct <= 44 || avgNetPnlInr < 0) {
      category = 'LOSING_TRAP';
    }
    if (!category) continue;

    // Backtest / Paper Verification check for safe promotion
    const matchingBacktest = rankings.some((r) => {
      const pairMatch =
        cluster.pairFilter === 'ALL' ||
        extractBaseAsset(r.pair) === cluster.pairFilter;
      if (!pairMatch) return false;
      return category === 'WINNING'
        ? r.profitFactor >= 1.05 && r.netWinRatePct >= 48
        : r.profitFactor < 1.0 || r.netWinRatePct < 48;
    });
    const backtestVerified =
      paperTradesCount >= 2 ||
      matchingBacktest ||
      (sampleCount >= MIN_PROMOTION_SAMPLES && liveTradesCount >= MIN_PROMOTION_SAMPLES);

    // STRICT ANTI-OVERFITTING MINIMUM SAMPLE GUARDRAIL:
    // Require at least 10+ similar trade outcomes AND backtest/paper verification before promoting to live weights!
    const promotedToLive = sampleCount >= MIN_PROMOTION_SAMPLES && backtestVerified;
    const status = promotedToLive ? 'LIVE_PROMOTED' : 'OBSERVING';

    let confidenceDelta = 0;
    let sizeMultiplier = 1;
    if (promotedToLive) {
      if (category === 'WINNING') {
        const strength = clamp((winRatePct - 52) / 35, 0.2, 1);
        confidenceDelta = Math.round(clamp(5 + strength * 9, 5, 14));
        sizeMultiplier = round2(clamp(1.05 + strength * 0.1, 1.05, 1.15));
      } else {
        const severity = clamp((55 - winRatePct) / 40, 0.25, 1);
        confidenceDelta = -Math.round(clamp(8 + severity * 10, 8, 18));
        sizeMultiplier = round2(clamp(0.75 - severity * 0.25, 0.5, 0.75));
      }
    }

    const prev = existingBySig.get(cluster.signatureKey);
    patterns.push({
      id: prev?.id || slugId(cluster.signatureKey),
      signatureKey: cluster.signatureKey.slice(0, 120),
      category,
      status,
      promotedToLive,
      backtestVerified,
      title: (prev?.title || cluster.defaultTitle).slice(0, 100),
      summary: (
        prev?.summary ||
        (category === 'WINNING' ? cluster.defaultSummaryWinning : cluster.defaultSummaryTrap)
      ).slice(0, 240),
      marketType: cluster.marketType,
      marketRegime: cluster.marketRegime,
      pairFilter: cluster.pairFilter.slice(0, 36),
      timeBucketIst: cluster.timeBucketIst.slice(0, 32),
      sampleCount,
      liveTradesCount,
      paperTradesCount,
      winRatePct,
      avgNetPnlInr,
      totalNetPnlInr,
      avgMaxDrawdownPct,
      confidenceDelta,
      sizeMultiplier,
      aiProviderLabel: prev?.aiProviderLabel || 'Deterministic Quant Memory',
      lastTrainedAtMs: nowMs,
    });
  }

  // Sort: Live promoted first, then highest sample count & strongest edge
  patterns.sort((a, b) => {
    if (a.promotedToLive !== b.promotedToLive) return a.promotedToLive ? -1 : 1;
    if (b.sampleCount !== a.sampleCount) return b.sampleCount - a.sampleCount;
    return Math.abs(b.totalNetPnlInr) - Math.abs(a.totalNetPnlInr);
  });

  return patterns.slice(0, 24);
}

function patternMatchesContext(
  p: LearnedPatternRecord,
  ctx: EntryMarketContext,
  pair: string
): number {
  if (p.marketType !== 'ALL' && p.marketType !== ctx.marketType) return 0;
  if (p.marketRegime !== 'ALL' && p.marketRegime !== ctx.marketRegime) return 0;
  const baseAsset = extractBaseAsset(pair);
  if (p.pairFilter !== 'ALL' && p.pairFilter !== baseAsset) return 0;
  if (p.timeBucketIst !== 'ALL' && p.timeBucketIst !== ctx.timeBucketIst) return 0;

  // Check signature-specific technical buckets
  const parts = p.signatureKey.split('|');
  if (parts[0] === 'MKT_VOL') {
    if (parts[3] && parts[3] !== getVolumeBucket(ctx.volumeRatio)) return 0;
  } else if (parts[0] === 'TECH_SIG') {
    if (parts[3] && parts[3] !== getRsiBucket(ctx.rsi14)) return 0;
    if (parts[4] && parts[4] !== ctx.emaAlignment) return 0;
  }

  // Specificity score (more specific patterns rank higher when multiple match)
  let specificity = 1;
  if (p.pairFilter !== 'ALL') specificity += 3;
  if (p.timeBucketIst !== 'ALL') specificity += 2;
  if (parts[0] === 'TECH_SIG') specificity += 2;
  if (parts[0] === 'MKT_VOL') specificity += 2;
  return specificity;
}

export function evaluateLivePatternMatch(params: {
  patterns: LearnedPatternRecord[];
  sig?: LiveQuantitativeSignal | null;
  ticker?: MarketTicker | null;
  pair: string;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  nowMs?: number;
}): LivePatternMatchEvaluation {
  const ctx = buildEntryContext({
    sig: params.sig,
    ticker: params.ticker,
    marketType: params.marketType,
    tsMs: params.nowMs,
  });

  const matched = params.patterns
    .map((pattern) => ({
      pattern,
      specificity: patternMatchesContext(pattern, ctx, params.pair),
    }))
    .filter((item) => item.specificity > 0);

  if (matched.length === 0) {
    return {
      matchType: 'NEUTRAL',
      matchedPatternId: null,
      matchedPatternTitle: null,
      confidenceDelta: 0,
      sizeMultiplier: 1,
      isLivePromoted: false,
      sampleCount: 0,
      winRatePct: 0,
      tagLabel: 'No Historical Match',
      reason: 'No historical pattern cluster matches this setup yet; relying 100% on live indicators.',
    };
  }

  // Prioritize LIVE_PROMOTED patterns (strictly >= 10 samples + backtest verified)
  const promotedMatches = matched.filter((m) => m.pattern.promotedToLive);
  if (promotedMatches.length > 0) {
    // Safety-first: if a promoted LOSING_TRAP matches, surface it decisively so AI penalizes/avoids
    const trapMatches = promotedMatches
      .filter((m) => m.pattern.category === 'LOSING_TRAP')
      .sort(
        (a, b) =>
          b.specificity - a.specificity ||
          a.pattern.confidenceDelta - b.pattern.confidenceDelta
      );
    if (trapMatches.length > 0) {
      const best = trapMatches[0].pattern;
      return {
        matchType: 'LOSING_TRAP',
        matchedPatternId: best.id,
        matchedPatternTitle: best.title,
        confidenceDelta: best.confidenceDelta,
        sizeMultiplier: best.sizeMultiplier,
        isLivePromoted: true,
        sampleCount: best.sampleCount,
        winRatePct: best.winRatePct,
        tagLabel: `Avoid Trap ${best.confidenceDelta}%`,
        reason: `Matches proven losing trap "${best.title}" (${best.sampleCount} trades, ${best.winRatePct.toFixed(0)}% win rate) — reducing confidence by ${Math.abs(best.confidenceDelta)}% & sizing to ${Math.round(best.sizeMultiplier * 100)}%.`,
      };
    }

    const winMatches = promotedMatches
      .filter((m) => m.pattern.category === 'WINNING')
      .sort(
        (a, b) =>
          b.specificity - a.specificity ||
          b.pattern.confidenceDelta - a.pattern.confidenceDelta
      );
    if (winMatches.length > 0) {
      const best = winMatches[0].pattern;
      return {
        matchType: 'WINNING_BOOST',
        matchedPatternId: best.id,
        matchedPatternTitle: best.title,
        confidenceDelta: best.confidenceDelta,
        sizeMultiplier: best.sizeMultiplier,
        isLivePromoted: true,
        sampleCount: best.sampleCount,
        winRatePct: best.winRatePct,
        tagLabel: `Pattern +${best.confidenceDelta}% Boost`,
        reason: `Matches proven winning pattern "${best.title}" (${best.sampleCount} trades, ${best.winRatePct.toFixed(0)}% win rate) — boosting confidence by +${best.confidenceDelta}%.`,
      };
    }
  }

  // Otherwise surface closest OBSERVING pattern (STRICTLY 0 confidence/sizing impact until >=10 samples)
  const bestObserving = matched.sort(
    (a, b) => b.pattern.sampleCount - a.pattern.sampleCount || b.specificity - a.specificity
  )[0].pattern;
  return {
    matchType: 'OBSERVING',
    matchedPatternId: bestObserving.id,
    matchedPatternTitle: bestObserving.title,
    confidenceDelta: 0,
    sizeMultiplier: 1,
    isLivePromoted: false,
    sampleCount: bestObserving.sampleCount,
    winRatePct: bestObserving.winRatePct,
    tagLabel: `Observing (${bestObserving.sampleCount}/${MIN_PROMOTION_SAMPLES})`,
    reason: `Tracking "${bestObserving.title}" (${bestObserving.sampleCount}/${MIN_PROMOTION_SAMPLES} samples, ${bestObserving.winRatePct.toFixed(0)}% WR). Guardrail holds live weight at 0 until 10+ verified samples.`,
  };
}

export function detectBtcMacroTrend(
  signals: LiveQuantitativeSignal[],
  tickers?: MarketTicker[]
): BtcMacroTrendState {
  const btcSig = signals.find((s) => extractBaseAsset(s.pair) === 'BTC');
  if (btcSig) {
    if (
      btcSig.ema9Inr > btcSig.ema21Inr * 1.0008 &&
      btcSig.lastCloseInr >= btcSig.vwapInr &&
      btcSig.rsi14 >= 52 &&
      btcSig.macdHist > 0
    ) {
      return 'BULLISH';
    }
    if (
      btcSig.ema9Inr < btcSig.ema21Inr * 0.9992 &&
      btcSig.lastCloseInr <= btcSig.vwapInr &&
      btcSig.rsi14 <= 48 &&
      btcSig.macdHist < 0
    ) {
      return 'BEARISH';
    }
  }
  const btcTicker = (tickers ?? []).find((t) => extractBaseAsset(t.pair) === 'BTC');
  if (btcTicker) {
    if (btcTicker.change24hPct >= 2.2) return 'BULLISH';
    if (btcTicker.change24hPct <= -2.2) return 'BEARISH';
  }
  return 'NEUTRAL';
}

function diagnoseTradeFailure(params: {
  direction: TradeDirection;
  pair: string;
  baseAsset: string;
  context: EntryMarketContext;
  btcTrendAtEntry: BtcMacroTrendState;
  stopLossPct?: number;
  takeProfitPct?: number;
  exitReason: string;
}): { mistakeCategory: TradeMistakeCategory; diagnosis: string } {
  const { direction, pair, baseAsset, context, btcTrendAtEntry } = params;
  const isAlt = baseAsset !== 'BTC';

  if (
    isAlt &&
    ((direction === 'LONG' && btcTrendAtEntry === 'BEARISH') ||
      (direction === 'SHORT' && btcTrendAtEntry === 'BULLISH'))
  ) {
    return {
      mistakeCategory: 'COUNTER_BTC_TREND',
      diagnosis: `Penalty: Traded ${direction} on ${pair} against ${btcTrendAtEntry} BTC macro trend (${params.exitReason}). Block counter-BTC ${direction} entries.`,
    };
  }

  if (
    direction === 'SHORT' &&
    (context.emaAlignment === 'BULLISH_STACK' ||
      context.rsi14 > 50 ||
      context.marketRegime === 'Sideways')
  ) {
    return {
      mistakeCategory: 'PREMATURE_SHORTING',
      diagnosis: `Penalty: Premature SHORT on ${pair} (${context.marketRegime}, RSI ${context.rsi14.toFixed(0)}, ${context.emaAlignment.replace('_', ' ')}) failed. Require confirmed bearish breakdown & VWAP rejection.`,
    };
  }

  if (context.marketRegime === 'Sideways') {
    return {
      mistakeCategory: 'SIDEWAYS_CHOP_WHIPSAW',
      diagnosis: `Penalty: ${direction} on ${pair} entered during Sideways chop (Vol ${context.volumeRatio.toFixed(2)}x, Score ${context.confluenceScore}/100) and whipsawed. Force WAIT in chop.`,
    };
  }

  if (context.volumeRatio < 1.05) {
    return {
      mistakeCategory: 'LOW_VOLUME_FALSE_BREAKOUT',
      diagnosis: `Penalty: Low-volume false move (${context.volumeRatio.toFixed(2)}x vol) on ${pair} ${direction} in ${context.marketRegime} regime. Require >= 1.15x volume expansion.`,
    };
  }

  if (
    (direction === 'LONG' && context.rsi14 >= 67) ||
    (direction === 'SHORT' && context.rsi14 <= 33)
  ) {
    return {
      mistakeCategory: 'OVEREXTENDED_CHASE',
      diagnosis: `Penalty: Chased overextended ${direction} on ${pair} at RSI ${context.rsi14.toFixed(0)}. Wait for pullback/rejection instead of chasing extremes.`,
    };
  }

  if (
    params.stopLossPct &&
    params.takeProfitPct &&
    params.stopLossPct > 0 &&
    params.takeProfitPct / params.stopLossPct < 1.25
  ) {
    return {
      mistakeCategory: 'POOR_RISK_REWARD',
      diagnosis: `Penalty: Poor risk/reward (${(params.takeProfitPct / params.stopLossPct).toFixed(2)}:1) on ${pair} ${direction}. Enforce >= 1.25:1 R:R on future setups.`,
    };
  }

  if (direction === 'LONG' && context.emaAlignment !== 'BULLISH_STACK') {
    return {
      mistakeCategory: 'RESISTANCE_REJECTION_LOSS',
      diagnosis: `Penalty: Bought ${pair} into overhead resistance without full bull EMA stack (RSI ${context.rsi14.toFixed(0)}). Wait for confirmed breakout.`,
    };
  }

  return {
    mistakeCategory: 'GENERAL_STOP_OUT',
    diagnosis: `Penalty: ${direction} ${pair} in ${context.marketRegime} stopped out (${params.exitReason}). Avoid repeating ${baseAsset} ${direction} in similar ${context.marketRegime} conditions.`,
  };
}

function diagnoseTradeReward(params: {
  direction: TradeDirection;
  pair: string;
  context: EntryMarketContext;
  exitReason: string;
  netPnlInr: number;
}): { mistakeCategory: TradeMistakeCategory; diagnosis: string } {
  const { direction, pair, context, exitReason, netPnlInr } = params;
  const pnlTag = `+₹${netPnlInr.toFixed(2)}`;
  if (/early|profit lock|trailing/i.test(exitReason)) {
    return {
      mistakeCategory: 'EARLY_PROFIT_LOCK_WIN',
      diagnosis: `Reward (${pnlTag}): ${direction} ${pair} locked gains early in ${context.marketRegime} (${context.volumeRatio.toFixed(2)}x vol, RSI ${context.rsi14.toFixed(0)}). Increase trust weight.`,
    };
  }
  if (direction === 'SHORT') {
    return {
      mistakeCategory: 'CONFIRMED_BEARISH_BREAKDOWN',
      diagnosis: `Reward (${pnlTag}): Confirmed SHORT breakdown on ${pair} (${context.marketRegime}, RSI ${context.rsi14.toFixed(0)}, ${context.volumeRatio.toFixed(2)}x vol). High-trust bearish setup.`,
    };
  }
  if (context.marketRegime === 'Breakout' || context.volumeRatio >= 1.35) {
    return {
      mistakeCategory: 'HIGH_VOLUME_BREAKOUT',
      diagnosis: `Reward (${pnlTag}): High-volume ${direction} breakout on ${pair} (${context.volumeRatio.toFixed(2)}x vol, Score ${context.confluenceScore}/100). Increase setup trust.`,
    };
  }
  if (context.emaAlignment === 'BULLISH_STACK') {
    return {
      mistakeCategory: 'PROVEN_TREND_CONTINUATION',
      diagnosis: `Reward (${pnlTag}): Trend-aligned ${direction} on ${pair} (${context.marketRegime}, RSI ${context.rsi14.toFixed(0)}, Bull EMA stack). Proven repeatable setup.`,
    };
  }
  return {
    mistakeCategory: 'VWAP_PULLBACK_WIN',
    diagnosis: `Reward (${pnlTag}): Disciplined ${direction} entry on ${pair} in ${context.marketRegime} cleared fees & target cleanly.`,
  };
}

export function buildTradeReflectionRule(params: {
  pair: string;
  direction: TradeDirection;
  strategyUsed: string;
  context: EntryMarketContext;
  btcTrendAtEntry: BtcMacroTrendState;
  netPnlInr: number;
  exitReason: string;
  stopLossPct?: number;
  takeProfitPct?: number;
  recordedAtMs?: number;
}): TradeReflectionRule {
  const nowMs = params.recordedAtMs ?? Date.now();
  const cleanPair = sanitizePairKey(params.pair);
  const baseAsset = extractBaseAsset(cleanPair).slice(0, 20);
  const isReward = params.netPnlInr > 0;
  const ruleType = isReward ? 'REWARD' : 'PENALTY';

  const diag = isReward
    ? diagnoseTradeReward({
        direction: params.direction,
        pair: cleanPair,
        context: params.context,
        exitReason: params.exitReason,
        netPnlInr: params.netPnlInr,
      })
    : diagnoseTradeFailure({
        direction: params.direction,
        pair: cleanPair,
        baseAsset,
        context: params.context,
        btcTrendAtEntry: params.btcTrendAtEntry,
        stopLossPct: params.stopLossPct,
        takeProfitPct: params.takeProfitPct,
        exitReason: params.exitReason,
      });

  const signatureKey = `${ruleType}|${diag.mistakeCategory}|${params.direction}|${baseAsset}|${params.context.marketRegime}`.slice(
    0,
    120
  );
  const id = `ref_${signatureKey
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 90)}`;

  // Penalty Rules immediately enforce a mandatory 2-hour block on repeating the exact mistake (escalates on repeat!)
  const activeBlockUntilMs = isReward ? 0 : nowMs + 2 * 60 * 60 * 1000;
  const trustWeightDelta = isReward ? 5 : -14;

  return {
    id,
    signatureKey,
    ruleType,
    mistakeCategory: diag.mistakeCategory,
    direction: params.direction,
    pair: cleanPair,
    baseAsset,
    marketType: params.context.marketType,
    marketRegime: params.context.marketRegime,
    strategyUsed: String(params.strategyUsed || 'LaxmiAI Quant').trim().slice(0, 80) || 'LaxmiAI Quant',
    btcTrendAtEntry: params.btcTrendAtEntry,
    rsiAtEntry: round2(clamp(params.context.rsi14, 0, 100)),
    volumeRatioAtEntry: round2(clamp(params.context.volumeRatio, 0, 1000)),
    trustWeightDelta,
    occurrences: 1,
    avgNetPnlInr: round2(clamp(params.netPnlInr, -1_000_000_000, 1_000_000_000)),
    lastNetPnlInr: round2(clamp(params.netPnlInr, -1_000_000_000, 1_000_000_000)),
    diagnosis: diag.diagnosis.slice(0, 240),
    exitReason: String(params.exitReason || 'Completed').trim().slice(0, 140) || 'Completed',
    activeBlockUntilMs,
    recordedAtMs: nowMs,
  };
}

export function mergeTradeReflectionRule(
  existing: TradeReflectionRule[],
  incomingRule: TradeReflectionRule
): { rules: TradeReflectionRule[]; merged: TradeReflectionRule } {
  const idx = existing.findIndex(
    (r) => r.signatureKey === incomingRule.signatureKey || r.id === incomingRule.id
  );
  if (idx === -1) {
    const next = [incomingRule, ...existing].slice(0, 80);
    return { rules: next, merged: incomingRule };
  }
  const prev = existing[idx];
  const occurrences = Math.min(100_000, prev.occurrences + 1);
  const avgNetPnlInr = round2(
    (prev.avgNetPnlInr * prev.occurrences + incomingRule.lastNetPnlInr) / occurrences
  );
  const isReward = incomingRule.ruleType === 'REWARD';
  const trustWeightDelta = isReward
    ? Math.min(10, prev.trustWeightDelta + 2)
    : Math.max(-28, prev.trustWeightDelta - 5);
  // Escalate Penalty block duration on repeated mistakes: 2h -> 6h -> 24h
  const blockHours = occurrences >= 3 ? 24 : occurrences === 2 ? 6 : 2;
  const activeBlockUntilMs = isReward
    ? 0
    : Math.max(prev.activeBlockUntilMs, incomingRule.recordedAtMs + blockHours * 60 * 60 * 1000);

  const merged: TradeReflectionRule = {
    ...incomingRule,
    id: prev.id,
    occurrences,
    avgNetPnlInr,
    trustWeightDelta,
    activeBlockUntilMs,
  };
  const copy = [...existing];
  copy.splice(idx, 1);
  return { rules: [merged, ...copy].slice(0, 80), merged };
}

/**
 * MANDATORY PRE-TRADE REWARD & PENALTY AUDIT GATE
 * Cross-checks every proposed BUY/SELL setup against past Penalty Rules & Reward Lessons BEFORE execution.
 */
export function auditProposedTradeAgainstReflections(params: {
  reflections: TradeReflectionRule[];
  learnedPatterns: LearnedPatternRecord[];
  pair: string;
  direction: TradeDirection;
  sig: LiveQuantitativeSignal;
  ticker: MarketTicker | null;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  btcMacroTrend: BtcMacroTrendState;
  stopLossPct?: number;
  takeProfitPct?: number;
  nowMs?: number;
}): PreTradeAuditResult {
  const nowMs = params.nowMs ?? Date.now();
  const ctx = buildEntryContext({
    sig: params.sig,
    ticker: params.ticker,
    marketType: params.marketType,
    tsMs: nowMs,
  });
  const baseAsset = extractBaseAsset(params.pair);
  const isAlt = baseAsset !== 'BTC';

  // Clean session / empty penalty database: approve valid setups normally instead of blocking by default
  const activePenalties = params.reflections.filter(
    (r) => r.ruleType === 'PENALTY' && r.activeBlockUntilMs > nowMs
  );

  for (const rule of activePenalties) {
    const sameDirection = rule.direction === params.direction;
    const sameAsset = rule.baseAsset === baseAsset;
    const sameRegime = rule.marketRegime === ctx.marketRegime;

    // 1. Exact asset + direction + regime mistake repeat during active cooldown -> HARD BLOCK
    if (sameAsset && sameDirection && sameRegime) {
      const minsLeft = Math.max(1, Math.round((rule.activeBlockUntilMs - nowMs) / 60_000));
      return {
        allowed: false,
        blockedByRule: rule,
        matchedRewardRule: null,
        rewardBoostDelta: 0,
        blockReason: `Blocked by Penalty Rule (${rule.mistakeCategory.replace(/_/g, ' ')}, ${rule.occurrences}x past loss, ${minsLeft}m cooldown): ${rule.diagnosis}`,
        auditSummary: `BLOCKED: Matches past ${baseAsset} ${params.direction} loss in ${ctx.marketRegime} regime.`,
      };
    }

    // 2. Global systemic mistake pattern check ONLY when a mistake has genuinely repeated (>= 2 losses) and is still within active cooldown
    if (rule.occurrences < 2) {
      continue;
    }

    if (
      rule.mistakeCategory === 'PREMATURE_SHORTING' &&
      params.direction === 'SHORT' &&
      (ctx.marketRegime === 'Sideways' || ctx.emaAlignment !== 'BEARISH_STACK' || params.sig.rsi14 > 52)
    ) {
      return {
        allowed: false,
        blockedByRule: rule,
        matchedRewardRule: null,
        rewardBoostDelta: 0,
        blockReason: `Blocked by Penalty Rule (Premature Shorting · ${rule.occurrences}x repeated on ${rule.pair}): Refusing SHORT on ${params.pair} without bearish EMA alignment.`,
        auditSummary: 'BLOCKED: Resembles repeated premature shorting mistake.',
      };
    }

    if (
      rule.mistakeCategory === 'LOW_VOLUME_FALSE_BREAKOUT' &&
      ctx.volumeRatio < 0.92
    ) {
      return {
        allowed: false,
        blockedByRule: rule,
        matchedRewardRule: null,
        rewardBoostDelta: 0,
        blockReason: `Blocked by Penalty Rule (Low-Volume False Breakout · ${rule.occurrences}x repeated on ${rule.pair}): Volume ${ctx.volumeRatio.toFixed(2)}x is below 0.92x floor.`,
        auditSummary: `BLOCKED: Low volume (${ctx.volumeRatio.toFixed(2)}x) matches repeated false-breakout penalty.`,
      };
    }

    if (
      rule.mistakeCategory === 'SIDEWAYS_CHOP_WHIPSAW' &&
      params.sig.chopDetected
    ) {
      return {
        allowed: false,
        blockedByRule: rule,
        matchedRewardRule: null,
        rewardBoostDelta: 0,
        blockReason: `Blocked by Penalty Rule (Sideways Chop Whipsaw · ${rule.occurrences}x repeated on ${rule.pair}): Market is choppy — strictly WAIT.`,
        auditSummary: 'BLOCKED: Sideways chop matches repeated whipsaw penalty.',
      };
    }

    if (
      rule.mistakeCategory === 'COUNTER_BTC_TREND' &&
      isAlt &&
      ((params.direction === 'LONG' && params.btcMacroTrend === 'BEARISH') ||
        (params.direction === 'SHORT' && params.btcMacroTrend === 'BULLISH'))
    ) {
      return {
        allowed: false,
        blockedByRule: rule,
        matchedRewardRule: null,
        rewardBoostDelta: 0,
        blockReason: `Blocked by Penalty Rule (Counter-BTC Trend · ${rule.occurrences}x repeated on ${rule.pair}): Refusing ${params.direction} on ${params.pair} against ${params.btcMacroTrend} BTC trend.`,
        auditSummary: `BLOCKED: Counter-BTC ${params.direction} matches repeated penalty.`,
      };
    }

    if (
      rule.mistakeCategory === 'OVEREXTENDED_CHASE' &&
      ((params.direction === 'LONG' && params.sig.rsi14 >= 72) ||
        (params.direction === 'SHORT' && params.sig.rsi14 <= 28))
    ) {
      return {
        allowed: false,
        blockedByRule: rule,
        matchedRewardRule: null,
        rewardBoostDelta: 0,
        blockReason: `Blocked by Penalty Rule (Overextended Chase · ${rule.occurrences}x repeated on ${rule.pair}): RSI ${params.sig.rsi14.toFixed(1)} is overextended for ${params.direction}.`,
        auditSummary: 'BLOCKED: Overextended RSI matches repeated chase loss.',
      };
    }
  }

  // 3. Also block if a LIVE_PROMOTED Losing Trap severely penalizes this exact setup
  const patternMatch = evaluateLivePatternMatch({
    patterns: params.learnedPatterns,
    sig: params.sig,
    ticker: params.ticker,
    pair: params.pair,
    marketType: params.marketType,
    nowMs,
  });
  if (
    patternMatch.isLivePromoted &&
    patternMatch.matchType === 'LOSING_TRAP' &&
    patternMatch.winRatePct <= 35
  ) {
    return {
      allowed: false,
      blockedByRule: null,
      matchedRewardRule: null,
      rewardBoostDelta: 0,
      blockReason: `Blocked by Promoted Losing Trap "${patternMatch.matchedPatternTitle}" (${patternMatch.sampleCount} trades, ${patternMatch.winRatePct.toFixed(0)}% WR).`,
      auditSummary: `BLOCKED: Proven losing trap (${patternMatch.winRatePct.toFixed(0)}% WR).`,
    };
  }

  // 4. Match proven Reward Lesson for additive trust weight boost (only after passing all penalty checks!)
  const matchedReward =
    params.reflections
      .filter(
        (r) =>
          r.ruleType === 'REWARD' &&
          r.direction === params.direction &&
          (r.baseAsset === baseAsset || r.marketRegime === ctx.marketRegime)
      )
      .sort(
        (a, b) =>
          Number(b.baseAsset === baseAsset) - Number(a.baseAsset === baseAsset) ||
          b.occurrences - a.occurrences ||
          b.avgNetPnlInr - a.avgNetPnlInr
      )[0] ?? null;

  const rewardBoostDelta = matchedReward
    ? Math.min(8, Math.max(2, Math.round(matchedReward.trustWeightDelta)))
    : 0;

  return {
    allowed: true,
    blockedByRule: null,
    matchedRewardRule: matchedReward,
    rewardBoostDelta,
    blockReason: null,
    auditSummary: matchedReward
      ? `Audit Passed · Reward Trust +${rewardBoostDelta}% (${matchedReward.occurrences}x proven ${matchedReward.direction} win in ${matchedReward.marketRegime})`
      : 'Audit Passed · Zero matching Penalty Rules',
  };
}

export function buildPatternMemorySummary(params: {
  snapshots: LearningSnapshotRecord[];
  patterns: LearnedPatternRecord[];
  reflections?: TradeReflectionRule[];
  blockedByPenaltyCount?: number;
  lastTrainedAtMs: number | null;
  lastTrainedProvider: string;
  lastTrainingNote: string;
  liveSignals?: LiveQuantitativeSignal[];
  tickers?: MarketTicker[];
  broker: BrokerProvider;
}): PatternMemorySummary {
  const { snapshots, patterns } = params;
  let completedLiveTradesCount = 0;
  let paperTradesCount = 0;
  let rejectedSetupsCount = 0;
  for (const s of snapshots) {
    if (s.outcomeKind === 'COMPLETED_TRADE') completedLiveTradesCount += 1;
    else if (s.outcomeKind === 'PAPER_TRADE') paperTradesCount += 1;
    else rejectedSetupsCount += 1;
  }

  const topWinningPatterns = patterns
    .filter((p) => p.category === 'WINNING' && p.promotedToLive)
    .slice(0, 8);
  const avoidedLosingTraps = patterns
    .filter((p) => p.category === 'LOSING_TRAP' && p.promotedToLive)
    .slice(0, 8);
  const observingPatterns = patterns.filter((p) => !p.promotedToLive).slice(0, 10);

  const reflections = params.reflections ?? [];
  const activePenaltyRules = reflections
    .filter((r) => r.ruleType === 'PENALTY')
    .sort((a, b) => b.recordedAtMs - a.recordedAtMs)
    .slice(0, 15);
  const activeRewardLessons = reflections
    .filter((r) => r.ruleType === 'REWARD')
    .sort((a, b) => b.occurrences - a.occurrences || b.recordedAtMs - a.recordedAtMs)
    .slice(0, 15);

  const byPair = new Map((params.tickers ?? []).map((t) => [t.pair, t]));
  const liveSignalMatches = (params.liveSignals ?? []).slice(0, 12).map((sig) => {
    const ticker = byPair.get(sig.pair) ?? null;
    const marketType: 'SPOT' | 'FUTURES' | 'OPTIONS' =
      params.broker === 'coindcx'
        ? 'SPOT'
        : /^(C|P)-/i.test(sig.pair)
          ? 'OPTIONS'
          : 'FUTURES';
    const marketRegime = classifyMarketRegime(sig, ticker);
    const match = evaluateLivePatternMatch({
      patterns,
      sig,
      ticker,
      pair: sig.pair,
      marketType,
    });
    return {
      pair: sig.pair,
      marketType,
      marketRegime,
      match,
    };
  });

  return {
    minPromotionSamples: MIN_PROMOTION_SAMPLES,
    totalSnapshotsLearned: snapshots.length,
    completedLiveTradesCount,
    paperTradesCount,
    rejectedSetupsCount,
    promotedWinningCount: topWinningPatterns.length,
    promotedTrapCount: avoidedLosingTraps.length,
    observingPatternsCount: observingPatterns.length,
    lastTrainedAtMs: params.lastTrainedAtMs,
    lastTrainedProvider: params.lastTrainedProvider,
    lastTrainingNote: params.lastTrainingNote,
    topWinningPatterns,
    avoidedLosingTraps,
    observingPatterns,
    recentSnapshots: [...snapshots]
      .sort((a, b) => b.recordedAtMs - a.recordedAtMs)
      .slice(0, 25),
    liveSignalMatches,
    activePenaltyRules,
    activeRewardLessons,
    blockedByPenaltyCount: params.blockedByPenaltyCount ?? 0,
  };
}
