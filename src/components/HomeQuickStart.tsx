import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  LayoutGrid,
  OctagonX,
  Play,
  ShieldCheck,
  Square,
} from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import {
  calculateNetTradeBreakdown,
  computeAiDynamicRiskProfile,
} from '../engine/riskEngine';
import { EngineLifecycleStatus } from '../types/trading';
import { formatInr, formatSignedInr } from '../utils/format';
import { ActiveTakenTradesSection } from './ActiveTakenTradesSection';

function getEngineStatusColor(status: EngineLifecycleStatus): string {
  switch (status) {
    case 'Trading Active':
    case 'Target Reached':
      return 'text-emerald-400';
    case 'Initializing':
    case 'Researching':
    case 'Analysing':
    case 'Monitoring':
      return 'text-amber-400';
    case 'Error':
      return 'text-red-400';
    default:
      return 'text-white/55';
  }
}

export function HomeQuickStart() {
  const {
    setActivePage,
    setOpenModal,
    selectedBroker,
    executionMode,
    extraProfitMode,
    toggleExtraProfitMode,
    brokerConnected,
    inrWalletBalance,
    activeSession,
    autoPilot,
    startingOrStopping,
    actionError,
    startAutonomousTrading,
    stopAutonomousTrading,
    closeAllPositions,
    emergencyStopTrading,
    startFreshTargetCycle,
  } = useTradingWorkspace();

  const [investmentInput, setInvestmentInput] = useState<string>('500');
  const [profitTargetInput, setProfitTargetInput] = useState<string>('50');
  const [initializedFromSession, setInitializedFromSession] = useState(false);

  // Two-step inline confirmation for exits (zero window.confirm)
  const [pendingExitAction, setPendingExitAction] = useState<'close_all' | 'emergency' | null>(
    null
  );

  useEffect(() => {
    if (activeSession && !initializedFromSession) {
      setInvestmentInput(String(activeSession.allocatedCapitalInr));
      setProfitTargetInput(String(activeSession.netProfitTargetInr));
      setInitializedFromSession(true);
    }
  }, [activeSession, initializedFromSession]);

  const investmentInr = Math.max(0, Number(investmentInput) || 0);
  const profitTargetInr = Math.max(0, Number(profitTargetInput) || 0);

  const isRunning = Boolean(autoPilot?.running);
  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;
  const engineStatus: EngineLifecycleStatus = autoPilot?.engineStatus ?? 'Stopped';
  const activePositionsList = useMemo(
    () =>
      autoPilot?.activePositions?.length
        ? autoPilot.activePositions
        : autoPilot?.activePosition
          ? [autoPilot.activePosition]
          : [],
    [autoPilot?.activePositions, autoPilot?.activePosition]
  );

  const realizedNetProfitInr =
    autoPilot?.sessionId && activeSession?.id === autoPilot.sessionId
      ? Math.max(activeSession.confirmedNetPnlInr, autoPilot.confirmedNetPnlInr)
      : (activeSession?.confirmedNetPnlInr ?? 0);

  const activeTargetInr = isRunning
    ? (autoPilot?.profitTargetInr ?? activeSession?.netProfitTargetInr ?? profitTargetInr)
    : profitTargetInr > 0
      ? profitTargetInr
      : (activeSession?.netProfitTargetInr ?? 0);

  const remainingTargetInr = Math.max(0, activeTargetInr - realizedNetProfitInr);
  const progressPct =
    activeTargetInr > 0
      ? Math.min(100, Math.max(0, (realizedNetProfitInr / activeTargetInr) * 100))
      : 0;

  const targetReached =
    engineStatus === 'Target Reached' ||
    activeSession?.status === 'TARGET_REACHED' ||
    (activeTargetInr > 0 && realizedNetProfitInr >= activeTargetInr && !extraProfitMode);

  const liveUnrealizedPnlInr = useMemo(() => {
    if (activePositionsList.length === 0) return 0;
    return activePositionsList.reduce((acc, pos) => {
      const liveBid =
        autoPilot?.livePositionBidsInr?.[pos.pair] ??
        (pos.positionId === autoPilot?.activePosition?.positionId
          ? autoPilot?.livePositionBidInr
          : null) ??
        pos.entryPriceInr;
      const isCoinDcx = pos.broker === 'coindcx';
      const preview = calculateNetTradeBreakdown({
        quantity: pos.quantity,
        entryPriceInr: pos.entryPriceInr,
        exitPriceInr: liveBid,
        feePct: isCoinDcx ? 0.2 : 0.05,
        slippagePct: 0,
        tdsPct: isCoinDcx ? 1.0 : 0.0,
        gstPct: 18.0,
      });
      return acc + (preview.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr));
    }, 0);
  }, [
    activePositionsList,
    autoPilot?.activePosition?.positionId,
    autoPilot?.livePositionBidsInr,
    autoPilot?.livePositionBidInr,
  ]);

  const dynamicRiskPreview = useMemo(() => {
    const breakEvenPct = activeBroker === 'coindcx' ? 1.48 : 0.2;
    return computeAiDynamicRiskProfile({
      signals: autoPilot?.liveQuantSignals ?? [],
      mode: executionMode,
      roundTripBreakEvenPct: breakEvenPct,
      killSwitchActive: Boolean(autoPilot?.killSwitchActive),
      confirmedNetPnlInr: realizedNetProfitInr,
      investmentInr,
      profitTargetInr,
      broker: activeBroker,
    });
  }, [
    activeBroker,
    autoPilot?.liveQuantSignals,
    autoPilot?.killSwitchActive,
    executionMode,
    realizedNetProfitInr,
    investmentInr,
    profitTargetInr,
  ]);

  const handleConfirmExit = async () => {
    const action = pendingExitAction;
    setPendingExitAction(null);
    if (action === 'close_all') {
      await closeAllPositions();
    } else if (action === 'emergency') {
      await emergencyStopTrading();
    }
  };

  const canStart =
    brokerConnected && !startingOrStopping && investmentInr > 0 && profitTargetInr > 0;

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* CORE MINIMAL VISIONOS GLASS CONTROL SURFACE (3 Core Actions Only) */}
      <section className="max-w-3xl mx-auto vision-glass rounded-2xl overflow-hidden">
        {/* Top Live Status Header */}
        <div className="px-6 py-4 border-b border-white/10 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-lg font-semibold tracking-tight text-white">
              Autonomous Trading Control
            </h1>

            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-xs text-white/50">AI Status</span>
              <span className="text-white/25">·</span>
              <span
                className={`text-xs font-mono font-semibold uppercase tracking-wide whitespace-nowrap ${getEngineStatusColor(
                  engineStatus
                )}`}
              >
                {engineStatus}
              </span>
            </div>
          </div>

          {/* Live 1-Line Reason directly beneath Monitoring / Status badge */}
          <div className="flex items-baseline gap-2 rounded-lg bg-white/[0.04] border border-white/8 px-3 py-2">
            <span
              className={`text-[11px] font-mono font-semibold uppercase tracking-wide shrink-0 ${
                engineStatus === 'Trading Active' || engineStatus === 'Target Reached'
                  ? 'text-emerald-400'
                  : engineStatus === 'Stopped' || engineStatus === 'Paused'
                    ? 'text-white/45'
                    : (autoPilot?.statusLabel || '').startsWith('Blocked:')
                      ? 'text-rose-400'
                      : 'text-amber-300'
              }`}
            >
              {(autoPilot?.statusLabel || '').startsWith('Blocked:')
                ? 'Blocked'
                : engineStatus === 'Trading Active'
                  ? 'Executed'
                  : 'Status'}
            </span>
            <span className="text-white/25 text-xs shrink-0">·</span>
            <p className="text-xs text-white/80 leading-relaxed">
              {autoPilot?.statusLabel ||
                'Set your investment amount and desired net profit, then press Start Trading.'}
            </p>
          </div>
        </div>

        {/* Action 1 & Action 2: Investment Amount + Desired Net Profit */}
        <div className="p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* 1. Investment Amount Input */}
            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="home-inv-inr" className="text-xs font-medium text-white/80">
                  Investment Amount (₹ INR)
                </label>
                {brokerConnected && inrWalletBalance > 0 && (
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => setInvestmentInput(String(Math.floor(inrWalletBalance)))}
                    className="text-xs font-mono text-amber-300 hover:text-amber-200 hover:underline disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    Use Free ({formatInr(inrWalletBalance)})
                  </button>
                )}
              </div>

              <input
                id="home-inv-inr"
                type="number"
                min={0}
                step="any"
                disabled={isRunning}
                value={investmentInput}
                onChange={(e) => setInvestmentInput(e.target.value)}
                placeholder="Any amount (e.g. 100, 500, 50000)"
                className="vision-input w-full rounded-xl px-4 py-3.5 text-xl font-mono font-semibold text-white tabular-nums disabled:opacity-55"
              />

              <div className="grid grid-cols-4 gap-1.5">
                {[100, 500, 5000, 25000].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setInvestmentInput(String(amt))}
                    className={`py-1.5 text-xs font-mono rounded-lg border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                      investmentInr === amt
                        ? 'border-amber-400/70 text-amber-300 bg-amber-400/10'
                        : 'border-white/10 bg-white/[0.03] text-white/60 hover:text-white hover:border-white/25'
                    }`}
                  >
                    ₹{amt >= 1000 ? `${amt / 1000}k` : amt}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-white/50 leading-relaxed">
                Zero artificial limits — enter any positive amount. AI strictly never exceeds your
                authorized cap (bounded only by exchange order rules).
              </p>
            </div>

            {/* 2. Desired Profit Input */}
            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="home-profit-inr" className="text-xs font-medium text-white/80">
                  Desired Net Profit Target (₹ INR)
                </label>
                <span className="text-xs font-mono text-white/50 tabular-nums">
                  {investmentInr > 0 && profitTargetInr > 0
                    ? `+${((profitTargetInr / investmentInr) * 100).toFixed(1)}% net`
                    : 'Custom target'}
                </span>
              </div>

              <input
                id="home-profit-inr"
                type="number"
                min={0}
                step="any"
                disabled={isRunning}
                value={profitTargetInput}
                onChange={(e) => setProfitTargetInput(e.target.value)}
                placeholder="Any net profit target (e.g. 25, 500)"
                className="vision-input w-full rounded-xl px-4 py-3.5 text-xl font-mono font-semibold text-amber-300 tabular-nums disabled:opacity-55"
              />

              <div className="grid grid-cols-4 gap-1.5">
                {[25, 100, 500, 2500].map((tgt) => (
                  <button
                    key={tgt}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setProfitTargetInput(String(tgt))}
                    className={`py-1.5 text-xs font-mono rounded-lg border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                      profitTargetInr === tgt
                        ? 'border-amber-400/70 text-amber-300 bg-amber-400/10'
                        : 'border-white/10 bg-white/[0.03] text-white/60 hover:text-white hover:border-white/25'
                    }`}
                  >
                    +₹{tgt}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-white/50 leading-relaxed">
                Completely user-defined net profit after brokerage, 18% GST, and applicable TDS.
              </p>
            </div>
          </div>

          {/* Live Proportional AI Dynamic Risk Scaling Strip */}
          {investmentInr > 0 && profitTargetInr > 0 && (
            <div className="px-4 py-3 rounded-xl bg-white/[0.03] border border-white/10 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-xs">
              <span className="text-white/55 font-medium">AI Proportional Risk Scaling</span>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-white/80">
                <span>
                  Size <strong className="text-white">{dynamicRiskPreview.aiPositionAllocationPct}%</strong>
                </span>
                <span className="text-white/20">·</span>
                <span>
                  Mode{' '}
                  <strong className="text-amber-300">
                    {activeBroker === 'delta_india'
                      ? `${dynamicRiskPreview.dynamicLeverage}x Futures / Options`
                      : '1x Spot'}
                  </strong>
                </span>
                <span className="text-white/20">·</span>
                <span>
                  SL <strong className="text-red-400">-{dynamicRiskPreview.aiDynamicStopLossPct}%</strong>
                  {' / '}
                  TP <strong className="text-emerald-400">+{dynamicRiskPreview.aiDynamicTargetPct}%</strong>
                </span>
                <span className="text-white/20">·</span>
                <span className="font-sans text-white/65">
                  {dynamicRiskPreview.tradeFrequencyLabel} (~{dynamicRiskPreview.estimatedTradesToGoal}{' '}
                  {dynamicRiskPreview.estimatedTradesToGoal === 1 ? 'trade' : 'trades'})
                </span>
              </div>
            </div>
          )}

          {/* STAGE 1 / STAGE 2: AI-Approved Pre-Trade Buffer (Visible directly on Home Page) */}
          {(isRunning || (autoPilot?.armedWatchlist && autoPilot.armedWatchlist.length > 0)) && (
            <div className="rounded-xl bg-white/[0.03] border border-white/10 overflow-hidden">
              <div className="px-4 py-3 border-b border-white/10 flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <p className="text-xs font-semibold text-white">
                    AI-Approved Pre-Trade Buffer
                  </p>
                  <p className="text-[11px] text-white/65 truncate">
                    {autoPilot?.armedWatchlist && autoPilot.armedWatchlist.length > 0
                      ? `${autoPilot.armedWatchlist.length} AI-Approved Setup${
                          autoPilot.armedWatchlist.length === 1 ? '' : 's'
                        }: ${autoPilot.armedWatchlist
                          .slice(0, 3)
                          .map((p) => {
                            const mkt =
                              p.marketType === 'OPTIONS'
                                ? 'Options'
                                : p.marketType === 'FUTURES'
                                  ? 'Futures'
                                  : 'Spot';
                            const px =
                              p.broker === 'delta_india' && p.triggerPriceUsd
                                ? `$${p.triggerPriceUsd.toLocaleString('en-US', {
                                    minimumFractionDigits: p.triggerPriceUsd >= 100 ? 2 : 3,
                                    maximumFractionDigits: p.triggerPriceUsd >= 100 ? 2 : 3,
                                  })}`
                                : formatInr(p.triggerPriceInr);
                            return `${p.instrument} ${mkt} ${p.direction === 'SHORT' ? 'SELL' : 'BUY'} @ ${px}`;
                          })
                          .join(' | ')} — Waiting for trigger`
                      : 'Step 1 deterministic Playbook filter (0 tokens, <50ms) scanning live markets → Step 2 compact AI confirmation (≤150 tok, NO AI = NO TRADE)...'}
                  </p>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono text-white/60 shrink-0 tabular-nums">
                  <span
                    className={
                      autoPilot?.armedTelemetry?.streamConnected
                        ? 'text-emerald-400 font-medium'
                        : 'text-amber-300'
                    }
                  >
                    {autoPilot?.armedTelemetry?.streamMode === 'WEBSOCKET_LIVE'
                      ? 'WebSocket Live'
                      : autoPilot?.armedTelemetry?.streamMode === 'FAST_POLL_LIVE'
                        ? 'Live Ticker Stream'
                        : 'Playbook Scan'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Playbook v{autoPilot?.strategyPlaybook?.version ?? 1} → ≤150 tok AI
                  </span>
                  {autoPilot?.armedTelemetry?.lastTriggerDispatchMs != null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-400">
                        Last Fire {autoPilot.armedTelemetry.lastTriggerDispatchMs}ms
                      </span>
                    </>
                  )}
                </div>
              </div>

              {autoPilot?.armedWatchlist && autoPilot.armedWatchlist.length > 0 && (
                <div className="divide-y divide-white/8 text-xs font-mono tabular-nums">
                  {autoPilot.armedWatchlist.slice(0, 6).map((plan) => {
                    const isShortPlan = plan.direction === 'SHORT';
                    const minsLeft = Math.max(
                      1,
                      Math.ceil((plan.validUntil - Date.now()) / 60_000)
                    );
                    const triggerDisplay =
                      plan.broker === 'delta_india' && plan.triggerPriceUsd
                        ? `$${plan.triggerPriceUsd.toLocaleString('en-US', {
                            minimumFractionDigits: plan.triggerPriceUsd >= 100 ? 2 : 3,
                            maximumFractionDigits: plan.triggerPriceUsd >= 100 ? 2 : 3,
                          })}`
                        : formatInr(plan.triggerPriceInr);
                    return (
                      <div
                        key={plan.id}
                        className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 hover:bg-white/[0.025]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-semibold text-white">{plan.instrument}</span>
                          <span className="text-white/40">·</span>
                          <span className="text-white/60 font-sans text-[11px]">
                            {plan.marketType === 'OPTIONS'
                              ? 'Options'
                              : plan.marketType === 'FUTURES'
                                ? `${plan.preValidatedLeverage}x Futures`
                                : 'Spot'}
                          </span>
                          <span className="text-white/40">·</span>
                          <span
                            className={`font-semibold ${
                              isShortPlan ? 'text-rose-400' : 'text-emerald-400'
                            }`}
                          >
                            {isShortPlan ? 'SELL / SHORT' : 'BUY / LONG'}
                          </span>
                          <span className="text-white/40">·</span>
                          <span className="text-white/55 font-sans text-[11px]">
                            {plan.triggerKind === 'IMMEDIATE'
                              ? 'Immediate'
                              : plan.triggerKind === 'BREAKDOWN'
                                ? 'Breakdown'
                                : plan.triggerKind === 'PULLBACK'
                                  ? 'Pullback'
                                  : 'Breakout'}
                          </span>
                          <span className="text-white/40">·</span>
                          <span className="text-emerald-400/90 font-sans text-[11px]">
                            AI-Approved ({plan.confidenceScore}%)
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/75">
                          <span>
                            Trigger <strong className="text-amber-300">{triggerDisplay}</strong>
                            <span className="text-white/45 ml-1">
                              ({plan.distancePct >= 0 ? '+' : ''}
                              {plan.distancePct.toFixed(2)}%)
                            </span>
                          </span>
                          <span className="text-white/25">·</span>
                          <span>Size {formatInr(plan.preValidatedNotionalInr)}</span>
                          <span className="text-white/25">·</span>
                          <span>
                            SL <span className="text-rose-400">-{plan.stopLossPct}%</span>
                            {' / '}
                            TP <span className="text-emerald-400">+{plan.takeProfitPct}%</span>
                          </span>
                          <span className="text-white/25">·</span>
                          <span className="text-white/50">{minsLeft}m TTL</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 5-Metric Profit Progress Readout */}
          <div className="vision-glass-sub rounded-xl overflow-hidden">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
              <div className="p-3.5 space-y-1">
                <p className="text-[11px] font-sans text-white/50">Target Profit</p>
                <p className="text-sm font-semibold text-amber-300">
                  {formatInr(activeTargetInr)}
                </p>
              </div>
              <div className="p-3.5 space-y-1">
                <p className="text-[11px] font-sans text-white/50">Realized Net (After Fees)</p>
                <p
                  className={`text-sm font-semibold ${
                    realizedNetProfitInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {formatSignedInr(realizedNetProfitInr)}
                </p>
              </div>
              <div className="p-3.5 space-y-1">
                <p className="text-[11px] font-sans text-white/50">Remaining Target</p>
                <p className="text-sm font-semibold text-white">
                  {formatInr(remainingTargetInr)}
                </p>
              </div>
              <div className="p-3.5 space-y-1">
                <p className="text-[11px] font-sans text-white/50">Progress</p>
                <p className="text-sm font-semibold text-white">{progressPct.toFixed(1)}%</p>
              </div>
              <div className="p-3.5 space-y-1 col-span-2 sm:col-span-1">
                <p className="text-[11px] font-sans text-white/50">Unrealized P&L (Open)</p>
                <p
                  className={`text-sm font-semibold ${
                    liveUnrealizedPnlInr > 0
                      ? 'text-emerald-400'
                      : liveUnrealizedPnlInr < 0
                        ? 'text-red-400'
                        : 'text-white/55'
                  }`}
                >
                  {activePositionsList.length > 0 ? formatSignedInr(liveUnrealizedPnlInr) : '₹0.00'}
                </p>
              </div>
            </div>

            <div className="px-4 py-2.5 border-t border-white/10 flex flex-wrap items-center gap-3 bg-black/20">
              <div className="flex-1 min-w-[140px] h-1.5 bg-white/10 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-transform duration-150 origin-left ${
                    targetReached ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                  style={{ transform: `scaleX(${progressPct / 100})` }}
                />
              </div>
              <label className="inline-flex items-center gap-2 text-[11px] text-white/65 cursor-pointer whitespace-nowrap shrink-0">
                <input
                  type="checkbox"
                  checked={extraProfitMode}
                  onChange={(e) => void toggleExtraProfitMode(e.target.checked)}
                  className="accent-amber-400 cursor-pointer"
                />
                <span>Extra Profit Mode (continue after target)</span>
              </label>
            </div>
          </div>

          {(actionError || autoPilot?.lastError) && (
            <p role="alert" className="text-xs text-red-400">
              {actionError || autoPilot?.lastError}
            </p>
          )}

          {/* Inline Confirmation Banner for Close All / Emergency Stop */}
          {pendingExitAction && (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-400/40 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5 text-white">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                <span>
                  {pendingExitAction === 'emergency'
                    ? 'Confirm Emergency Stop: halt trading, activate kill-switch, and immediately market-exit any open position?'
                    : 'Confirm Close All Positions: immediately place market sell order for all active AI positions?'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPendingExitAction(null)}
                  className="px-3 py-1.5 rounded-lg border border-white/15 text-white/70 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={startingOrStopping}
                  onClick={() => void handleConfirmExit()}
                  className="px-3.5 py-1.5 font-semibold rounded-lg bg-red-500 text-white hover:bg-red-400 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  {pendingExitAction === 'emergency'
                    ? 'Confirm Emergency Stop'
                    : 'Confirm Close All'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Action 3: Start / Stop Trading Control Footer */}
        <div className="px-6 py-4 border-t border-white/10 bg-black/25 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-white/60">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              {brokerConnected
                ? `${getBrokerDisplayName(activeBroker)} · Free ${formatInr(
                    inrWalletBalance
                  )} · AI Risk ${autoPilot?.aiRiskProfile?.aiRiskScore?.toFixed(1) ?? 'Auto'}/10`
                : 'Connect CoinDCX or Delta Exchange via Add Broker (top-right) to trade live.'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!brokerConnected ? (
              <button
                type="button"
                onClick={() => setOpenModal('broker')}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-xl bg-amber-400 text-[#080A0F] hover:bg-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Add Broker to Start Trading
              </button>
            ) : !isRunning ? (
              targetReached ? (
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() =>
                    void startFreshTargetCycle(investmentInr, profitTargetInr, executionMode)
                  }
                  className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold rounded-xl bg-emerald-400 text-[#080A0F] hover:bg-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  {startingOrStopping ? 'Starting...' : 'Start New Profit Cycle'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() =>
                    void startAutonomousTrading(investmentInr, profitTargetInr, executionMode)
                  }
                  className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold rounded-xl bg-amber-400 text-[#080A0F] hover:bg-amber-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  {startingOrStopping ? 'Initializing...' : 'Start Trading'}
                </button>
              )
            ) : (
              <button
                type="button"
                disabled={startingOrStopping}
                onClick={() => void stopAutonomousTrading(false)}
                title="Stops new entries only; existing open positions remain managed"
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-xl border border-amber-400/60 bg-amber-400/10 text-amber-300 hover:bg-amber-400/20 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Stop Trading (New Entries Only)
              </button>
            )}

            {/* Separate Confirmed Exit Controls */}
            {(activePositionsList.length > 0 || isRunning) && (
              <>
                {activePositionsList.length > 0 && (
                  <button
                    type="button"
                    disabled={startingOrStopping}
                    onClick={() => setPendingExitAction('close_all')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium rounded-xl border border-red-400/35 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <OctagonX className="w-3.5 h-3.5" />
                    {activePositionsList.length > 1
                      ? `Close All (${activePositionsList.length})`
                      : 'Close All'}
                  </button>
                )}

                <button
                  type="button"
                  disabled={startingOrStopping}
                  onClick={() => setPendingExitAction('emergency')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold rounded-xl bg-red-500 text-white hover:bg-red-400 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <AlertOctagon className="w-3.5 h-3.5" />
                  Emergency Stop
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* ACTIVE & TAKEN TRADES — DIRECT HOME PAGE VISIBILITY */}
      <ActiveTakenTradesSection showPortfolioLink />

      {/* Clean Single Navigation Strip to Separate Features Page */}
      <div className="max-w-3xl mx-auto">
        <button
          type="button"
          onClick={() => setActivePage('features')}
          className="w-full vision-glass vision-square-card rounded-2xl px-5 py-4 flex items-center justify-between gap-4 text-left cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/[0.06] border border-white/12 flex items-center justify-center shrink-0">
              <LayoutGrid className="w-4 h-4 text-amber-300" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">
                Open Features & Autonomous Modules
              </p>
              <p className="text-xs text-white/55 truncate">
                Schedule, AI Activity, Positions, Trade History, Strategies, Backtest, Market Intel,
                Reports, Health & AI Chat
              </p>
            </div>
          </div>
          <ArrowRight className="w-4 h-4 text-white/50 shrink-0" />
        </button>
      </div>
    </div>
  );
}
