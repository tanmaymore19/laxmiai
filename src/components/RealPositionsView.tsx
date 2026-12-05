import React, { useMemo, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { calculateNetTradeBreakdown } from '../engine/riskEngine';
import {
  formatCryptoQty,
  formatInr,
  formatSignedInr,
  formatTimestamp,
} from '../utils/format';
import { ActiveTakenTradesSection } from './ActiveTakenTradesSection';

export function RealPositionsView() {
  const {
    setOpenModal,
    selectedBroker,
    brokerConnected,
    inrWalletBalance,
    connectingBroker,
    refreshBrokerData,
    activeSession,
    positions,
    realTradeHistory,
    autoPilot,
    startingOrStopping,
    closeAllPositions,
  } = useTradingWorkspace();

  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [confirmCloseAll, setConfirmCloseAll] = useState(false);

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;
  const activePositionsList = useMemo(
    () =>
      autoPilot?.activePositions?.length
        ? autoPilot.activePositions
        : autoPilot?.activePosition
          ? [autoPilot.activePosition]
          : [],
    [autoPilot?.activePositions, autoPilot?.activePosition]
  );

  const livePositionPnls = useMemo(() => {
    const map = new Map<string, { liveBid: number; unrealizedNetInr: number }>();
    for (const pos of activePositionsList) {
      const isShort = pos.direction === 'SHORT' || pos.strategyUsed?.includes('[SHORT]');
      const liveMark =
        autoPilot?.livePositionBidsInr?.[pos.pair] ??
        (pos.positionId === autoPilot?.activePosition?.positionId
          ? autoPilot?.livePositionBidInr
          : null) ??
        pos.entryPriceInr;
      const isCoinDcxSpot = pos.broker === 'coindcx' && pos.marketType !== 'FUTURES' && !isShort;
      const preview = calculateNetTradeBreakdown({
        quantity: pos.quantity,
        entryPriceInr: pos.entryPriceInr,
        exitPriceInr: liveMark,
        feePct: isCoinDcxSpot ? 0.2 : 0.05,
        slippagePct: 0,
        tdsPct: isCoinDcxSpot ? 1.0 : 0.0,
        gstPct: 18.0,
        direction: isShort ? 'SHORT' : 'LONG',
      });
      map.set(pos.positionId, {
        liveBid: liveMark,
        unrealizedNetInr: preview.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr),
      });
    }
    return map;
  }, [
    activePositionsList,
    autoPilot?.activePosition?.positionId,
    autoPilot?.livePositionBidsInr,
    autoPilot?.livePositionBidInr,
  ]);

  const liveUnrealizedNetInr = useMemo(() => {
    let total = 0;
    for (const entry of livePositionPnls.values()) {
      total += entry.unrealizedNetInr;
    }
    return total;
  }, [livePositionPnls]);

  const authorizedCapitalInr = autoPilot?.investmentInr || activeSession?.allocatedCapitalInr || 0;
  const investedCapitalInr = useMemo(
    () => activePositionsList.reduce((acc, p) => acc + p.grossBuyInr, 0),
    [activePositionsList]
  );
  const remainingAuthorizedInr = Math.max(0, authorizedCapitalInr - investedCapitalInr);

  const filteredPositions = useMemo(() => {
    const sessionScoped = activeSession
      ? positions.filter((p) => p.sessionId === activeSession.id)
      : [];
    if (statusFilter === 'ALL') return sessionScoped;
    return sessionScoped.filter((p) => p.status === statusFilter);
  }, [activeSession, positions, statusFilter]);

  const handleConfirmedCloseAll = async () => {
    setConfirmCloseAll(false);
    await closeAllPositions();
  };

  return (
    <div className="space-y-6">
      {/* Portfolio Capital Summary Strip */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Live Broker Free Balance</p>
            <p className="text-lg font-semibold text-emerald-400">
              {brokerConnected ? formatInr(inrWalletBalance) : '—'}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">
              {brokerConnected ? getBrokerDisplayName(activeBroker) : 'Connect broker to sync'}
            </p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Invested in Active Trade</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">{formatInr(investedCapitalInr)}</p>
            <p className="text-xs font-sans text-[#9CA3AF]">
              Authorized cap: {formatInr(authorizedCapitalInr, 0)}
            </p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Remaining Session Capital</p>
            <p className="text-lg font-semibold text-amber-300">
              {formatInr(remainingAuthorizedInr)}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Never exceeds user cap</p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Live Unrealized P&L</p>
            <p
              className={`text-lg font-semibold ${
                liveUnrealizedNetInr >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {formatSignedInr(liveUnrealizedNetInr)}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Net after estimated exit fees</p>
          </div>
        </div>
      </section>

      {/* Unified Active & Taken Trades Feed (Synced with Home Page) */}
      <ActiveTakenTradesSection title="Active & Taken Trades (Live Synced)" />

      {/* Section 1: Currently Active AI-Managed Positions (Multi-Trade Capable) */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#F3F4F6]">
              Active AI-Managed Positions
              {activePositionsList.length > 0 ? ` (${activePositionsList.length})` : ''}
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Real-time tracking of simultaneous autonomous trades with dynamic ATR stop-loss,
              trailing profit-lock, and autonomous early-exit monitoring.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {brokerConnected && (
              <button
                type="button"
                disabled={connectingBroker}
                onClick={() => void refreshBrokerData()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/12 text-[#F3F4F6] hover:bg-white/[0.045] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${connectingBroker ? 'animate-spin' : ''}`} />
                Refresh Broker Data
              </button>
            )}
          </div>
        </div>

        {activePositionsList.length === 0 ? (
          <div className="p-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#9CA3AF]">
            <span>
              No AI-opened trade is currently active. When quantitative 15m indicators pass the
              confluence threshold, active positions appear here automatically.
            </span>
            {!brokerConnected && (
              <button
                type="button"
                onClick={() => setOpenModal('broker')}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-400 text-[#0B0D10] hover:bg-amber-300 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Add Broker Account
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            {activePositionsList.map((activePos) => {
              const isShort =
                activePos.direction === 'SHORT' || activePos.strategyUsed?.includes('[SHORT]');
              const liveStats = livePositionPnls.get(activePos.positionId);
              const liveBid = liveStats?.liveBid ?? activePos.entryPriceInr;
              const posUnrealizedNet = liveStats?.unrealizedNetInr ?? 0;

              return (
                <div key={activePos.positionId} className="divide-y divide-white/10">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
                    <div className="p-4 space-y-1">
                      <p className="text-xs font-sans text-[#9CA3AF]">Instrument</p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-sm font-semibold text-[#F3F4F6]">{activePos.pair}</p>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wide border ${
                            isShort
                              ? 'bg-rose-500/15 text-rose-300 border-rose-400/30'
                              : 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                          }`}
                        >
                          {isShort ? 'SELL / SHORT' : 'BUY / LONG'}
                        </span>
                      </div>
                      <p className="text-xs font-sans text-[#9CA3AF]">
                        Qty {formatCryptoQty(activePos.quantity)}
                      </p>
                    </div>
                    <div className="p-4 space-y-1">
                      <p className="text-xs font-sans text-[#9CA3AF]">Entry Price</p>
                      <p className="text-sm font-semibold text-[#F3F4F6]">
                        {formatInr(activePos.entryPriceInr)}
                      </p>
                      <p className="text-xs text-[#9CA3AF]">
                        Gross {formatInr(activePos.grossBuyInr, 0)}
                      </p>
                    </div>
                    <div className="p-4 space-y-1">
                      <p className="text-xs font-sans text-[#9CA3AF]">
                        {isShort ? 'Live Ask Price' : 'Live Bid Price'}
                      </p>
                      <p className="text-sm font-semibold text-amber-300">{formatInr(liveBid)}</p>
                      <p className="text-xs font-sans text-[#9CA3AF]">
                        Confluence {activePos.confluenceScore}/100
                      </p>
                    </div>
                    <div className="p-4 space-y-1">
                      <p className="text-xs font-sans text-[#9CA3AF]">
                        {activePos.trailingStopActive ? 'Trailing Stop-Loss' : 'ATR Stop-Loss'}
                      </p>
                      <p className="text-sm font-semibold text-red-400">
                        {formatInr(activePos.stopLossInr)}
                      </p>
                      <p className="text-xs font-sans text-[#9CA3AF]">
                        {activePos.trailingStopActive
                          ? 'Profit lock ratcheted'
                          : isShort
                            ? 'Above-entry stop'
                            : 'Hard downside exit'}
                      </p>
                    </div>
                    <div className="p-4 space-y-1">
                      <p className="text-xs font-sans text-[#9CA3AF]">Take-Profit Target</p>
                      <p className="text-sm font-semibold text-emerald-400">
                        {formatInr(activePos.targetPriceInr)}
                      </p>
                      <p className="text-xs font-sans text-[#9CA3AF]">AI can lock earlier</p>
                    </div>
                    <div className="p-4 space-y-1">
                      <p className="text-xs font-sans text-[#9CA3AF]">Est. Net P&L Now</p>
                      <p
                        className={`text-sm font-semibold ${
                          posUnrealizedNet >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {formatSignedInr(posUnrealizedNet)}
                      </p>
                      <p className="text-xs font-sans text-[#9CA3AF] truncate">
                        {activePos.strategyUsed}
                      </p>
                    </div>
                  </div>
                  <div className="px-6 py-2.5 bg-white/[0.02] text-xs text-[#9CA3AF] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Strategy: <strong className="text-[#F3F4F6]">{activePos.strategyUsed}</strong>{' '}
                      · Broker Order ID:{' '}
                      <code className="font-mono text-[#D1D5DB]">{activePos.brokerOrderId}</code>
                    </span>
                  </div>
                </div>
              );
            })}

            <div className="px-6 py-3.5 bg-white/[0.03] flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-[#9CA3AF]">
                Total Open AI Trades:{' '}
                <strong className="text-[#F3F4F6]">{activePositionsList.length}</strong> · Combined
                Unrealized Net:{' '}
                <strong
                  className={liveUnrealizedNetInr >= 0 ? 'text-emerald-400' : 'text-red-400'}
                >
                  {formatSignedInr(liveUnrealizedNetInr)}
                </strong>
              </span>

              {confirmCloseAll ? (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-red-400 inline-flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Confirm market exit of all {activePositionsList.length} open{' '}
                    {activePositionsList.length === 1 ? 'position' : 'positions'}?
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmCloseAll(false)}
                    className="px-3 py-1.5 rounded-lg border border-white/12 text-[#9CA3AF] hover:text-[#F3F4F6] whitespace-nowrap cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={startingOrStopping}
                    onClick={() => void handleConfirmedCloseAll()}
                    className="px-3.5 py-1.5 font-semibold rounded-lg bg-red-500 text-[#F3F4F6] hover:opacity-90 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {startingOrStopping ? 'Closing...' : 'Yes, Close All Now'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={startingOrStopping}
                  onClick={() => setConfirmCloseAll(true)}
                  className="px-4 py-2 text-xs font-semibold rounded-lg border border-red-400/45 text-red-400 hover:bg-red-500 hover:text-[#F3F4F6] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Close All Positions ({activePositionsList.length})
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Section 2: Real Exchange Open Positions & Wallet Holdings */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <section className="vision-glass rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/12">
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Real Open Positions on {getBrokerDisplayName(activeBroker)}
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Fetched directly from your authenticated broker account API.
            </p>
          </div>

          {!brokerConnected ? (
            <div className="p-6 text-xs text-[#9CA3AF]">
              Verify your CoinDCX or Delta Exchange API keys to view open exchange positions.
            </div>
          ) : (autoPilot?.brokerOpenPositions?.length ?? 0) === 0 ? (
            <div className="p-6 text-xs text-[#9CA3AF]">
              0 open margin/contract positions currently held on {getBrokerDisplayName(activeBroker)}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                    <th className="py-2.5 px-4 font-medium">Symbol</th>
                    <th className="py-2.5 px-3 font-medium">Side</th>
                    <th className="py-2.5 px-3 font-medium text-right">Size</th>
                    <th className="py-2.5 px-3 font-medium text-right">Entry</th>
                    <th className="py-2.5 px-4 font-medium text-right">Unrealized P&L (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                  {autoPilot?.brokerOpenPositions.map((pos) => (
                    <tr key={pos.id} className="hover:bg-white/[0.045]">
                      <td className="py-2.5 px-4 font-semibold text-[#F3F4F6]">{pos.symbol}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold border whitespace-nowrap ${
                            pos.side === 'LONG'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                              : 'bg-rose-500/15 text-rose-300 border-rose-400/30'
                          }`}
                        >
                          {pos.side === 'LONG' ? 'BUY / LONG' : 'SELL / SHORT'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#D1D5DB]">{pos.size}</td>
                      <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                        {pos.quoteCurrency === 'USD'
                          ? `$${pos.entryPrice.toFixed(2)}`
                          : formatInr(pos.entryPrice)}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-semibold ${
                          pos.unrealizedPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {formatSignedInr(pos.unrealizedPnlInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="vision-glass rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/12">
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Real Wallet Asset Holdings ({getBrokerDisplayName(activeBroker)})
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Non-zero balances synced directly from your real broker wallet.
            </p>
          </div>

          {!brokerConnected ? (
            <div className="p-6 text-xs text-[#9CA3AF]">
              Verify your CoinDCX or Delta Exchange API keys to view real wallet holdings.
            </div>
          ) : (autoPilot?.holdings?.length ?? 0) === 0 ? (
            <div className="p-6 text-xs text-[#9CA3AF]">
              Connected wallet currently has ₹0.00 across assets. Deposit funds in your broker app
              and click Refresh.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                    <th className="py-2.5 px-4 font-medium">Asset</th>
                    <th className="py-2.5 px-3 font-medium text-right">Available</th>
                    <th className="py-2.5 px-3 font-medium text-right">Locked</th>
                    <th className="py-2.5 px-4 font-medium text-right">Est. Value (₹ INR)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                  {autoPilot?.holdings.map((h) => (
                    <tr key={h.currency} className="hover:bg-white/[0.045]">
                      <td className="py-2.5 px-4 font-semibold text-[#F3F4F6]">{h.currency}</td>
                      <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                        {formatCryptoQty(h.available)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                        {formatCryptoQty(h.locked)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-semibold text-[#F3F4F6]">
                        {formatInr(h.estValueInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Section 3: Reconciled Autonomous Session Positions */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Current Session Position Ledger
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Strictly isolated to your current trading session (previous sessions are archived in
              Trade History).
            </p>
          </div>

          <div className="inline-flex items-center gap-1 p-1 vision-input rounded-lg">
            {(['ALL', 'OPEN', 'CLOSED'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  statusFilter === tab
                    ? 'bg-white/[0.11] text-[#F3F4F6]'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                {tab === 'ALL' ? 'All Positions' : tab === 'OPEN' ? 'Open' : 'Closed'}
              </button>
            ))}
          </div>
        </div>

        {filteredPositions.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No positions matching &ldquo;{statusFilter}&rdquo; yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Time</th>
                  <th className="py-2.5 px-3 font-medium">Pair</th>
                  <th className="py-2.5 px-3 font-medium">Strategy & Order</th>
                  <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                  <th className="py-2.5 px-3 font-medium text-right">Entry (₹)</th>
                  <th className="py-2.5 px-3 font-medium text-right">Exit / Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Net Realized P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {filteredPositions.map((pos) => {
                  const isShort = pos.direction === 'SHORT' || pos.strategyTag.includes('[SHORT]');
                  return (
                  <tr key={pos.id} className="hover:bg-white/[0.045]">
                    <td className="py-2.5 px-4 text-[#9CA3AF] whitespace-nowrap">
                      {formatTimestamp(pos.createdAt)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="font-semibold text-[#F3F4F6]">{pos.pair}</div>
                      <span
                        className={`inline-flex items-center mt-0.5 px-1.5 py-0.5 rounded text-[9px] font-semibold border ${
                          isShort
                            ? 'bg-rose-500/15 text-rose-300 border-rose-400/30'
                            : 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                        }`}
                      >
                        {isShort ? 'SELL / SHORT' : 'BUY / LONG'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-sans text-[#D1D5DB] max-w-[220px] truncate">
                      {pos.strategyTag}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                      {formatCryptoQty(pos.quantity)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                      {formatInr(pos.entryPriceInr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                      {pos.status === 'CLOSED'
                        ? formatInr(pos.exitPriceInr)
                        : `OPEN (SL ${formatInr(pos.stopLossInr, 0)})`}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-semibold ${
                        pos.status !== 'CLOSED'
                          ? 'text-amber-300'
                          : pos.netRealizedPnlInr >= 0
                            ? 'text-emerald-400'
                            : 'text-red-400'
                      }`}
                    >
                      {pos.status === 'CLOSED'
                        ? formatSignedInr(pos.netRealizedPnlInr)
                        : 'ACTIVE'}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 4: Raw Broker Executed Order Fills */}
      {brokerConnected && realTradeHistory.length > 0 && (
        <section className="vision-glass rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/12">
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Recent Real Order Fills from {getBrokerDisplayName(activeBroker)}
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Direct trade fill history returned by your connected broker account.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Executed Time</th>
                  <th className="py-2.5 px-3 font-medium">Symbol</th>
                  <th className="py-2.5 px-3 font-medium">Side</th>
                  <th className="py-2.5 px-3 font-medium text-right">Quantity</th>
                  <th className="py-2.5 px-3 font-medium text-right">Fill Price</th>
                  <th className="py-2.5 px-4 font-medium text-right">Exchange Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {realTradeHistory.slice(0, 20).map((f) => (
                  <tr key={f.id} className="hover:bg-white/[0.045]">
                    <td className="py-2.5 px-4 text-[#9CA3AF] whitespace-nowrap">
                      {new Date(f.timestamp).toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-[#F3F4F6]">{f.symbol}</td>
                    <td
                      className={`py-2.5 px-3 font-semibold uppercase ${
                        f.side === 'buy' ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {f.side}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                      {formatCryptoQty(f.quantity)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#F3F4F6]">
                      {f.quoteCurrency === 'USD' ? `$${f.price.toFixed(2)}` : formatInr(f.price)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-[#9CA3AF]">
                      {f.feeAmount.toFixed(4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
