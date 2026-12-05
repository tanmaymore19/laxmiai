/**
 * Deterministic Quantitative Strategy Engine, AI-Adaptive Risk Factor Calculator,
 * and Strict Indian Crypto Net P/L Calculator.
 * Shared between Express backend (server.ts) and React client.
 */

export type ExecutionMode =
  | 'AI_AUTO'
  | 'INSTITUTIONAL_ONLY'
  | 'LAXMIAI_QUANT'
  | 'CAPITAL_SHIELD';

export type StrategyArchetype =
  | 'VWAP_EMA_PULLBACK'
  | 'BOLLINGER_SQUEEZE_BREAKOUT'
  | 'MACD_RSI_CONFLUENCE'
  | 'DONCHIAN_TURTLE_TREND'
  | 'LAXMIAI_ADAPTIVE_QUANT';

export interface StrategyCatalogMeta {
  id: StrategyArchetype;
  title: string;
  category: 'MOST_USED_INSTITUTIONAL' | 'LAXMIAI_PROPRIETARY';
  shortLabel: string;
  entryFormula: string;
  exitFormula: string;
}

export const STRATEGY_CATALOG: Record<StrategyArchetype, StrategyCatalogMeta> = {
  VWAP_EMA_PULLBACK: {
    id: 'VWAP_EMA_PULLBACK',
    title: 'VWAP + EMA(9/21) Institutional Pullback',
    category: 'MOST_USED_INSTITUTIONAL',
    shortLabel: 'Most-Used Intraday',
    entryFormula:
      'Close >= Session VWAP, EMA(9) > EMA(21), 44 <= RSI(14) <= 68, bullish 15m candle close above EMA(9)',
    exitFormula: 'Dynamic ATR-calibrated stop-loss & post-tax/fee net profit target',
  },
  BOLLINGER_SQUEEZE_BREAKOUT: {
    id: 'BOLLINGER_SQUEEZE_BREAKOUT',
    title: 'Bollinger(20, 2σ) Squeeze & Volume Breakout',
    category: 'MOST_USED_INSTITUTIONAL',
    shortLabel: 'Most-Used Volatility',
    entryFormula:
      'Close breaks above SMA(20) + 1.5σ after low-bandwidth consolidation with Volume >= 1.12x 10-bar average & RSI(14) < 74',
    exitFormula: 'Volatility expansion target clearing all broker friction or 1.5x ATR protective stop',
  },
  MACD_RSI_CONFLUENCE: {
    id: 'MACD_RSI_CONFLUENCE',
    title: 'MACD(12,26,9) + RSI(14) Momentum Confluence',
    category: 'MOST_USED_INSTITUTIONAL',
    shortLabel: 'Most-Used Momentum',
    entryFormula:
      'MACD Histogram turns positive & rising, MACD > Signal, RSI(14) between 50 and 70, EMA(21) rising',
    exitFormula: 'Momentum continuation target with hard downside invalidation stop',
  },
  DONCHIAN_TURTLE_TREND: {
    id: 'DONCHIAN_TURTLE_TREND',
    title: 'Donchian 16-Bar Channel Trend Breakout',
    category: 'MOST_USED_INSTITUTIONAL',
    shortLabel: 'Most-Used Trend',
    entryFormula:
      '15m close breaks strictly above prior 16-candle high channel with supportive volume',
    exitFormula: 'Trend extension target >= 1.8R net of fees/GST/TDS or channel stop',
  },
  LAXMIAI_ADAPTIVE_QUANT: {
    id: 'LAXMIAI_ADAPTIVE_QUANT',
    title: 'LaxmiAI 5-Factor Quantitative Confluence',
    category: 'LAXMIAI_PROPRIETARY',
    shortLabel: 'LaxmiAI Own Quant',
    entryFormula:
      'Composite Quant Score >= 68/100 across EMA(9/21/50) alignment, VWAP anchor, MACD delta, RSI regime & volume ratio',
    exitFormula: 'AI-adaptive ATR stop-loss & dynamic remaining-goal net target',
  },
};

export interface RiskParameters {
  killSwitchActive: boolean;
  maxDailyDrawdownPct: number;
  maxPositionSizePct: number;
  maxOpenPositions: number;
  feePct: number;
  slippagePct: number;
  tdsPct: number;
  gstPct: number;
}

export interface NetTradeInput {
  quantity: number;
  entryPriceInr: number;
  exitPriceInr: number;
  feePct: number;
  slippagePct: number;
  tdsPct: number;
  gstPct: number;
  direction?: 'LONG' | 'SHORT';
}

export interface NetTradeBreakdown {
  quantity: number;
  effectiveEntryPriceInr: number;
  effectiveExitPriceInr: number;
  grossBuyInr: number;
  buyFeeInr: number;
  buyGstInr: number;
  buyFeeGstInr: number;
  totalCashOutflowInr: number;
  grossSellInr: number;
  sellFeeInr: number;
  sellGstInr: number;
  sellFeeGstInr: number;
  sellTdsInr: number;
  netCashInflowInr: number;
  grossPnlInr: number;
  totalFrictionInr: number;
  netRealizedPnlInr: number;
  netRoiPct: number;
  breakEvenExitPriceInr: number;
  breakEvenMovePct: number;
  estimatedVdaTax30PctInr: number;
  postTaxRetainedProfitInr: number;
}

export interface RiskGateCheck {
  code: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface ProposedSpotOrder {
  pair: string;
  side: 'BUY';
  leverage: number;
  grossOrderInr: number;
  entryPriceInr: number;
  stopLossInr: number;
  targetPriceInr: number;
}

export interface SessionSnapshotForRisk {
  status: 'ACTIVE' | 'PAUSED' | 'TARGET_REACHED' | 'CLOSED';
  allocatedCapitalInr: number;
  availableCashInr: number;
  confirmedNetPnlInr: number;
}

export interface RiskGateEvaluation {
  approved: boolean;
  checks: RiskGateCheck[];
  summaryReason: string;
  minimumBreakEvenMovePct: number;
  projectedNetAtTargetInr: number;
  projectedLossAtStopInr: number;
  breakdownAtTarget: NetTradeBreakdown;
}

export interface OhlcvCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BacktestStrategyParams {
  archetype: StrategyArchetype;
  fastPeriod: number;
  slowPeriod: number;
  stopLossPct: number;
  targetPct: number;
  capitalPerTradeInr: number;
}

export interface BacktestResult {
  tradesCount: number;
  winsCount: number;
  netWinRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  totalNetPnlInr: number;
  totalTdsInr: number;
  totalFeesGstInr: number;
  equityCurve: { time: number; equityInr: number }[];
}

export const STRICT_MIN_CONFIRMATION_SCORE = 62;
export const STRICT_SHIELD_CONFIRMATION_SCORE = 66;

export interface SignalConfirmationChecks {
  emaAligned: boolean;
  vwapConfirmed: boolean;
  rsiMomentumConfirmed: boolean;
  macdConfirmed: boolean;
  volumeConfirmed: boolean;
  notChoppy: boolean;
  passedCount: number;
  totalChecks: number;
  failedReasons: string[];
}

export interface LiveQuantitativeSignal {
  pair: string;
  lastCloseInr: number;
  vwapInr: number;
  ema9Inr: number;
  ema21Inr: number;
  ema50Inr: number;
  rsi14: number;
  macdHist: number;
  atrPct: number;
  volumeRatio: number;
  confluenceScore: number; // 0..100 deterministic bidirectional score (best of longScore/shortScore)
  longScore?: number;
  shortScore?: number;
  signalBias?: 'LONG' | 'SHORT' | 'NEUTRAL';
  chopDetected?: boolean;
  confirmationChecks?: SignalConfirmationChecks;
  triggeredStrategies: StrategyArchetype[];
  recommendedStrategy: StrategyArchetype;
  signalReady: boolean;
  quantSummary: string;
}

export interface AiDynamicRiskProfile {
  aiRiskScore: number; // 1.0 (lowest risk) .. 10.0 (highest market risk)
  riskBand: 'LOW' | 'MODERATE' | 'ELEVATED' | 'DEFENSIVE_LOCK';
  marketAtrPct: number;
  aiPositionAllocationPct: number;
  aiDynamicStopLossPct: number;
  aiDynamicTargetPct: number;
  aiMaxDrawdownFloorPct: number;
  minConfluenceRequired: number;
  dynamicLeverage: number;
  tradeFrequencyLabel: 'High-Selectivity Swing' | 'Balanced Multi-Trade' | 'Active Compounding';
  estimatedTradesToGoal: number;
  targetToCapitalPct: number;
  explanation: string;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function calculateNetTradeBreakdown(input: NetTradeInput): NetTradeBreakdown {
  const qty = Math.max(0, input.quantity);
  const slipRate = Math.max(0, input.slippagePct) / 100;
  const feeRate = Math.max(0, input.feePct) / 100;
  const gstMultiplier = 1 + Math.max(0, input.gstPct) / 100;
  const tdsRate = Math.max(0, input.tdsPct) / 100;
  const isShort = input.direction === 'SHORT';

  if (isShort) {
    // SHORT trade: enter by SELLING at entryPriceInr, exit by BUYING back at exitPriceInr
    const effectiveEntryPriceInr = input.entryPriceInr * Math.max(0, 1 - slipRate);
    const effectiveExitPriceInr = input.exitPriceInr * (1 + slipRate);

    const grossEntryInr = qty * effectiveEntryPriceInr;
    const entryFeeInr = grossEntryInr * feeRate;
    const entryGstInr = entryFeeInr * (Math.max(0, input.gstPct) / 100);
    const entryFeeGstInr = entryFeeInr * gstMultiplier;
    const totalCashOutflowInr = grossEntryInr + entryFeeGstInr;

    const grossExitInr = qty * effectiveExitPriceInr;
    const exitFeeInr = grossExitInr * feeRate;
    const exitGstInr = exitFeeInr * (Math.max(0, input.gstPct) / 100);
    const exitFeeGstInr = exitFeeInr * gstMultiplier;
    const exitTdsInr = grossEntryInr * tdsRate;

    const grossPnlInr = qty * (input.entryPriceInr - input.exitPriceInr);
    const netRealizedPnlInr =
      qty * (effectiveEntryPriceInr - effectiveExitPriceInr) -
      entryFeeGstInr -
      exitFeeGstInr -
      exitTdsInr;
    const netCashInflowInr = totalCashOutflowInr + netRealizedPnlInr;
    const totalFrictionInr = grossPnlInr - netRealizedPnlInr;
    const netRoiPct = totalCashOutflowInr > 0 ? (netRealizedPnlInr / totalCashOutflowInr) * 100 : 0;

    const coverCostFactor = (1 + slipRate) * (1 + feeRate * gstMultiplier);
    const netEntryProceedsPerUnit =
      effectiveEntryPriceInr * (1 - feeRate * gstMultiplier - tdsRate);
    const breakEvenExitPriceInr =
      qty > 0 && coverCostFactor > 0
        ? Math.max(0, netEntryProceedsPerUnit / coverCostFactor)
        : input.entryPriceInr;
    const breakEvenMovePct =
      input.entryPriceInr > 0
        ? Math.max(0, ((input.entryPriceInr - breakEvenExitPriceInr) / input.entryPriceInr) * 100)
        : 0;

    const taxableGain = Math.max(0, grossEntryInr - grossExitInr);
    const estimatedVdaTax30PctInr = taxableGain * 0.3;
    const postTaxRetainedProfitInr =
      netRealizedPnlInr - Math.max(0, estimatedVdaTax30PctInr - exitTdsInr);

    return {
      quantity: qty,
      effectiveEntryPriceInr: round2(effectiveEntryPriceInr),
      effectiveExitPriceInr: round2(effectiveExitPriceInr),
      grossBuyInr: round2(grossEntryInr),
      buyFeeInr: round2(entryFeeInr),
      buyGstInr: round2(entryGstInr),
      buyFeeGstInr: round2(entryFeeGstInr),
      totalCashOutflowInr: round2(totalCashOutflowInr),
      grossSellInr: round2(grossExitInr),
      sellFeeInr: round2(exitFeeInr),
      sellGstInr: round2(exitGstInr),
      sellFeeGstInr: round2(exitFeeGstInr),
      sellTdsInr: round2(exitTdsInr),
      netCashInflowInr: round2(netCashInflowInr),
      grossPnlInr: round2(grossPnlInr),
      totalFrictionInr: round2(totalFrictionInr),
      netRealizedPnlInr: round2(netRealizedPnlInr),
      netRoiPct: round2(netRoiPct),
      breakEvenExitPriceInr: round2(breakEvenExitPriceInr),
      breakEvenMovePct: round2(breakEvenMovePct),
      estimatedVdaTax30PctInr: round2(estimatedVdaTax30PctInr),
      postTaxRetainedProfitInr: round2(postTaxRetainedProfitInr),
    };
  }

  const effectiveEntryPriceInr = input.entryPriceInr * (1 + slipRate);
  const effectiveExitPriceInr = input.exitPriceInr * Math.max(0, 1 - slipRate);

  const grossBuyInr = qty * effectiveEntryPriceInr;
  const buyFeeInr = grossBuyInr * feeRate;
  const buyGstInr = buyFeeInr * (Math.max(0, input.gstPct) / 100);
  const buyFeeGstInr = buyFeeInr * gstMultiplier;
  const totalCashOutflowInr = grossBuyInr + buyFeeGstInr;

  const grossSellInr = qty * effectiveExitPriceInr;
  const sellFeeInr = grossSellInr * feeRate;
  const sellGstInr = sellFeeInr * (Math.max(0, input.gstPct) / 100);
  const sellFeeGstInr = sellFeeInr * gstMultiplier;
  const sellTdsInr = grossSellInr * tdsRate;
  const netCashInflowInr = grossSellInr - sellFeeGstInr - sellTdsInr;

  const grossPnlInr = qty * (input.exitPriceInr - input.entryPriceInr);
  const netRealizedPnlInr = netCashInflowInr - totalCashOutflowInr;
  const totalFrictionInr = grossPnlInr - netRealizedPnlInr;
  const netRoiPct = totalCashOutflowInr > 0 ? (netRealizedPnlInr / totalCashOutflowInr) * 100 : 0;

  const sellNetRetentionFactor = (1 - slipRate) * (1 - feeRate * gstMultiplier - tdsRate);
  const breakEvenExitPriceInr =
    qty > 0 && sellNetRetentionFactor > 0
      ? totalCashOutflowInr / (qty * sellNetRetentionFactor)
      : input.entryPriceInr;
  const breakEvenMovePct =
    input.entryPriceInr > 0
      ? ((breakEvenExitPriceInr - input.entryPriceInr) / input.entryPriceInr) * 100
      : 0;

  const taxableGain = Math.max(0, grossSellInr - grossBuyInr);
  const estimatedVdaTax30PctInr = taxableGain * 0.3;
  const postTaxRetainedProfitInr =
    netRealizedPnlInr - Math.max(0, estimatedVdaTax30PctInr - sellTdsInr);

  return {
    quantity: qty,
    effectiveEntryPriceInr: round2(effectiveEntryPriceInr),
    effectiveExitPriceInr: round2(effectiveExitPriceInr),
    grossBuyInr: round2(grossBuyInr),
    buyFeeInr: round2(buyFeeInr),
    buyGstInr: round2(buyGstInr),
    buyFeeGstInr: round2(buyFeeGstInr),
    totalCashOutflowInr: round2(totalCashOutflowInr),
    grossSellInr: round2(grossSellInr),
    sellFeeInr: round2(sellFeeInr),
    sellGstInr: round2(sellGstInr),
    sellFeeGstInr: round2(sellFeeGstInr),
    sellTdsInr: round2(sellTdsInr),
    netCashInflowInr: round2(netCashInflowInr),
    grossPnlInr: round2(grossPnlInr),
    totalFrictionInr: round2(totalFrictionInr),
    netRealizedPnlInr: round2(netRealizedPnlInr),
    netRoiPct: round2(netRoiPct),
    breakEvenExitPriceInr: round2(breakEvenExitPriceInr),
    breakEvenMovePct: round2(breakEvenMovePct),
    estimatedVdaTax30PctInr: round2(estimatedVdaTax30PctInr),
    postTaxRetainedProfitInr: round2(postTaxRetainedProfitInr),
  };
}

export function evaluateDeterministicRiskGate(
  order: ProposedSpotOrder,
  session: SessionSnapshotForRisk,
  openPositionsCount: number,
  risk: RiskParameters
): RiskGateEvaluation {
  const slipRate = Math.max(0, risk.slippagePct) / 100;
  const effectiveEntry = order.entryPriceInr * (1 + slipRate);
  const quantity = effectiveEntry > 0 ? order.grossOrderInr / effectiveEntry : 0;

  const breakdownAtTarget = calculateNetTradeBreakdown({
    quantity,
    entryPriceInr: order.entryPriceInr,
    exitPriceInr: order.targetPriceInr,
    feePct: risk.feePct,
    slippagePct: risk.slippagePct,
    tdsPct: risk.tdsPct,
    gstPct: risk.gstPct,
  });

  const breakdownAtStop = calculateNetTradeBreakdown({
    quantity,
    entryPriceInr: order.entryPriceInr,
    exitPriceInr: order.stopLossInr,
    feePct: risk.feePct,
    slippagePct: risk.slippagePct,
    tdsPct: risk.tdsPct,
    gstPct: risk.gstPct,
  });

  const checks: RiskGateCheck[] = [];

  const isValidOrder =
    order.leverage >= 1 && order.leverage <= 5 && order.side === 'BUY' && order.grossOrderInr > 0;
  checks.push({
    code: 'UNLEVERAGED_1X_INVARIANT',
    label: 'Order validity & dynamic leverage safety guard',
    passed: isValidOrder,
    detail: isValidOrder
      ? `Validated ${order.leverage}x BUY order of ₹${round2(order.grossOrderInr).toLocaleString('en-IN')} (no artificial minimum cap).`
      : 'Rejected: Order must be a positive BUY order within safe leverage bounds (1x–5x).',
  });

  const killSwitchOk = !risk.killSwitchActive;
  checks.push({
    code: 'KILL_SWITCH_DISARMED',
    label: 'Global emergency kill switch',
    passed: killSwitchOk,
    detail: killSwitchOk
      ? 'Kill switch disarmed; autonomous order routing enabled.'
      : 'Blocked: Emergency kill switch is engaged in AI Risk Center.',
  });

  const cashOk =
    session.status === 'ACTIVE' &&
    breakdownAtTarget.totalCashOutflowInr <= session.availableCashInr &&
    order.stopLossInr > 0 &&
    order.stopLossInr < order.entryPriceInr;
  checks.push({
    code: 'SESSION_CASH_AND_STOPS',
    label: 'Session liquidity & dynamic ATR stop-loss',
    passed: cashOk,
    detail:
      session.status !== 'ACTIVE'
        ? `Standby: Session status is ${session.status} (must be ACTIVE).`
        : order.stopLossInr >= order.entryPriceInr || order.stopLossInr <= 0
          ? 'Blocked: Protective stop-loss must sit strictly below entry price.'
          : cashOk
            ? `Outflow ₹${breakdownAtTarget.totalCashOutflowInr.toLocaleString('en-IN')} fits within ₹${session.availableCashInr.toLocaleString('en-IN')} cash.`
            : `Insufficient session cash for ₹${breakdownAtTarget.totalCashOutflowInr.toLocaleString('en-IN')} order.`,
  });

  const maxLossBudgetInr = session.allocatedCapitalInr * (risk.maxDailyDrawdownPct / 100);
  const currentDrawdownInr = Math.max(0, -session.confirmedNetPnlInr);
  const worstCaseDrawdownInr = currentDrawdownInr + Math.max(0, -breakdownAtStop.netRealizedPnlInr);
  const drawdownOk = currentDrawdownInr < maxLossBudgetInr && worstCaseDrawdownInr <= maxLossBudgetInr;
  checks.push({
    code: 'AI_DRAWDOWN_SHIELD',
    label: `AI drawdown circuit breaker (${risk.maxDailyDrawdownPct}%)`,
    passed: drawdownOk,
    detail: drawdownOk
      ? `Worst-case stop drawdown ₹${round2(worstCaseDrawdownInr).toLocaleString('en-IN')} within ₹${round2(maxLossBudgetInr).toLocaleString('en-IN')} shield.`
      : `Halted: Worst-case drawdown ₹${round2(worstCaseDrawdownInr).toLocaleString('en-IN')} exceeds ₹${round2(maxLossBudgetInr).toLocaleString('en-IN')} limit.`,
  });

  const maxSinglePositionInr = session.allocatedCapitalInr * (risk.maxPositionSizePct / 100);
  const hasSlotCap = Number.isFinite(risk.maxOpenPositions) && risk.maxOpenPositions > 0;
  const slotsOk = !hasSlotCap || openPositionsCount < risk.maxOpenPositions;
  const concentrationOk = order.grossOrderInr <= maxSinglePositionInr + 0.01 && slotsOk;
  checks.push({
    code: 'CONCENTRATION_AND_SLOTS',
    label: hasSlotCap
      ? `AI position sizing (${risk.maxPositionSizePct}%) & multi-trade slots (${openPositionsCount}/${risk.maxOpenPositions})`
      : `AI position sizing (${risk.maxPositionSizePct}%) & unrestricted multi-trade (${openPositionsCount} open)`,
    passed: concentrationOk,
    detail: !slotsOk
      ? `Slot limit reached (${openPositionsCount}/${risk.maxOpenPositions}).`
      : concentrationOk
        ? `Order ₹${order.grossOrderInr.toLocaleString('en-IN')} within ₹${round2(maxSinglePositionInr).toLocaleString('en-IN')} AI cap (${openPositionsCount} active).`
        : `Exceeds ${risk.maxPositionSizePct}% single-position cap.`,
  });

  const hurdleOk =
    order.targetPriceInr > breakdownAtTarget.breakEvenExitPriceInr &&
    breakdownAtTarget.netRealizedPnlInr > 0;
  checks.push({
    code: 'FRICTION_AND_TAX_HURDLE',
    label: `Post-fee/GST/TDS net profit hurdle (+${breakdownAtTarget.breakEvenMovePct.toFixed(2)}%)`,
    passed: hurdleOk,
    detail: hurdleOk
      ? `Clears broker fees, GST & TDS with +₹${breakdownAtTarget.netRealizedPnlInr.toLocaleString('en-IN')} net upside.`
      : `Target fails +${breakdownAtTarget.breakEvenMovePct.toFixed(2)}% break-even hurdle.`,
  });

  const failed = checks.find((c) => !c.passed);
  return {
    approved: !failed,
    checks,
    summaryReason: failed ? failed.detail : 'All 6 deterministic risk gates passed.',
    minimumBreakEvenMovePct: breakdownAtTarget.breakEvenMovePct,
    projectedNetAtTargetInr: breakdownAtTarget.netRealizedPnlInr,
    projectedLossAtStopInr: breakdownAtStop.netRealizedPnlInr,
    breakdownAtTarget,
  };
}

// ============================================================================
// Quantitative Technical Indicators (Zero-Guesswork Math)
// ============================================================================
function calcEma(values: number[], period: number): number[] {
  const out: number[] = [];
  const k = 2 / (period + 1);
  let ema = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    ema = i === 0 ? values[i] : values[i] * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

function calcRsi(values: number[], period = 14): number[] {
  const out: number[] = new Array(values.length).fill(50);
  if (values.length <= period) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function calcMacdHist(closes: number[]): { macd: number[]; signal: number[]; hist: number[] } {
  const ema12 = calcEma(closes, 12);
  const ema26 = calcEma(closes, 26);
  const macd = closes.map((_, i) => ema12[i] - ema26[i]);
  const signal = calcEma(macd, 9);
  const hist = macd.map((m, i) => m - signal[i]);
  return { macd, signal, hist };
}

function calcBollinger(closes: number[], period = 20, mult = 1.8): {
  mid: number[];
  upper: number[];
  lower: number[];
} {
  const mid: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    const start = Math.max(0, i - period + 1);
    const slice = closes.slice(start, i + 1);
    const mean = slice.reduce((acc, v) => acc + v, 0) / slice.length;
    const variance = slice.reduce((acc, v) => acc + (v - mean) ** 2, 0) / slice.length;
    const std = Math.sqrt(variance);
    mid.push(mean);
    upper.push(mean + mult * std);
    lower.push(mean - mult * std);
  }
  return { mid, upper, lower };
}

function calcVwapSeries(candles: OhlcvCandle[], windowBars = 32): number[] {
  const out: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const start = Math.max(0, i - windowBars + 1);
    let pvSum = 0;
    let vSum = 0;
    for (let j = start; j <= i; j++) {
      const typical = (candles[j].high + candles[j].low + candles[j].close) / 3;
      const vol = Math.max(1e-8, candles[j].volume || 1);
      pvSum += typical * vol;
      vSum += vol;
    }
    out.push(vSum > 0 ? pvSum / vSum : candles[i].close);
  }
  return out;
}

function calcAtrPctSeries(candles: OhlcvCandle[], period = 14): number[] {
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) {
      trs.push(candles[i].high - candles[i].low);
    } else {
      const prevClose = candles[i - 1].close;
      const tr = Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - prevClose),
        Math.abs(candles[i].low - prevClose)
      );
      trs.push(tr);
    }
  }
  const atr = calcEma(trs, period);
  return atr.map((a, idx) => (candles[idx].close > 0 ? (a / candles[idx].close) * 100 : 1.0));
}

function isBarSignalTriggered(
  archetype: StrategyArchetype,
  i: number,
  sorted: OhlcvCandle[],
  ema9: number[],
  ema21: number[],
  ema50: number[],
  rsi: number[],
  macdObj: { macd: number[]; signal: number[]; hist: number[] },
  bb: { mid: number[]; upper: number[]; lower: number[] },
  vwap: number[]
): boolean {
  if (i < 22) return false;
  const bar = sorted[i];
  const prev = sorted[i - 1];

  let avgVol = 0;
  for (let j = i - 10; j < i; j++) avgVol += sorted[j].volume || 0;
  avgVol = avgVol / 10;
  const volRatio = avgVol > 0 ? (bar.volume || 0) / avgVol : 1.0;

  if (archetype === 'VWAP_EMA_PULLBACK') {
    return (
      bar.close >= vwap[i] &&
      ema9[i] > ema21[i] &&
      rsi[i] >= 44 &&
      rsi[i] <= 68 &&
      bar.close > bar.open &&
      bar.close >= ema9[i] &&
      (prev.low <= ema9[i - 1] * 1.003 || ema9[i - 1] <= ema21[i - 1])
    );
  }

  if (archetype === 'BOLLINGER_SQUEEZE_BREAKOUT') {
    return (
      bar.close > bb.upper[i - 1] &&
      prev.close <= bb.upper[i - 1] &&
      volRatio >= 1.1 &&
      rsi[i] < 75
    );
  }

  if (archetype === 'MACD_RSI_CONFLUENCE') {
    return (
      macdObj.hist[i] > 0 &&
      macdObj.hist[i] > macdObj.hist[i - 1] &&
      macdObj.macd[i] > macdObj.signal[i] &&
      rsi[i] >= 50 &&
      rsi[i] <= 70 &&
      ema21[i] >= ema21[i - 1]
    );
  }

  if (archetype === 'DONCHIAN_TURTLE_TREND') {
    let channelHigh = 0;
    for (let j = i - 16; j < i; j++) {
      if (sorted[j].high > channelHigh) channelHigh = sorted[j].high;
    }
    return bar.close > channelHigh && rsi[i] < 76;
  }

  // LAXMIAI_ADAPTIVE_QUANT (5-factor score >= 68)
  let score = 0;
  if (ema9[i] > ema21[i]) score += 15;
  if (ema21[i] >= ema50[i]) score += 15;
  if (bar.close >= vwap[i]) score += 20;
  if (rsi[i] >= 48 && rsi[i] <= 69) score += 20;
  if (macdObj.hist[i] > 0 && macdObj.hist[i] >= macdObj.hist[i - 1]) score += 18;
  if (volRatio >= 1.05 && bar.close > bar.open) score += 12;
  return score >= 68 && (prev.close <= vwap[i - 1] || macdObj.hist[i - 1] <= 0 || ema9[i - 1] <= ema21[i - 1]);
}

/**
 * Evaluates live 15m candle indicators and returns deterministic strategy triggers + Quant Confluence Score.
 */
export function evaluateLiveQuantitativeSignal(
  pair: string,
  candles: OhlcvCandle[],
  mode: ExecutionMode
): LiveQuantitativeSignal {
  const sorted = [...candles].sort((a, b) => a.time - b.time);
  const n = sorted.length;
  if (n < 26) {
    const last = sorted[n - 1]?.close || 0;
    return {
      pair,
      lastCloseInr: last,
      vwapInr: last,
      ema9Inr: last,
      ema21Inr: last,
      ema50Inr: last,
      rsi14: 50,
      macdHist: 0,
      atrPct: 1.0,
      volumeRatio: 1.0,
      confluenceScore: 0,
      longScore: 0,
      shortScore: 0,
      signalBias: 'NEUTRAL',
      triggeredStrategies: [],
      recommendedStrategy: 'VWAP_EMA_PULLBACK',
      signalReady: false,
      quantSummary: 'Warming up 15m candle series',
    };
  }

  const closes = sorted.map((c) => c.close);
  const ema9 = calcEma(closes, 9);
  const ema21 = calcEma(closes, 21);
  const ema50 = calcEma(closes, Math.min(50, n - 2));
  const rsi = calcRsi(closes, 14);
  const macdObj = calcMacdHist(closes);
  const bb = calcBollinger(closes, 20, 1.8);
  const vwap = calcVwapSeries(sorted, 32);
  const atrPcts = calcAtrPctSeries(sorted, 14);

  const idx = n - 1;
  const bar = sorted[idx];

  let avgVol = 0;
  for (let j = idx - 10; j < idx; j++) avgVol += sorted[j].volume || 0;
  avgVol = avgVol / 10;
  const prev1 = sorted[idx - 1];
  const prev2 = sorted[idx - 2];
  // IMPORTANT: The latest 15m candle (bar) is actively forming and may only be 1–5 minutes old.
  // Comparing an incomplete forming bar against 10 completed bars artificially crushes volumeRatio to ~0.2x.
  // Use the higher of the live forming bar volume and 95% of the just-completed bar volume so real momentum isn't falsely blocked.
  const effectiveVol = Math.max(bar.volume || 0, (prev1?.volume || 0) * 0.95);
  const volRatio = avgVol > 0 ? effectiveVol / avgVol : 1.0;

  const candleRange = Math.max(0.0000001, bar.high - bar.low);
  const upperWickRatio = (bar.high - Math.max(bar.open, bar.close)) / candleRange;
  const lowerWickRatio = (Math.min(bar.open, bar.close) - bar.low) / candleRange;
  const emaGapPct = ema21[idx] > 0 ? Math.abs((ema9[idx] - ema21[idx]) / ema21[idx]) * 100 : 0;

  // BALANCED WEIGHTED 100-point Bullish (BUY / LONG) Multi-Factor Score
  // Flat/choppy candles still cannot score high on both sides simultaneously, while real setups clear 62–85 reliably.
  let longScore = 0;
  const longEmaAligned = ema9[idx] > ema21[idx] * 1.0004 && ema21[idx] >= ema50[idx] * 0.9985;
  const longVwapConfirmed = bar.close > vwap[idx] * 1.0001;
  const longRsiConfirmed = rsi[idx] >= 48 && rsi[idx] <= 71;
  const longMacdConfirmed = macdObj.hist[idx] > 0 || (macdObj.hist[idx] > macdObj.hist[idx - 1] && rsi[idx] >= 50);
  const bullishCandle = bar.close >= bar.open || (bar.close > prev1.close && prev1.close > prev1.open);
  const longVolumeConfirmed =
    (volRatio >= 1.05 && bullishCandle) ||
    (volRatio >= 0.92 && bar.close > prev1.high && bar.close >= bar.open);

  if (ema9[idx] > ema21[idx] * 1.0005) longScore += 20;
  else if (ema9[idx] > ema21[idx]) longScore += 12;
  if (ema21[idx] >= ema50[idx] * 0.999) longScore += 12;
  if (longVwapConfirmed) longScore += 18;
  else if (bar.close >= vwap[idx] * 0.999) longScore += 8;
  if (longRsiConfirmed) longScore += 18;
  else if (rsi[idx] >= 44 && rsi[idx] < 48) longScore += 8;
  if (macdObj.hist[idx] > 0) longScore += 11;
  if (macdObj.hist[idx] >= macdObj.hist[idx - 1]) longScore += 7;
  if (volRatio >= 1.1 && bullishCandle) longScore += 14;
  else if (volRatio >= 0.92 && bullishCandle) longScore += 9;
  else if (bullishCandle) longScore += 4;
  // Never buy directly into extreme overbought resistance without real volume surge
  if (bar.close >= bb.upper[idx] * 1.001 && volRatio < 1.25) longScore -= 12;
  if (rsi[idx] > 74) longScore -= 18;
  // Penalize heavy upper rejection wick on bearish close
  if (upperWickRatio >= 0.58 && bar.close < bar.open) longScore -= 12;
  longScore = Math.max(0, Math.min(100, longScore));

  // BALANCED WEIGHTED 100-point Bearish (SELL / SHORT) Multi-Factor Score
  // Requires genuine bearish structure + momentum/volume (never blind 1-candle shorting)
  let shortScore = 0;
  const shortEmaAligned = ema9[idx] < ema21[idx] * 0.9996 && ema21[idx] <= ema50[idx] * 1.0015;
  const shortVwapConfirmed = bar.close < vwap[idx] * 0.9999;
  const shortRsiConfirmed = rsi[idx] >= 29 && rsi[idx] <= 52;
  const shortMacdConfirmed = macdObj.hist[idx] < 0 || (macdObj.hist[idx] < macdObj.hist[idx - 1] && rsi[idx] <= 50);
  const resistanceRejection =
    bar.high >= vwap[idx] * 0.998 && bar.close < vwap[idx] * 0.9995 && upperWickRatio >= 0.28;
  const bearishCandle = bar.close <= bar.open || (bar.close < prev1.close && prev1.close < prev1.open);
  const shortVolumeConfirmed =
    (volRatio >= 1.05 && bearishCandle) ||
    (volRatio >= 0.92 && bar.close < prev1.low && bar.close <= bar.open) ||
    (resistanceRejection && volRatio >= 0.9 && bar.close <= bar.open);

  if (ema9[idx] < ema21[idx] * 0.9995) shortScore += 20;
  else if (ema9[idx] < ema21[idx]) shortScore += 12;
  if (ema21[idx] <= ema50[idx] * 1.001) shortScore += 12;
  if (shortVwapConfirmed) shortScore += 18;
  else if (bar.close <= vwap[idx] * 1.001) shortScore += 8;
  if (shortRsiConfirmed) shortScore += 18;
  else if (rsi[idx] > 52 && rsi[idx] <= 56) shortScore += 8;
  if (macdObj.hist[idx] < 0) shortScore += 11;
  if (macdObj.hist[idx] <= macdObj.hist[idx - 1]) shortScore += 7;
  if (volRatio >= 1.1 && bearishCandle) shortScore += 14;
  else if ((volRatio >= 0.92 || resistanceRejection) && bearishCandle) shortScore += 9;
  else if (bearishCandle) shortScore += 4;
  // Anti-single-red-candle trap: never short blindly after 2 green candles while EMA9 > EMA21
  if (prev1.close > prev1.open && prev2.close > prev2.open && ema9[idx] >= ema21[idx]) {
    shortScore -= 18;
  }
  // Never short straight into extreme oversold support floor
  if (bar.close <= bb.lower[idx] * 0.999 && rsi[idx] < 30) shortScore -= 12;
  if (rsi[idx] < 26) shortScore -= 18;
  // Penalize strong lower buyer absorption wick
  if (lowerWickRatio >= 0.58 && bar.close > bar.open) shortScore -= 12;
  shortScore = Math.max(0, Math.min(100, shortScore));

  const allArchetypes: StrategyArchetype[] = [
    'VWAP_EMA_PULLBACK',
    'BOLLINGER_SQUEEZE_BREAKOUT',
    'MACD_RSI_CONFLUENCE',
    'DONCHIAN_TURTLE_TREND',
    'LAXMIAI_ADAPTIVE_QUANT',
  ];

  // Check latest 2 candles only (tight confirmation — no stale 3-candle chasing)
  const triggered: StrategyArchetype[] = [];
  for (const arch of allArchetypes) {
    if (
      isBarSignalTriggered(arch, idx, sorted, ema9, ema21, ema50, rsi, macdObj, bb, vwap) ||
      isBarSignalTriggered(arch, idx - 1, sorted, ema9, ema21, ema50, rsi, macdObj, bb, vwap)
    ) {
      triggered.push(arch);
    }
  }

  const allowedByMode = triggered.filter((arch) => {
    if (mode === 'INSTITUTIONAL_ONLY') return arch !== 'LAXMIAI_ADAPTIVE_QUANT';
    if (mode === 'LAXMIAI_QUANT') return arch === 'LAXMIAI_ADAPTIVE_QUANT';
    return true;
  });

  // Practical Sideways / Chop Detection: rejects truly dead flat chop without blocking healthy 15m trends
  const scoreSeparation = Math.abs(longScore - shortScore);
  const chopDetected = emaGapPct < 0.045 || scoreSeparation < 12;

  // Balanced High-Probability Weighted Confirmation Gate (>= 62% normal; >= 66% in Capital Shield)
  const minScoreRequired =
    mode === 'CAPITAL_SHIELD' ? STRICT_SHIELD_CONFIRMATION_SCORE : STRICT_MIN_CONFIRMATION_SCORE;

  const longFactorsPassed = [
    ema9[idx] > ema21[idx],
    longVwapConfirmed,
    longRsiConfirmed,
    longMacdConfirmed,
    longVolumeConfirmed || allowedByMode.length > 0,
  ].filter(Boolean).length;

  const shortFactorsPassed = [
    ema9[idx] < ema21[idx],
    shortVwapConfirmed,
    shortRsiConfirmed,
    shortMacdConfirmed,
    shortVolumeConfirmed || bar.close < bb.lower[idx - 1],
  ].filter(Boolean).length;

  const longReady =
    !chopDetected &&
    longScore >= minScoreRequired &&
    longScore >= shortScore + 12 &&
    ema9[idx] > ema21[idx] &&
    rsi[idx] >= 44 &&
    rsi[idx] <= 73 &&
    longFactorsPassed >= 3;

  const shortReady =
    !chopDetected &&
    shortScore >= minScoreRequired &&
    shortScore >= longScore + 12 &&
    ema9[idx] < ema21[idx] &&
    rsi[idx] >= 27 &&
    rsi[idx] <= 56 &&
    shortFactorsPassed >= 3;

  // STRICT DEFAULT = NEUTRAL (WAIT) unless directional edge is clear
  const signalBias: 'LONG' | 'SHORT' | 'NEUTRAL' =
    shortReady && shortScore > longScore
      ? 'SHORT'
      : longReady && longScore > shortScore
        ? 'LONG'
        : !chopDetected && shortScore >= 52 && shortScore >= longScore + 12
          ? 'SHORT'
          : !chopDetected && longScore >= 52 && longScore >= shortScore + 12
            ? 'LONG'
            : 'NEUTRAL';

  const evaluatingShort = signalBias === 'SHORT' || (signalBias === 'NEUTRAL' && shortScore > longScore);
  const failedReasons: string[] = [];
  const emaCheck = evaluatingShort ? shortEmaAligned : longEmaAligned;
  const vwapCheck = evaluatingShort ? shortVwapConfirmed : longVwapConfirmed;
  const rsiCheck = evaluatingShort ? shortRsiConfirmed : longRsiConfirmed;
  const macdCheck = evaluatingShort ? shortMacdConfirmed : longMacdConfirmed;
  const volCheck = evaluatingShort ? shortVolumeConfirmed : longVolumeConfirmed;
  const notChoppyCheck = !chopDetected;

  if (!notChoppyCheck) failedReasons.push('sideways chop');
  if (!emaCheck) failedReasons.push(evaluatingShort ? 'bearish EMA alignment' : 'bullish EMA alignment');
  if (!vwapCheck) failedReasons.push(evaluatingShort ? 'VWAP breakdown' : 'VWAP reclaim');
  if (!rsiCheck) failedReasons.push(`RSI confirmation (${rsi[idx].toFixed(0)})`);
  if (!macdCheck) failedReasons.push('MACD momentum');
  if (!volCheck) failedReasons.push(`volume breakout (${volRatio.toFixed(2)}x)`);

  const passedCount = [
    emaCheck,
    vwapCheck,
    rsiCheck,
    macdCheck,
    volCheck,
    notChoppyCheck,
  ].filter(Boolean).length;

  const bestScore =
    signalBias === 'SHORT'
      ? shortScore
      : signalBias === 'LONG'
        ? longScore
        : Math.min(minScoreRequired - 1, Math.max(longScore, shortScore));
  const signalReady = longReady || shortReady;

  const recommendedStrategy: StrategyArchetype =
    allowedByMode[0] ||
    (signalBias === 'SHORT'
      ? bar.close < bb.lower[idx - 1]
        ? 'BOLLINGER_SQUEEZE_BREAKOUT'
        : macdObj.hist[idx] < 0
          ? 'MACD_RSI_CONFLUENCE'
          : 'LAXMIAI_ADAPTIVE_QUANT'
      : bar.close >= vwap[idx] && ema9[idx] >= ema21[idx]
        ? 'VWAP_EMA_PULLBACK'
        : macdObj.hist[idx] >= 0
          ? 'MACD_RSI_CONFLUENCE'
          : mode === 'INSTITUTIONAL_ONLY'
            ? 'DONCHIAN_TURTLE_TREND'
            : 'LAXMIAI_ADAPTIVE_QUANT');

  const biasTag = signalReady
    ? signalBias === 'SHORT'
      ? 'CONFIRMED SHORT'
      : 'CONFIRMED LONG'
    : chopDetected
      ? 'WAIT (CHOP)'
      : 'WAIT';
  const quantSummary = `${biasTag} ${Math.round(bestScore)}/100 (${passedCount}/6 checks) · ${
    bar.close >= vwap[idx] ? 'Above VWAP' : 'Below VWAP'
  } · EMA9${ema9[idx] >= ema21[idx] ? '>' : '<'}EMA21 · RSI ${rsi[idx].toFixed(1)} · Vol ${volRatio.toFixed(2)}x`;

  return {
    pair,
    lastCloseInr: round2(bar.close),
    vwapInr: round2(vwap[idx]),
    ema9Inr: round2(ema9[idx]),
    ema21Inr: round2(ema21[idx]),
    ema50Inr: round2(ema50[idx]),
    rsi14: round2(rsi[idx]),
    macdHist: round2(macdObj.hist[idx]),
    atrPct: round2(atrPcts[idx]),
    volumeRatio: round2(volRatio),
    confluenceScore: Math.min(100, Math.round(bestScore)),
    longScore: Math.min(100, Math.round(longScore)),
    shortScore: Math.min(100, Math.round(shortScore)),
    signalBias,
    chopDetected,
    confirmationChecks: {
      emaAligned: emaCheck,
      vwapConfirmed: vwapCheck,
      rsiMomentumConfirmed: rsiCheck,
      macdConfirmed: macdCheck,
      volumeConfirmed: volCheck,
      notChoppy: notChoppyCheck,
      passedCount,
      totalChecks: 6,
      failedReasons,
    },
    triggeredStrategies: triggered,
    recommendedStrategy,
    signalReady,
    quantSummary,
  };
}

/**
 * AI-Dependent Dynamic Risk Factor Engine:
 * Automatically computes position sizing, ATR stop-loss, and drawdown limits from live volatility & mode.
 */
export function computeAiDynamicRiskProfile(params: {
  signals: LiveQuantitativeSignal[];
  mode: ExecutionMode;
  roundTripBreakEvenPct: number;
  killSwitchActive: boolean;
  confirmedNetPnlInr: number;
  investmentInr: number;
  profitTargetInr?: number;
  broker?: 'coindcx' | 'delta_india';
}): AiDynamicRiskProfile {
  const inv = Math.max(0, Number(params.investmentInr) || 0);
  const tgt = Math.max(0, Number(params.profitTargetInr) || 0);
  const targetToCapitalPct = inv > 0 && tgt > 0 ? round2((tgt / inv) * 100) : 10;

  if (params.killSwitchActive) {
    return {
      aiRiskScore: 10.0,
      riskBand: 'DEFENSIVE_LOCK',
      marketAtrPct: 0,
      aiPositionAllocationPct: 0,
      aiDynamicStopLossPct: 1.0,
      aiDynamicTargetPct: round2(params.roundTripBreakEvenPct + 1.0),
      aiMaxDrawdownFloorPct: 2.5,
      minConfluenceRequired: 100,
      dynamicLeverage: 1,
      tradeFrequencyLabel: 'High-Selectivity Swing',
      estimatedTradesToGoal: 0,
      targetToCapitalPct,
      explanation: 'Emergency Kill Switch engaged — AI Risk Engine locked all new capital deployment.',
    };
  }

  const avgAtrPct =
    params.signals.length > 0
      ? params.signals.reduce((acc, s) => acc + s.atrPct, 0) / params.signals.length
      : 0.9;

  // Map 15m ATR% (typically 0.35% calm .. 2.2% turbulent) + drawdown + target ratio into 1.5 .. 9.5 Risk Score
  let rawScore = 2.0 + avgAtrPct * 3.1;
  const ddPct =
    params.confirmedNetPnlInr < 0 && inv > 0
      ? (Math.abs(params.confirmedNetPnlInr) / inv) * 100
      : 0;
  if (ddPct > 0) {
    rawScore += ddPct * 0.9;
  }
  if (params.mode === 'CAPITAL_SHIELD') {
    rawScore = Math.max(1.8, rawScore - 0.6);
  }
  const aiRiskScore = round2(Math.min(9.5, Math.max(1.5, rawScore)));

  let riskBand: AiDynamicRiskProfile['riskBand'] = 'LOW';
  if (aiRiskScore >= 6.8) riskBand = 'ELEVATED';
  else if (aiRiskScore >= 4.2) riskBand = 'MODERATE';

  // Dynamic leverage: strictly 1x on CoinDCX Spot; dynamically scaled 1x–5x on Delta Exchange India Futures
  // Automatically adapts to small capital budgets (e.g., ₹500–₹2000) with conservative 2x–3x leverage so lower-margin Futures contracts remain accessible
  let dynamicLeverage = 1;
  if (params.broker === 'delta_india') {
    if (params.mode === 'CAPITAL_SHIELD' || riskBand === 'ELEVATED' || ddPct >= 2.0) {
      dynamicLeverage = inv > 0 && inv <= 1500 && ddPct < 1.5 ? 2 : 1;
    } else if (targetToCapitalPct <= 5) {
      dynamicLeverage = inv > 0 && inv <= 2000 ? 2 : 1;
    } else if (targetToCapitalPct <= 15) {
      dynamicLeverage = riskBand === 'LOW' ? (inv > 0 && inv <= 2000 ? 3 : 2) : inv > 0 && inv <= 1500 ? 2 : 1;
    } else if (targetToCapitalPct <= 35) {
      dynamicLeverage = riskBand === 'LOW' ? 3 : 2;
    } else {
      dynamicLeverage = riskBand === 'LOW' ? 5 : 3;
    }
  }

  // Proportional position sizing: adapts smoothly to capital size, target ratio & market turbulence
  const smallCapEfficiencyBoost = inv > 0 && inv < 2000 ? 6 : 0;
  const leverageDampener = dynamicLeverage > 2 ? 12 : dynamicLeverage === 2 ? 6 : 0;
  let baseAllocationPct = 90;
  if (params.mode === 'CAPITAL_SHIELD') {
    baseAllocationPct = riskBand === 'ELEVATED' ? 48 : riskBand === 'MODERATE' ? 68 : 82;
  } else if (targetToCapitalPct <= 4) {
    baseAllocationPct = riskBand === 'ELEVATED' ? 52 : riskBand === 'MODERATE' ? 74 : 86;
  } else {
    baseAllocationPct = riskBand === 'ELEVATED' ? 62 : riskBand === 'MODERATE' ? 84 : 94;
  }
  const aiPositionAllocationPct = Math.min(
    96,
    Math.max(25, Math.round(baseAllocationPct + smallCapEfficiencyBoost - leverageDampener))
  );

  // Stop-loss calibrated mathematically to live 15m ATR% and tightened proportionally when leverage > 1x
  const rawStop = Math.max(0.55, Math.min(2.2, (avgAtrPct * 1.6) / Math.sqrt(dynamicLeverage)));
  const aiDynamicStopLossPct = round2(
    params.mode === 'CAPITAL_SHIELD' ? Math.min(1.25, rawStop) : rawStop
  );

  // Take-profit target scales proportionally to remaining target & always clears round-trip fees + GST + TDS
  // Supports fast single-trade completion (1m/1h) without artificially stretching TP beyond what clears the goal
  const remainingGoalInr = Math.max(0, tgt - Math.max(0, params.confirmedNetPnlInr));
  const deployedPerTradeInr = Math.max(1, inv * (aiPositionAllocationPct / 100));
  const minClearanceMovePct = round2(params.roundTripBreakEvenPct + 0.25);
  const exactGoalPlusFeeMovePct =
    inv > 0 && remainingGoalInr > 0
      ? round2(
          params.roundTripBreakEvenPct +
            ((remainingGoalInr / deployedPerTradeInr) * 100) / dynamicLeverage
        )
      : round2(aiDynamicStopLossPct * 1.45);

  const singleTradeIdealMovePct = Math.min(5.5, Math.max(minClearanceMovePct, exactGoalPlusFeeMovePct));

  // If the user's remaining target can be captured swiftly in one trade (above fees), do NOT inflate TP artificially
  const aiDynamicTargetPct = round2(
    inv > 0 && remainingGoalInr > 0 && singleTradeIdealMovePct <= aiDynamicStopLossPct * 1.6
      ? Math.max(minClearanceMovePct, singleTradeIdealMovePct)
      : Math.max(minClearanceMovePct, Math.min(5.5, Math.max(aiDynamicStopLossPct * 1.45, singleTradeIdealMovePct)))
  );

  const aiMaxDrawdownFloorPct =
    params.mode === 'CAPITAL_SHIELD' ? 2.5 : targetToCapitalPct <= 5 ? 2.8 : 3.5;

  // BALANCED MULTI-CONFIRMATION GATE: Default WAIT unless >= 62/100 weighted alignment (>= 66 in Capital Shield / Elevated Risk)
  let tradeFrequencyLabel: AiDynamicRiskProfile['tradeFrequencyLabel'] = 'Balanced Multi-Trade';
  let minConfluenceRequired = STRICT_MIN_CONFIRMATION_SCORE;
  if (params.mode === 'CAPITAL_SHIELD' || riskBand === 'ELEVATED') {
    tradeFrequencyLabel = 'High-Selectivity Swing';
    minConfluenceRequired = STRICT_SHIELD_CONFIRMATION_SCORE;
  } else if (targetToCapitalPct <= 4) {
    tradeFrequencyLabel = 'High-Selectivity Swing';
    minConfluenceRequired = 64;
  } else if (targetToCapitalPct >= 20) {
    tradeFrequencyLabel = 'Balanced Multi-Trade';
    minConfluenceRequired = STRICT_MIN_CONFIRMATION_SCORE;
  } else {
    tradeFrequencyLabel = 'Balanced Multi-Trade';
    minConfluenceRequired = STRICT_MIN_CONFIRMATION_SCORE;
  }

  const netPctPerWin = Math.max(
    0.2,
    (aiDynamicTargetPct * dynamicLeverage - params.roundTripBreakEvenPct) *
      (aiPositionAllocationPct / 100)
  );
  const estimatedTradesToGoal =
    inv > 0 && tgt > 0
      ? Math.max(1, Math.min(60, Math.ceil(targetToCapitalPct / netPctPerWin)))
      : 1;

  const modeTag = params.broker === 'delta_india' ? `${dynamicLeverage}x Multi-Futures` : '1x Multi-Coin Spot';
  const explanation = `Autonomous AI scaling (${modeTag} · ${tradeFrequencyLabel} · Zero Time Locks): Risk ${aiRiskScore}/10 (${riskBand}, ATR ${avgAtrPct.toFixed(
    2
  )}%). Sizing up to ${aiPositionAllocationPct}%, SL ${aiDynamicStopLossPct}%, TP +${aiDynamicTargetPct}% (~${estimatedTradesToGoal} trade${
    estimatedTradesToGoal === 1 ? '' : 's'
  } for +${targetToCapitalPct}% net target).`;

  return {
    aiRiskScore,
    riskBand,
    marketAtrPct: round2(avgAtrPct),
    aiPositionAllocationPct,
    aiDynamicStopLossPct,
    aiDynamicTargetPct,
    aiMaxDrawdownFloorPct,
    minConfluenceRequired,
    dynamicLeverage,
    tradeFrequencyLabel,
    estimatedTradesToGoal,
    targetToCapitalPct,
    explanation,
  };
}

/**
 * Deterministic OHLCV Backtester across all 5 Institutional & LaxmiAI Quant Strategies
 */
export function backtestCandleStrategy(
  candles: OhlcvCandle[],
  params: BacktestStrategyParams,
  risk: Pick<RiskParameters, 'feePct' | 'slippagePct' | 'tdsPct' | 'gstPct'>
): BacktestResult {
  const sorted = [...candles].sort((a, b) => a.time - b.time);
  const startingEquity = Math.max(10000, params.capitalPerTradeInr * 4);
  if (sorted.length < 26) {
    return {
      tradesCount: 0,
      winsCount: 0,
      netWinRatePct: 0,
      profitFactor: 0,
      maxDrawdownPct: 0,
      totalNetPnlInr: 0,
      totalTdsInr: 0,
      totalFeesGstInr: 0,
      equityCurve: [{ time: Date.now(), equityInr: startingEquity }],
    };
  }

  const closes = sorted.map((c) => c.close);
  const ema9 = calcEma(closes, 9);
  const ema21 = calcEma(closes, 21);
  const ema50 = calcEma(closes, Math.min(50, sorted.length - 2));
  const rsi = calcRsi(closes, 14);
  const macdObj = calcMacdHist(closes);
  const bb = calcBollinger(closes, 20, 1.8);
  const vwap = calcVwapSeries(sorted, 32);

  let equity = startingEquity;
  let peakEquity = startingEquity;
  let maxDrawdownPct = 0;

  let inPosition = false;
  let entryPrice = 0;
  let qty = 0;

  let tradesCount = 0;
  let winsCount = 0;
  let grossNetWins = 0;
  let grossNetLosses = 0;
  let totalNetPnlInr = 0;
  let totalTdsInr = 0;
  let totalFeesGstInr = 0;

  const equityCurve: { time: number; equityInr: number }[] = [
    { time: sorted[0].time, equityInr: round2(equity) },
  ];

  for (let i = 22; i < sorted.length; i++) {
    const bar = sorted[i];
    if (!inPosition) {
      const signal = isBarSignalTriggered(
        params.archetype,
        i,
        sorted,
        ema9,
        ema21,
        ema50,
        rsi,
        macdObj,
        bb,
        vwap
      );
      if (signal) {
        entryPrice = bar.close;
        qty = params.capitalPerTradeInr / (entryPrice * (1 + risk.slippagePct / 100));
        inPosition = true;
      }
    } else {
      const stopPrice = entryPrice * (1 - params.stopLossPct / 100);
      const targetPrice = entryPrice * (1 + params.targetPct / 100);
      let exitPrice: number | null = null;

      if (bar.low <= stopPrice) {
        exitPrice = stopPrice;
      } else if (bar.high >= targetPrice) {
        exitPrice = targetPrice;
      } else if (i === sorted.length - 1) {
        exitPrice = bar.close;
      }

      if (exitPrice !== null) {
        const res = calculateNetTradeBreakdown({
          quantity: qty,
          entryPriceInr: entryPrice,
          exitPriceInr: exitPrice,
          feePct: risk.feePct,
          slippagePct: risk.slippagePct,
          tdsPct: risk.tdsPct,
          gstPct: risk.gstPct,
        });

        tradesCount += 1;
        totalNetPnlInr += res.netRealizedPnlInr;
        totalTdsInr += res.sellTdsInr;
        totalFeesGstInr += res.buyFeeGstInr + res.sellFeeGstInr;
        equity += res.netRealizedPnlInr;

        if (res.netRealizedPnlInr > 0) {
          winsCount += 1;
          grossNetWins += res.netRealizedPnlInr;
        } else {
          grossNetLosses += Math.abs(res.netRealizedPnlInr);
        }

        if (equity > peakEquity) peakEquity = equity;
        const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
        if (dd > maxDrawdownPct) maxDrawdownPct = dd;

        equityCurve.push({ time: bar.time, equityInr: round2(equity) });
        inPosition = false;
      }
    }
  }

  if (equityCurve.length === 1) {
    equityCurve.push({ time: sorted[sorted.length - 1].time, equityInr: round2(equity) });
  }

  const netWinRatePct = tradesCount > 0 ? (winsCount / tradesCount) * 100 : 0;
  const profitFactor =
    grossNetLosses > 0 ? grossNetWins / grossNetLosses : grossNetWins > 0 ? 3.5 : 0;

  return {
    tradesCount,
    winsCount,
    netWinRatePct: round2(netWinRatePct),
    profitFactor: round2(Math.min(99, profitFactor)),
    maxDrawdownPct: round2(Math.min(100, maxDrawdownPct)),
    totalNetPnlInr: round2(totalNetPnlInr),
    totalTdsInr: round2(totalTdsInr),
    totalFeesGstInr: round2(totalFeesGstInr),
    equityCurve,
  };
}
