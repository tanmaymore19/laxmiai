import React, { useMemo } from 'react';
import { CheckCircle2, ShieldAlert, XCircle } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { evaluateDeterministicRiskGate } from '../engine/riskEngine';
import {
  formatInr,
  formatSignedInr,
} from '../utils/format';

export function AutonomousRiskView() {
  const {
    selectedBroker,
    tickers,
    riskConfig,
    updatingKillSwitch,
    toggleKillSwitch,
    activeSession,
    autoPilot,
  } = useTradingWorkspace();

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;
  const aiRisk = autoPilot?.aiRiskProfile;
  const killSwitchOn = Boolean(riskConfig?.killSwitchActive || autoPilot?.killSwitchActive);

  // Live 6-Gate Deterministic Risk Audit Preview using AI-Calibrated Parameters
  const liveGateAudit = useMemo(() => {
    const sampleTicker = tickers[0];
    const entryPx = sampleTicker?.askInr || sampleTicker?.lastPriceInr || 8_000_000;
    const allocCap = activeSession?.allocatedCapitalInr || 10_000;
    const availCash = activeSession?.availableCashInr ?? allocCap;
    const confirmedNet = activeSession?.confirmedNetPnlInr ?? 0;

    const aiStopPct = aiRisk?.aiDynamicStopLossPct ?? 1.25;
    const aiTargetPct = aiRisk?.aiDynamicTargetPct ?? 2.45;
    const aiPosPct = aiRisk?.aiPositionAllocationPct ?? 85;
    const aiDdPct = aiRisk?.aiMaxDrawdownFloorPct ?? 3.0;

    const isCoinDcx = activeBroker === 'coindcx';
    const feePct = isCoinDcx ? 0.2 : 0.05;
    const tdsPct = isCoinDcx ? 1.0 : 0.0;
    const gstPct = 18.0;
    const feeGstRate = (feePct / 100) * (1 + gstPct / 100);
    const grossOrderInr = Math.min(availCash / (1 + feeGstRate), allocCap * (aiPosPct / 100));

    return evaluateDeterministicRiskGate(
      {
        pair: sampleTicker?.pair || 'BTCINR',
        side: 'BUY',
        leverage: 1,
        grossOrderInr: Math.max(150, grossOrderInr),
        entryPriceInr: entryPx,
        stopLossInr: entryPx * (1 - aiStopPct / 100),
        targetPriceInr: entryPx * (1 + aiTargetPct / 100),
      },
      {
        status: activeSession?.status || 'ACTIVE',
        allocatedCapitalInr: allocCap,
        availableCashInr: Math.max(200, availCash),
        confirmedNetPnlInr: confirmedNet,
      },
      autoPilot?.activePositions?.length ?? (autoPilot?.activePosition ? 1 : 0),
      {
        killSwitchActive: killSwitchOn,
        maxDailyDrawdownPct: aiDdPct,
        maxPositionSizePct: aiPosPct,
        maxOpenPositions: 0,
        feePct,
        slippagePct: 0.08,
        tdsPct,
        gstPct,
      }
    );
  }, [
    tickers,
    activeSession,
    aiRisk,
    activeBroker,
    autoPilot?.activePositions,
    autoPilot?.activePosition,
    killSwitchOn,
  ]);

  return (
    <div className="space-y-6">
      {/* Section 1: AI-Dependent Dynamic Risk Factor Profile */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#F3F4F6]">
              AI-Managed Dynamic Risk Factor ({getBrokerDisplayName(activeBroker)})
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              You never need to tune stop-losses or sizing manually. AI continuously adapts risk
              parameters to live 15m ATR market volatility.
            </p>
          </div>
          <span className="text-xs font-mono font-semibold text-amber-300 whitespace-nowrap">
            Band: {aiRisk?.riskBand || 'MODERATE'}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">AI Risk Score</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">
              {aiRisk ? `${aiRisk.aiRiskScore.toFixed(1)} / 10` : '3.8 / 10'}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">1 = Calm · 10 = Halt</p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">15m Market ATR</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">
              {aiRisk ? `${aiRisk.marketAtrPct.toFixed(2)}%` : '0.85%'}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Real candle turbulence</p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">AI Position Cap</p>
            <p className="text-lg font-semibold text-amber-300">
              {aiRisk?.aiPositionAllocationPct ?? 85}%
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Auto-scaled capital</p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">AI ATR Stop-Loss</p>
            <p className="text-lg font-semibold text-red-400">
              -{aiRisk?.aiDynamicStopLossPct ?? 1.25}%
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">1.65x ATR calibrated</p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">AI Net Target Floor</p>
            <p className="text-lg font-semibold text-emerald-400">
              +{aiRisk?.aiDynamicTargetPct ?? 2.45}%
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">≥1.8R & clears tax</p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Drawdown Shield</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">
              -{aiRisk?.aiMaxDrawdownFloorPct ?? 3.0}%
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Auto circuit-breaker</p>
          </div>
        </div>

        {aiRisk?.explanation && (
          <div className="px-6 py-3.5 border-t border-white/12 bg-white/[0.03] text-xs text-[#9CA3AF]">
            {aiRisk.explanation}
          </div>
        )}
      </section>

      {/* Section 2: 6-Gate Deterministic Pre-Trade Verification */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              6-Gate Deterministic Pre-Trade Verification
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Every AI signal must clear all 6 hard mathematical invariants before any real broker
              order is transmitted.
            </p>
          </div>
          <span className="text-xs font-mono text-[#9CA3AF] tabular-nums">
            Break-Even Hurdle: +{liveGateAudit.minimumBreakEvenMovePct.toFixed(2)}% · Projected
            Target Net: {formatSignedInr(liveGateAudit.projectedNetAtTargetInr)}
          </span>
        </div>

        <div className="divide-y divide-white/10 text-xs">
          {liveGateAudit.checks.map((chk) => (
            <div
              key={chk.code}
              className="px-6 py-3.5 flex items-start sm:items-center justify-between gap-4 hover:bg-white/[0.045]"
            >
              <div className="flex items-start gap-2.5">
                {chk.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5 sm:mt-0" />
                )}
                <div>
                  <p className="font-semibold text-[#F3F4F6]">{chk.label}</p>
                  <p className="text-[#9CA3AF] mt-0.5">{chk.detail}</p>
                </div>
              </div>
              <span
                className={`font-mono font-semibold whitespace-nowrap shrink-0 ${
                  chk.passed ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {chk.passed ? 'PASS' : 'BLOCKED'}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Section 3: Emergency Global Kill Switch */}
      <section className="vision-glass rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldAlert
              className={`w-4 h-4 shrink-0 ${
                killSwitchOn ? 'text-red-400' : 'text-[#9CA3AF]'
              }`}
            />
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Emergency Global Kill Switch
            </h3>
          </div>
          <p className="text-xs text-[#9CA3AF]">
            {killSwitchOn
              ? 'ENGAGED — All autonomous order routing is locked across CoinDCX and Delta Exchange until you disarm.'
              : 'Standby — Engage at any moment to immediately halt all autonomous order placement.'}
          </p>
          {activeSession && (
            <p className="text-xs font-mono text-[#9CA3AF] tabular-nums">
              Active Session Capital: {formatInr(activeSession.allocatedCapitalInr, 0)} · Available
              Cash: {formatInr(activeSession.availableCashInr)}
            </p>
          )}
        </div>

        <button
          type="button"
          disabled={updatingKillSwitch}
          onClick={() => void toggleKillSwitch(!killSwitchOn)}
          className={`px-5 py-2.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
            killSwitchOn
              ? 'bg-[#16A34A] text-[#0B0D10] hover:opacity-90'
              : 'bg-red-500 text-[#F3F4F6] hover:opacity-90'
          }`}
        >
          {updatingKillSwitch
            ? 'Updating...'
            : killSwitchOn
              ? 'Disarm Kill Switch'
              : 'Engage Emergency Kill Switch'}
        </button>
      </section>
    </div>
  );
}
