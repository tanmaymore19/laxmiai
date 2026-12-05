import React, { useMemo, useState } from 'react';
import { CalendarClock, Check, Pencil, ShieldCheck, X } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { ExecutionMode } from '../engine/riskEngine';
import { BrokerProvider, ScheduledInvestmentDoc } from '../types/trading';
import { formatInr } from '../utils/format';

function toIstDateTimeLocalInput(epochMs: number): string {
  // Format a timestamp into YYYY-MM-DDTHH:mm in Asia/Kolkata (UTC+05:30)
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const shifted = new Date(epochMs + istOffsetMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(
    shifted.getUTCDate()
  )}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

function parseIstDateTimeLocal(value: string): number {
  if (!value) return Number.NaN;
  return Date.parse(`${value}:00+05:30`);
}

function formatIstDisplay(epochMs: number): string {
  return (
    new Date(epochMs).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }) + ' IST'
  );
}

const BROKER_OPTIONS: { id: BrokerProvider; label: string }[] = [
  { id: 'coindcx', label: 'CoinDCX Spot' },
  { id: 'delta_india', label: 'Delta Exchange India' },
];

const MODE_OPTIONS: { id: ExecutionMode; label: string }[] = [
  { id: 'AI_AUTO', label: 'AI Auto Blend' },
  { id: 'INSTITUTIONAL_ONLY', label: 'Institutional Strategies' },
  { id: 'LAXMIAI_QUANT', label: 'LaxmiAI 5-Factor Quant' },
  { id: 'CAPITAL_SHIELD', label: 'Capital Shield' },
];

export function FutureScheduleModalView() {
  const {
    selectedBroker,
    executionMode,
    brokerConnected,
    inrWalletBalance,
    scheduledInvestments,
    schedulingInvestment,
    scheduleFutureInvestment,
    editScheduledInvestment,
    cancelScheduledInvestment,
    actionError,
  } = useTradingWorkspace();

  const [investmentInr, setInvestmentInr] = useState<string>('1000');
  const [profitTargetInr, setProfitTargetInr] = useState<string>('100');
  const [broker, setBroker] = useState<BrokerProvider>(selectedBroker);
  const [mode, setMode] = useState<ExecutionMode>(executionMode);
  const [dateTimeIst, setDateTimeIst] = useState<string>(() =>
    toIstDateTimeLocalInput(Date.now() + 60 * 60 * 1000)
  );
  const [note, setNote] = useState('');

  // Inline Edit State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState<string>('');
  const [editTarget, setEditTarget] = useState<string>('');
  const [editBroker, setEditBroker] = useState<BrokerProvider>('coindcx');
  const [editMode, setEditMode] = useState<ExecutionMode>('AI_AUTO');
  const [editDateTimeIst, setEditDateTimeIst] = useState<string>('');
  const [editNote, setEditNote] = useState<string>('');
  const [localError, setLocalError] = useState<string | null>(null);

  const pendingCount = useMemo(
    () => scheduledInvestments.filter((s) => s.status === 'PENDING').length,
    [scheduledInvestments]
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const amt = Number(investmentInr);
    const tgt = Number(profitTargetInr);
    const parsedMs = parseIstDateTimeLocal(dateTimeIst);

    if (!Number.isFinite(amt) || amt <= 0) {
      setLocalError('Investment amount must be greater than ₹0.');
      return;
    }
    if (!Number.isFinite(tgt) || tgt <= 0) {
      setLocalError('Profit target must be greater than ₹0.');
      return;
    }
    if (Number.isNaN(parsedMs) || parsedMs < Date.now() + 60_000) {
      setLocalError('Please choose a future IST date & time at least 1 minute ahead.');
      return;
    }

    await scheduleFutureInvestment({
      extraAmountInr: amt,
      profitTargetInr: tgt,
      broker,
      scheduledForMs: parsedMs,
      scheduledDateLabel: formatIstDisplay(parsedMs),
      executionMode: mode,
      note: note.trim() || `${getBrokerDisplayName(broker)} scheduled session`,
    });
    setNote('');
  };

  const beginEdit = (item: ScheduledInvestmentDoc) => {
    setLocalError(null);
    setEditingId(item.id);
    setEditAmount(String(item.extraAmountInr));
    setEditTarget(String(item.profitTargetInr ?? Math.max(10, Math.round(item.extraAmountInr * 0.05))));
    setEditBroker(item.broker ?? selectedBroker);
    setEditMode(item.executionMode);
    setEditDateTimeIst(toIstDateTimeLocalInput(item.scheduledForMs));
    setEditNote(item.note);
  };

  const saveEdit = async (scheduleId: string) => {
    setLocalError(null);
    const amt = Number(editAmount);
    const tgt = Number(editTarget);
    const parsedMs = parseIstDateTimeLocal(editDateTimeIst);

    if (!Number.isFinite(amt) || amt <= 0) {
      setLocalError('Edited investment amount must be greater than ₹0.');
      return;
    }
    if (!Number.isFinite(tgt) || tgt <= 0) {
      setLocalError('Edited profit target must be greater than ₹0.');
      return;
    }
    if (Number.isNaN(parsedMs) || parsedMs < Date.now() + 60_000) {
      setLocalError('Scheduled IST date & time must be in the future.');
      return;
    }

    await editScheduledInvestment(scheduleId, {
      extraAmountInr: amt,
      profitTargetInr: tgt,
      broker: editBroker,
      scheduledForMs: parsedMs,
      scheduledDateLabel: formatIstDisplay(parsedMs),
      executionMode: editMode,
      note: editNote.trim() || `${getBrokerDisplayName(editBroker)} scheduled session`,
    });
    setEditingId(null);
  };

  return (
    <div className="space-y-6">
      {/* Create Schedule Form */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6] flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-amber-300" />
              Schedule Autonomous Trading Session (Asia/Kolkata IST)
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Enter any investment amount and profit target. When the IST time arrives, LaxmiAI runs
              pre-flight broker balance, API health, and risk safety checks automatically.
            </p>
          </div>
          <span className="text-xs font-mono text-[#9CA3AF] tabular-nums">
            Live Free Wallet: {brokerConnected ? formatInr(inrWalletBalance) : 'Not Connected'}
          </span>
        </div>

        <form onSubmit={(e) => void handleCreate(e)} className="p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="sched-dt" className="block text-xs font-medium text-[#D1D5DB]">
                Date & Time (Asia/Kolkata IST)
              </label>
              <input
                id="sched-dt"
                type="datetime-local"
                value={dateTimeIst}
                onChange={(e) => setDateTimeIst(e.target.value)}
                className="w-full vision-input rounded-lg px-3 py-2 text-xs font-mono text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sched-amt" className="block text-xs font-medium text-[#D1D5DB]">
                Investment Amount (₹ INR)
              </label>
              <input
                id="sched-amt"
                type="number"
                min={1}
                step="any"
                value={investmentInr}
                onChange={(e) => setInvestmentInr(e.target.value)}
                placeholder="Any amount > ₹0"
                className="w-full vision-input rounded-lg px-3 py-2 text-xs font-mono text-[#F3F4F6] tabular-nums focus:outline-none focus:border-amber-400/60"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sched-tgt" className="block text-xs font-medium text-[#D1D5DB]">
                Desired Net Profit Target (₹ INR)
              </label>
              <input
                id="sched-tgt"
                type="number"
                min={1}
                step="any"
                value={profitTargetInr}
                onChange={(e) => setProfitTargetInr(e.target.value)}
                placeholder="Any profit > ₹0"
                className="w-full vision-input rounded-lg px-3 py-2 text-xs font-mono text-amber-300 tabular-nums focus:outline-none focus:border-amber-400/60"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sched-broker" className="block text-xs font-medium text-[#D1D5DB]">
                Target Broker
              </label>
              <select
                id="sched-broker"
                value={broker}
                onChange={(e) => setBroker(e.target.value as BrokerProvider)}
                className="w-full vision-input rounded-lg px-3 py-2 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
              >
                {BROKER_OPTIONS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div className="space-y-1.5">
              <label htmlFor="sched-mode" className="block text-xs font-medium text-[#D1D5DB]">
                AI Strategy Mode
              </label>
              <select
                id="sched-mode"
                value={mode}
                onChange={(e) => setMode(e.target.value as ExecutionMode)}
                className="w-full vision-input rounded-lg px-3 py-2 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
              >
                {MODE_OPTIONS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sched-note" className="block text-xs font-medium text-[#D1D5DB]">
                Session Label / Note (Optional)
              </label>
              <input
                id="sched-note"
                type="text"
                maxLength={100}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Morning breakout session or salary top-up"
                className="w-full vision-input rounded-lg px-3 py-2 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:outline-none focus:border-amber-400/60"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={schedulingInvestment}
                className="w-full sm:w-auto px-5 py-2.5 text-xs font-semibold rounded-lg bg-amber-400 text-[#0B0D10] hover:bg-amber-300 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {schedulingInvestment ? 'Saving Schedule...' : 'Schedule Trading Session'}
              </button>
            </div>
          </div>

          {(localError || actionError) && (
            <p role="alert" className="text-xs text-red-400">
              {localError || actionError}
            </p>
          )}

          <div className="pt-3 border-t border-white/12 flex items-center gap-2 text-xs text-[#9CA3AF]">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              Pre-flight safety check: Before executing at the scheduled IST time, LaxmiAI verifies
              real broker connection, available balance, and zero open-position broker conflict.
            </span>
          </div>
        </form>
      </section>

      {/* Scheduled Sessions List with Edit & Cancel */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Scheduled Sessions ({pendingCount} Pending · {scheduledInvestments.length} Total)
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Edit or cancel any pending future session before its IST trigger time.
            </p>
          </div>
        </div>

        {scheduledInvestments.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No future trading sessions scheduled yet. Use the form above to queue an autonomous
            session by Date & Time (IST).
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            {scheduledInvestments.map((item) => {
              const isEditing = editingId === item.id;
              return (
                <div key={item.id} className="p-4 sm:px-6 hover:bg-white/[0.045] transition-colors">
                  {isEditing ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                        <input
                          type="datetime-local"
                          value={editDateTimeIst}
                          onChange={(e) => setEditDateTimeIst(e.target.value)}
                          className="vision-input rounded-lg px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
                        />
                        <input
                          type="number"
                          min={1}
                          step="any"
                          value={editAmount}
                          onChange={(e) => setEditAmount(e.target.value)}
                          placeholder="Amount ₹"
                          className="vision-input rounded-lg px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] tabular-nums focus:outline-none focus:border-amber-400/60"
                        />
                        <input
                          type="number"
                          min={1}
                          step="any"
                          value={editTarget}
                          onChange={(e) => setEditTarget(e.target.value)}
                          placeholder="Profit Target ₹"
                          className="vision-input rounded-lg px-2.5 py-1.5 text-xs font-mono text-amber-300 tabular-nums focus:outline-none focus:border-amber-400/60"
                        />
                        <select
                          value={editBroker}
                          onChange={(e) => setEditBroker(e.target.value as BrokerProvider)}
                          className="vision-input rounded-lg px-2.5 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
                        >
                          {BROKER_OPTIONS.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.label}
                            </option>
                          ))}
                        </select>
                        <select
                          value={editMode}
                          onChange={(e) => setEditMode(e.target.value as ExecutionMode)}
                          className="vision-input rounded-lg px-2.5 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
                        >
                          {MODE_OPTIONS.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <input
                          type="text"
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          maxLength={100}
                          className="flex-1 min-w-[200px] vision-input rounded-lg px-2.5 py-1.5 text-xs text-[#F3F4F6] focus:outline-none focus:border-amber-400/60"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="px-3 py-1.5 text-xs rounded-lg border border-white/12 text-[#9CA3AF] hover:text-[#F3F4F6] whitespace-nowrap cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={schedulingInvestment}
                            onClick={() => void saveEdit(item.id)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-400 text-[#0B0D10] hover:bg-amber-300 whitespace-nowrap cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Save Changes
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                          <span className="font-semibold text-[#F3F4F6]">
                            Capital {formatInr(item.extraAmountInr)}
                          </span>
                          {typeof item.profitTargetInr === 'number' && (
                            <>
                              <span className="text-[#9CA3AF]">·</span>
                              <span className="font-semibold text-amber-300">
                                Target {formatInr(item.profitTargetInr)}
                              </span>
                            </>
                          )}
                          <span className="text-[#9CA3AF]">·</span>
                          <span className="font-sans text-[#D1D5DB]">
                            {item.broker ? getBrokerDisplayName(item.broker) : 'Active Broker'}
                          </span>
                          <span className="text-[#9CA3AF]">·</span>
                          <span
                            className={`font-semibold ${
                              item.status === 'APPLIED'
                                ? 'text-emerald-400'
                                : item.status === 'CANCELLED'
                                  ? 'text-red-400'
                                  : 'text-amber-300'
                            }`}
                          >
                            {item.status}
                          </span>
                        </div>
                        <p className="text-[#9CA3AF]">
                          Trigger: <span className="text-[#D1D5DB]">{item.scheduledDateLabel}</span> ·
                          Mode: {item.executionMode} · {item.note}
                        </p>
                      </div>

                      {item.status === 'PENDING' && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => beginEdit(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/12 text-[#D1D5DB] hover:text-[#F3F4F6] hover:border-amber-400/60 whitespace-nowrap cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void cancelScheduledInvestment(item.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/12 text-red-400 hover:border-red-400/45 whitespace-nowrap cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
