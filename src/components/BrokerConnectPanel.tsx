import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { BrokerProvider } from '../types/trading';
import { formatInr } from '../utils/format';

const BROKER_OPTIONS: {
  id: BrokerProvider;
  label: string;
  shortLabel: string;
  endpointHost: string;
  endpointNote: string;
  markets: string;
  stepHint: string;
}[] = [
  {
    id: 'coindcx',
    label: 'CoinDCX',
    shortLabel: 'CoinDCX',
    endpointHost: 'api.coindcx.com',
    endpointNote: 'Indian Crypto Exchange · INR Spot (1% TDS, 0.20% Fee)',
    markets: 'Spot (INR)',
    stepHint:
      'CoinDCX Web/App → Profile → API Dashboard → Create API Key (Enable Read & Spot Trade, keep Withdrawals disabled, whitelist the Static IPv4 shown above).',
  },
  {
    id: 'delta_india',
    label: 'Delta Exchange India',
    shortLabel: 'Delta India',
    endpointHost: 'api.india.delta.exchange',
    endpointNote: 'Official Delta India Production · INR Settled (0% TDS, 0.05% Fee)',
    markets: 'Perpetual Futures · Options',
    stepHint:
      'india.delta.exchange → Account → API Management → Create API Key (Enable Read + Trading permissions, whitelist the Static IPv4 shown above).',
  },
];

export function BrokerConnectPanel() {
  const {
    savedBrokers,
    outboundIp,
    outboundIpMeta,
    brokerConnected,
    brokerMessage,
    connectingBroker,
    testingBroker,
    brokerTestResults,
    connectBroker,
    activateSavedBroker,
    deactivateBroker,
    testBrokerConnection,
    refreshBrokerData,
    disconnectBroker,
    autoPilot,
  } = useTradingWorkspace();

  // Separate dedicated "Add New Key" modal state
  const [addKeyModalBroker, setAddKeyModalBroker] = useState<BrokerProvider | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiSecretInput, setApiSecretInput] = useState('');
  const [showKey, setShowKey] = useState(true);
  const [showSecret, setShowSecret] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);
  const [pendingDeleteBroker, setPendingDeleteBroker] = useState<BrokerProvider | null>(null);

  const displayIp = outboundIpMeta.ip || outboundIp;

  const trimmedKey = apiKeyInput.trim();
  const trimmedSecret = apiSecretInput.trim();
  const keyValid = trimmedKey.length >= 6;
  const secretValid = trimmedSecret.length >= 6;

  // Close dedicated Add New Key modal cleanly on Escape
  useEffect(() => {
    if (!addKeyModalBroker) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !connectingBroker) {
        setAddKeyModalBroker(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [addKeyModalBroker, connectingBroker]);

  const handleCopyIp = async () => {
    if (!displayIp) return;
    try {
      await navigator.clipboard.writeText(displayIp);
      setCopiedIp(true);
      window.setTimeout(() => setCopiedIp(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleOpenAddKeyModal = (brokerId: BrokerProvider) => {
    setAddKeyModalBroker(brokerId);
    setApiKeyInput('');
    setApiSecretInput('');
    setShowKey(true);
    setShowSecret(false);
    setPendingDeleteBroker(null);
  };

  const handleCloseAddKeyModal = () => {
    if (connectingBroker) return;
    setAddKeyModalBroker(null);
    setApiKeyInput('');
    setApiSecretInput('');
  };

  const handleSaveAndActivate = async (e: React.FormEvent, saveOnly = false) => {
    e.preventDefault();
    if (!addKeyModalBroker || !keyValid || !secretValid) return;
    const ok = await connectBroker(
      addKeyModalBroker,
      trimmedKey,
      trimmedSecret,
      false,
      saveOnly
    );
    if (ok) {
      setAddKeyModalBroker(null);
      setApiKeyInput('');
      setApiSecretInput('');
    }
  };

  const handleConfirmDeleteKey = async () => {
    if (!pendingDeleteBroker) return;
    const target = pendingDeleteBroker;
    setPendingDeleteBroker(null);
    await disconnectBroker(target, true);
  };

  const activeSummary = savedBrokers.find((b) => b.isActive && brokerConnected);
  const modalBrokerMeta = addKeyModalBroker
    ? BROKER_OPTIONS.find((b) => b.id === addKeyModalBroker) || null
    : null;

  const isPositiveMessage =
    brokerMessage &&
    /verified|activated|saved|restored|refreshed|deactivated|healthy/i.test(brokerMessage) &&
    !/failed|error|unable|cannot|blocked/i.test(brokerMessage);

  return (
    <div className="space-y-5">
      {/* 1. FIXED STATIC OUTBOUND IPV4 HEADER WITH 1-CLICK COPY */}
      <section className="vision-glass rounded-2xl p-5 border border-amber-400/25">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-400/12 border border-amber-400/30 flex items-center justify-center shrink-0">
              <Globe className="w-5 h-5 text-amber-300" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <h3 className="text-sm font-semibold text-white">
                  Fixed Static Outbound Server IPv4
                </h3>
                <span className="text-white/25" aria-hidden="true">
                  ·
                </span>
                <span
                  className={`font-mono ${
                    outboundIpMeta.isStaticConfigured ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {outboundIpMeta.egressMode}
                </span>
              </div>
              <p className="text-xs text-white/60 leading-relaxed">
                All CoinDCX and Delta Exchange India requests route through this locked IPv4
                endpoint. Whitelist this IP in your exchange API settings to prevent authentication
                rejections.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="px-3.5 py-2 rounded-xl bg-black/45 border border-white/15 font-mono text-sm font-semibold text-white tracking-wide tabular-nums">
              {displayIp || 'Detecting IPv4...'}
            </div>
            <button
              type="button"
              disabled={!displayIp}
              onClick={() => void handleCopyIp()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-amber-400 text-[#080A0F] hover:bg-amber-300 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedIp ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Copied IP</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy IP</span>
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      {/* INLINE PERMANENT DELETE CONFIRMATION (NO window.confirm) */}
      {pendingDeleteBroker && (
        <div className="p-4 rounded-2xl bg-red-500/12 border border-red-400/45 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-white">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>
              Permanently delete saved{' '}
              <strong>{getBrokerDisplayName(pendingDeleteBroker)}</strong> API credentials from
              secure backend storage? You can add a new key anytime afterwards.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPendingDeleteBroker(null)}
              className="px-3 py-1.5 rounded-lg border border-white/15 text-white/75 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={connectingBroker}
              onClick={() => void handleConfirmDeleteKey()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 font-semibold rounded-lg bg-red-500 text-white hover:bg-red-400 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Confirm Delete</span>
            </button>
          </div>
        </div>
      )}

      {/* 2. MAIN BROKER SELECTOR WINDOW (STRICTLY 2 PLATFORMS: COINDCX & DELTA EXCHANGE INDIA) */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/10 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Select Exchange Platform</span>
            </h2>
            <p className="text-xs text-white/55 mt-0.5">
              Saved keys stay encrypted (AES-256-GCM) and permanently active across reloads &amp;
              restarts. Only one broker can be active at a time.
            </p>
          </div>
          <span className="text-xs font-mono text-white/45 flex items-center gap-1.5 whitespace-nowrap shrink-0">
            <Lock className="w-3.5 h-3.5 text-emerald-400" />
            <span>Single Active Broker Lock</span>
          </span>
        </div>

        {/* 2 CLEAN VISIONOS GLASS BROKER CARDS */}
        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-white/10">
          {BROKER_OPTIONS.map((opt) => {
            const summary = savedBrokers.find((s) => s.broker === opt.id);
            const hasCreds = Boolean(summary?.hasSavedCreds);
            const isActive = Boolean(summary?.isActive && brokerConnected);
            const testResult = brokerTestResults[opt.id];
            const isTesting = testingBroker === opt.id;
            const cardBalanceInr =
              typeof summary?.lastBalanceInr === 'number'
                ? summary.lastBalanceInr
                : isActive
                  ? (autoPilot?.inrWalletBalance ?? 0)
                  : null;

            return (
              <div
                key={opt.id}
                className={`p-6 flex flex-col justify-between gap-5 transition-colors ${
                  isActive ? 'bg-emerald-500/[0.06]' : 'hover:bg-white/[0.02]'
                }`}
              >
                <div className="space-y-3">
                  {/* Broker Header & Status */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-white">{opt.label}</h3>
                      <p className="text-xs font-mono text-white/45 mt-0.5">{opt.endpointHost}</p>
                    </div>
                    <span
                      className={`text-xs font-mono font-semibold whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'text-emerald-400'
                          : hasCreds
                            ? 'text-amber-300'
                            : 'text-white/45'
                      }`}
                    >
                      {isActive
                        ? 'ACTIVE'
                        : hasCreds
                          ? 'SAVED · STANDBY'
                          : 'NOT CONFIGURED'}
                    </span>
                  </div>

                  <p className="text-xs text-white/55 leading-relaxed">{opt.endpointNote}</p>

                  {/* SAVED CREDENTIALS SUMMARY VS DISCONNECTED STATE (NO INLINE EMPTY INPUTS) */}
                  {hasCreds ? (
                    <div className="p-3.5 rounded-xl bg-black/30 border border-white/10 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-white/55">Saved Credentials</span>
                        <span className="font-mono font-semibold text-white">
                          Saved {summary?.maskedKey || '••••XXXX'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-white/55">
                          {isActive ? 'Live Available Balance' : 'Last Synced Balance'}
                        </span>
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            cardBalanceInr !== null ? 'text-emerald-400' : 'text-white/50'
                          }`}
                        >
                          {cardBalanceInr !== null ? formatInr(cardBalanceInr) : 'Click Test or Activate'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-white/55">Markets · Clock Sync</span>
                        <span className="font-mono text-white/80">
                          {opt.markets} · <span className="text-emerald-400">Synced</span>
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="p-3.5 rounded-xl bg-black/20 border border-dashed border-white/12 space-y-1">
                      <p className="text-xs font-medium text-white/75">
                        Disconnected / No API Key Saved
                      </p>
                      <p className="text-xs text-white/45 leading-relaxed">
                        Markets: {opt.markets}. Click <strong className="text-white/75">Add New Key</strong>{' '}
                        to connect your {opt.label} account securely.
                      </p>
                    </div>
                  )}

                  {testResult && (
                    <p
                      className={`text-xs leading-snug ${
                        testResult.ok ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {testResult.message}
                    </p>
                  )}
                </div>

                {/* CARD ACTIONS */}
                <div className="flex flex-wrap items-center gap-2 pt-3.5 border-t border-white/10">
                  {hasCreds ? (
                    <>
                      {isActive ? (
                        <button
                          type="button"
                          disabled={connectingBroker}
                          onClick={() => void deactivateBroker(opt.id)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-amber-400/45 bg-amber-400/12 text-amber-300 hover:bg-amber-400/20 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>Deactivate</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={connectingBroker || Boolean(autoPilot?.running)}
                          onClick={() => void activateSavedBroker(opt.id)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-emerald-400 text-[#080A0F] hover:bg-emerald-300 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>Activate / Use This Broker</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isTesting || connectingBroker}
                        onClick={() => void testBrokerConnection(opt.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-white/15 bg-white/[0.04] text-white/85 hover:border-white/30 hover:text-white disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Wifi className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
                        <span>{isTesting ? 'Testing...' : 'Test'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={connectingBroker || (isActive && Boolean(autoPilot?.running))}
                        onClick={() => setPendingDeleteBroker(opt.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-red-400/35 text-red-400 hover:bg-red-500/15 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete Key</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={connectingBroker}
                      onClick={() => handleOpenAddKeyModal(opt.id)}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl bg-amber-400 text-[#080A0F] hover:bg-amber-300 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add New Key</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* LIVE ACTIVE ACCOUNT TELEMETRY STRIP */}
        {activeSummary && brokerConnected && (
          <div className="border-t border-white/10 bg-black/20">
            <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10">
              <div className="p-4 space-y-1">
                <p className="text-xs text-white/50 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Active Broker</span>
                </p>
                <p className="text-sm font-semibold text-white truncate">
                  {getBrokerDisplayName(activeSummary.broker)}
                </p>
                <p className="text-xs font-mono text-white/50 truncate">
                  {autoPilot?.accountHolder || 'Verified'} · {activeSummary.maskedKey}
                </p>
              </div>

              <div className="p-4 space-y-1">
                <p className="text-xs text-white/50">Available Balance</p>
                <p className="text-base font-mono font-semibold text-emerald-400 tabular-nums">
                  {formatInr(autoPilot?.inrWalletBalance ?? 0)}
                </p>
                <p className="text-xs text-white/50">Free trading margin / cash</p>
              </div>

              <div className="p-4 space-y-1">
                <p className="text-xs text-white/50">Locked / Open Margin</p>
                <p className="text-base font-mono font-semibold text-white tabular-nums">
                  {formatInr(autoPilot?.inrLockedBalance ?? 0)}
                </p>
                <p className="text-xs text-white/50">
                  {autoPilot?.brokerOpenPositions?.length ?? 0} open exchange position(s)
                </p>
              </div>

              <div className="p-4 flex flex-col justify-between gap-2">
                <div className="space-y-1">
                  <p className="text-xs text-white/50">Total Real Portfolio</p>
                  <p className="text-base font-mono font-semibold text-amber-300 tabular-nums">
                    {formatInr(autoPilot?.totalPortfolioInr ?? 0)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={connectingBroker}
                  onClick={() => void refreshBrokerData()}
                  className="inline-flex items-center gap-1.5 self-start px-2.5 py-1 text-xs font-medium rounded-lg border border-white/15 bg-white/[0.04] text-white/85 hover:bg-white/[0.09] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${connectingBroker ? 'animate-spin' : ''}`} />
                  <span>Refresh Balance</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* BROKER STATUS / AUTHENTICATION DIAGNOSTIC MESSAGE */}
        {brokerMessage && !addKeyModalBroker && (
          <div className="px-6 py-3.5 border-t border-white/10 bg-black/35">
            <p
              role="status"
              className={`text-xs leading-relaxed ${
                isPositiveMessage ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {brokerMessage}
            </p>
          </div>
        )}
      </section>

      {/* 3. SEPARATE DEDICATED "ADD NEW KEY" MODAL WINDOW */}
      {modalBrokerMeta && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75 backdrop-blur-xl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-key-modal-title"
          onClick={handleCloseAddKeyModal}
        >
          <div
            className="w-full max-w-lg vision-glass rounded-2xl border border-white/15 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between gap-3 bg-white/[0.02]">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-amber-400/12 border border-amber-400/30 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4 text-amber-300" />
                </div>
                <div className="min-w-0">
                  <h3
                    id="add-key-modal-title"
                    className="text-sm font-semibold text-white truncate"
                  >
                    Add New {modalBrokerMeta.label} API Key
                  </h3>
                  <p className="text-xs font-mono text-white/50 truncate">
                    Endpoint: https://{modalBrokerMeta.endpointHost}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={connectingBroker}
                onClick={handleCloseAddKeyModal}
                aria-label="Close Add New Key modal"
                className="p-2 rounded-xl border border-white/12 bg-white/[0.04] text-white/70 hover:text-white hover:bg-white/[0.09] disabled:opacity-40 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Form Body (ONLY API Key + API Secret + Save & Activate) */}
            <form
              onSubmit={(e) => void handleSaveAndActivate(e, false)}
              className="p-6 space-y-5"
            >
              <p className="text-xs text-white/60 leading-relaxed">{modalBrokerMeta.stepHint}</p>

              {displayIp && (
                <div className="px-3.5 py-2.5 rounded-xl bg-black/35 border border-white/10 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] text-white/50">Static IPv4 to Whitelist</p>
                    <p className="text-xs font-mono font-semibold text-amber-300 tabular-nums">
                      {displayIp}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyIp()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-white/[0.04] text-white/85 hover:bg-white/[0.09] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedIp ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedIp ? 'Copied' : 'Copy IP'}</span>
                  </button>
                </div>
              )}

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="modal-broker-api-key"
                    className="block text-xs font-medium text-white/85"
                  >
                    API Key
                  </label>
                  <div className="relative">
                    <input
                      id="modal-broker-api-key"
                      type={showKey ? 'text' : 'password'}
                      autoFocus
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={`Paste ${modalBrokerMeta.label} API Key`}
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      className="vision-input w-full rounded-xl pl-3.5 pr-10 py-2.5 text-xs font-mono text-white placeholder-white/30"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((prev) => !prev)}
                      aria-label={showKey ? 'Hide API key' : 'Show API key'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/50 hover:text-white p-1 cursor-pointer"
                    >
                      {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="modal-broker-api-secret"
                    className="block text-xs font-medium text-white/85"
                  >
                    API Secret
                  </label>
                  <div className="relative">
                    <input
                      id="modal-broker-api-secret"
                      type={showSecret ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={`Paste ${modalBrokerMeta.label} API Secret`}
                      value={apiSecretInput}
                      onChange={(e) => setApiSecretInput(e.target.value)}
                      className="vision-input w-full rounded-xl pl-3.5 pr-10 py-2.5 text-xs font-mono text-white placeholder-white/30"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecret((prev) => !prev)}
                      aria-label={showSecret ? 'Hide API secret' : 'Show API secret'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/50 hover:text-white p-1 cursor-pointer"
                    >
                      {showSecret ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {brokerMessage && !isPositiveMessage && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-red-500/12 border border-red-400/35 text-xs text-red-300 leading-relaxed"
                >
                  {brokerMessage}
                </div>
              )}

              <p className="text-[11px] text-white/50 leading-relaxed">
                Leading/trailing spaces are trimmed automatically. Keys are verified against{' '}
                <span className="font-mono text-white/70">{modalBrokerMeta.endpointHost}</span> with
                server clock sync and stored encrypted (AES-256-GCM).
              </p>

              {/* Modal Actions */}
              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-white/10">
                <button
                  type="button"
                  disabled={connectingBroker}
                  onClick={handleCloseAddKeyModal}
                  className="px-3.5 py-2 text-xs font-medium rounded-xl border border-white/15 text-white/75 hover:text-white disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Cancel
                </button>

                {activeSummary && activeSummary.broker !== modalBrokerMeta.id && (
                  <button
                    type="button"
                    disabled={connectingBroker || !keyValid || !secretValid}
                    onClick={(e) => void handleSaveAndActivate(e, true)}
                    className="px-3.5 py-2 text-xs font-medium rounded-xl border border-white/15 bg-white/[0.04] text-white/85 hover:border-white/30 hover:text-white disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Save to Standby
                  </button>
                )}

                <button
                  type="submit"
                  disabled={connectingBroker || !keyValid || !secretValid}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl bg-amber-400 text-[#080A0F] hover:bg-amber-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${connectingBroker ? 'animate-spin' : ''}`} />
                  <span>
                    {connectingBroker ? 'Verifying & Saving...' : 'Save & Activate'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
