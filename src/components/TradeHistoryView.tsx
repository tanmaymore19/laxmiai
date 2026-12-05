import React, { useMemo, useState } from 'react';
import { Filter } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import {
  formatCryptoQty,
  formatInr,
  formatSignedInr,
  formatTimestamp,
} from '../utils/format';

type DateFilter = 'ALL' | 'TODAY' | '7D' | '30D';
type OutcomeFilter = 'ALL' | 'WIN' | 'LOSS';
type DirectionFilter = 'ALL' | 'LONG' | 'SHORT';

function inferExitReason(strategyTag: string, netPnl: number): string {
  const upper = strategyTag.toUpperCase();
  if (upper.includes('EMERGENCY')) return 'Emergency Stop';
  if (upper.includes('CLOSE ALL') || upper.includes('MANUAL')) return 'Manual Close';
  if (netPnl > 0) return 'Target / Trailing Profit Lock';
  if (netPnl < 0) return 'ATR Stop-Loss Exit';
  return 'Breakeven Exit';
}

export function TradeHistoryView() {
  const {
    positions,
    realTradeHistory,
    selectedBroker,
    autoPilot,
    brokerConnected,
  } = useTradingWorkspace();

  const [dateFilter, setDateFilter] = useState<DateFilter>('ALL');
  const [coinFilter, setCoinFilter] = useState<string>('ALL');
  const [brokerFilter, setBrokerFilter] = useState<string>('ALL');
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('ALL');

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;

  const closedPositions = useMemo(
    () => positions.filter((p) => p.status === 'CLOSED'),
    [positions]
  );

  const uniqueCoins = useMemo(() => {
    const set = new Set<string>();
    for (const p of closedPositions) set.add(p.pair);
    return Array.from(set).sort();
  }, [closedPositions]);

  const filteredTrades = useMemo(() => {
    const now = Date.now();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    return closedPositions.filter((p) => {
      const ts = p.updatedAt?.toMillis?.() ?? p.createdAt?.toMillis?.() ?? 0;

      if (dateFilter === 'TODAY' && ts < todayStart.getTime()) return false;
      if (dateFilter === '7D' && ts < now - 7 * 24 * 60 * 60 * 1000) return false;
      if (dateFilter === '30D' && ts < now - 30 * 24 * 60 * 60 * 1000) return false;

      if (coinFilter !== 'ALL' && p.pair !== coinFilter) return false;

      const inferredBroker = p.pair.endsWith('USD') ? 'delta' : 'coindcx';
      if (brokerFilter === 'coindcx' && inferredBroker !== 'coindcx') return false;
      if (brokerFilter === 'delta' && inferredBroker !== 'delta') return false;

      if (directionFilter !== 'ALL') {
        const dir = p.direction === 'SHORT' || p.strategyTag.includes('[SHORT]') ? 'SHORT' : 'LONG';
        if (dir !== directionFilter) return false;
      }

      if (outcomeFilter === 'WIN' && p.netRealizedPnlInr <= 0) return false;
      if (outcomeFilter === 'LOSS' && p.netRealizedPnlInr > 0) return false;

      return true;
    });
  }, [closedPositions, dateFilter, coinFilter, brokerFilter, directionFilter, outcomeFilter]);

  const summary = useMemo(() => {
    let netPnl = 0;
    let totalFees = 0;
    let wins = 0;
    for (const t of filteredTrades) {
      netPnl += t.netRealizedPnlInr;
      totalFees += t.buyFeeGstInr + t.sellFeeGstInr + t.sellTdsInr;
      if (t.netRealizedPnlInr > 0) wins += 1;
    }
    const winRate = filteredTrades.length > 0 ? (wins / filteredTrades.length) * 100 : 0;
    return { netPnl, totalFees, wins, winRate };
  }, [filteredTrades]);

  return (
    <div className="space-y-6">
      {/* Filter Bar & Filtered Summary */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="p-5 border-b border-white/12 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs font-medium text-[#D1D5DB]">
            <Filter className="w-3.5 h-3.5 text-amber-300" />
            <span>Filter Real Trade History</span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <select
              aria-label="Filter by date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as DateFilter)}
              className="vision-input rounded-lg px-3 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
            >
              <option value="ALL">All Dates</option>
              <option value="TODAY">Today</option>
              <option value="7D">Last 7 Days</option>
              <option value="30D">Last 30 Days</option>
            </select>

            <select
              aria-label="Filter by coin"
              value={coinFilter}
              onChange={(e) => setCoinFilter(e.target.value)}
              className="vision-input rounded-lg px-3 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
            >
              <option value="ALL">All Coins</option>
              {uniqueCoins.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by broker"
              value={brokerFilter}
              onChange={(e) => setBrokerFilter(e.target.value)}
              className="vision-input rounded-lg px-3 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
            >
              <option value="ALL">All Brokers</option>
              <option value="coindcx">CoinDCX</option>
              <option value="delta">Delta Exchange</option>
            </select>

            <select
              aria-label="Filter by direction"
              value={directionFilter}
              onChange={(e) => setDirectionFilter(e.target.value as DirectionFilter)}
              className="vision-input rounded-lg px-3 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
            >
              <option value="ALL">All Directions</option>
              <option value="LONG">BUY / LONG</option>
              <option value="SHORT">SELL / SHORT</option>
            </select>

            <select
              aria-label="Filter by outcome"
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value as OutcomeFilter)}
              className="vision-input rounded-lg px-3 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
            >
              <option value="ALL">All Outcomes</option>
              <option value="WIN">Winning Trades</option>
              <option value="LOSS">Losing Trades</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Matching Trades</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">{filteredTrades.length}</p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Filtered Win Rate</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">{summary.winRate.toFixed(1)}%</p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Fees + GST + TDS</p>
            <p className="text-lg font-semibold text-amber-300">{formatInr(summary.totalFees)}</p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Filtered Net P&L</p>
            <p
              className={`text-lg font-semibold ${
                summary.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {formatSignedInr(summary.netPnl)}
            </p>
          </div>
        </div>
      </section>

      {/* Complete Reconciled Closed Trades Table */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Autonomous Closed Trade Ledger
          </h3>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Complete reconciled log with entry, exit, quantity, fees & tax, strategy, exit reason,
            and net realized P&L.
          </p>
        </div>

        {filteredTrades.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No closed autonomous trades match the active filters yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Closed At</th>
                  <th className="py-2.5 px-3 font-medium">Pair</th>
                  <th className="py-2.5 px-3 font-medium">Direction</th>
                  <th className="py-2.5 px-3 font-medium text-right">Entry</th>
                  <th className="py-2.5 px-3 font-medium text-right">Exit</th>
                  <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                  <th className="py-2.5 px-3 font-medium text-right">Fees + Tax</th>
                  <th className="py-2.5 px-3 font-medium">Strategy</th>
                  <th className="py-2.5 px-3 font-medium">Exit Reason</th>
                  <th className="py-2.5 px-4 font-medium text-right">Net P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {filteredTrades.map((t) => {
                  const totalFriction = t.buyFeeGstInr + t.sellFeeGstInr + t.sellTdsInr;
                  const isShort = t.direction === 'SHORT' || t.strategyTag.includes('[SHORT]');
                  return (
                    <tr key={t.id} className="hover:bg-white/[0.045]">
                      <td className="py-2.5 px-4 text-[#9CA3AF] whitespace-nowrap">
                        {formatTimestamp(t.updatedAt ?? t.createdAt)}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-[#F3F4F6] whitespace-nowrap">
                        {t.pair}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold tracking-wide border ${
                            isShort
                              ? 'bg-rose-500/15 text-rose-300 border-rose-400/30'
                              : 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                          }`}
                        >
                          {isShort ? 'SELL / SHORT' : 'BUY / LONG'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                        {formatInr(t.entryPriceInr)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                        {formatInr(t.exitPriceInr)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                        {formatCryptoQty(t.quantity)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                        {formatInr(totalFriction)}
                      </td>
                      <td className="py-2.5 px-3 font-sans text-[#D1D5DB] max-w-[180px] truncate">
                        {t.strategyTag}
                      </td>
                      <td className="py-2.5 px-3 font-sans text-[#9CA3AF] whitespace-nowrap">
                        {inferExitReason(t.strategyTag, t.netRealizedPnlInr)}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-semibold ${
                          t.netRealizedPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {formatSignedInr(t.netRealizedPnlInr)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Raw Exchange Fills from Active Broker */}
      {brokerConnected && realTradeHistory.length > 0 && (
        <section className="vision-glass rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/12">
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Direct Broker Order Fills ({getBrokerDisplayName(activeBroker)})
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Unfiltered exchange fills synced directly from your connected broker API.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Time</th>
                  <th className="py-2.5 px-3 font-medium">Symbol</th>
                  <th className="py-2.5 px-3 font-medium">Side</th>
                  <th className="py-2.5 px-3 font-medium text-right">Quantity</th>
                  <th className="py-2.5 px-3 font-medium text-right">Price</th>
                  <th className="py-2.5 px-4 font-medium text-right">Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {realTradeHistory.slice(0, 30).map((f) => (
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
