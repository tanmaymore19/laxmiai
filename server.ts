import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import {
  type AiDynamicRiskProfile,
  backtestCandleStrategy,
  calculateNetTradeBreakdown,
  computeAiDynamicRiskProfile,
  evaluateLiveQuantitativeSignal,
  type ExecutionMode,
  type LiveQuantitativeSignal,
  type OhlcvCandle,
  STRATEGY_CATALOG,
  type StrategyArchetype,
  STRICT_MIN_CONFIRMATION_SCORE,
  STRICT_SHIELD_CONFIRMATION_SCORE,
} from './src/engine/riskEngine.ts';
import {
  auditProposedTradeAgainstReflections,
  buildEntryContext,
  buildPatternMemorySummary,
  buildTradeReflectionRule,
  createLearningSnapshot,
  detectBtcMacroTrend,
  discoverPatternsDeterministically,
  type EntryMarketContext,
  evaluateLivePatternMatch,
  extractBaseAsset,
  mergeTradeReflectionRule,
  MIN_PROMOTION_SAMPLES,
} from './src/engine/patternLearningEngine.ts';
import type {
  AiProviderHealthState,
  ArmedTradePlan,
  ArmedWatchlistTelemetry,
  BtcMacroTrendState,
  DualAiRoutingMode,
  DualAiRoutingSummary,
  LearnedPatternRecord,
  LearningSnapshotRecord,
  LiveInternetResearchBrief,
  LivePatternMatchEvaluation,
  LocalStrategyPlaybook,
  TokenSpeedMonitorTelemetry,
  TradeDirection,
  TradeReflectionRule,
} from './src/types/trading.ts';

// Force IPv4 egress globally so CoinDCX & Delta Exchange ALWAYS see the exact static IPv4 whitelisted by the user
dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

function detectPrimaryLocalIpv4(): string | undefined {
  const explicitLocal = process.env.STATIC_LOCAL_IPV4?.trim();
  if (explicitLocal && net.isIPv4(explicitLocal)) {
    return explicitLocal;
  }
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    const list = nets[name] || [];
    for (const iface of list) {
      if (iface && iface.family === 'IPv4' && !iface.internal && net.isIPv4(iface.address)) {
        return iface.address;
      }
    }
  }
  return undefined;
}

const PRIMARY_LOCAL_IPV4 = detectPrimaryLocalIpv4();

// Persistent singleton keep-alive IPv4 Agent pinned to the primary static IPv4 interface
const STATIC_IPV4_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 32,
  maxFreeSockets: 16,
  family: 4,
  ...(PRIMARY_LOCAL_IPV4 ? { localAddress: PRIMARY_LOCAL_IPV4 } : {}),
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigRaw = fs.readFileSync(
  path.resolve(__dirname, 'firebase-applet-config.json'),
  'utf8'
);
const firebaseConfig = JSON.parse(firebaseConfigRaw) as { projectId: string };
const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

export type BrokerProvider = 'coindcx' | 'delta_india';

interface AuthenticatedRequest extends Request {
  authUid?: string;
}

// ============================================================================
// Deterministic Static IPv4 HTTPS / Proxy Router & Exchange Server Clock Sync
// ============================================================================
let coindcxClockOffsetMs = 0;
let coindcxLastTimeSyncAt = 0;
let deltaIndiaClockOffsetMs = 0;
let deltaIndiaLastTimeSyncAt = 0;
let googleClockOffsetMs = 0;

function ipv4TunnelViaProxy(
  proxyUrlStr: string,
  parsedTarget: URL,
  options: {
    method?: 'GET' | 'POST' | 'DELETE';
    headers?: Record<string, string>;
    bodyBuf: Buffer | null;
    timeoutMs: number;
  }
): Promise<{
  status: number;
  ok: boolean;
  dateHeader: string | null;
  text: string;
}> {
  return new Promise((resolve, reject) => {
    const proxyUrl = new URL(proxyUrlStr);
    const targetPort = Number(parsedTarget.port) || 443;
    const proxyAuth =
      proxyUrl.username || proxyUrl.password
        ? `Basic ${Buffer.from(
            `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
          ).toString('base64')}`
        : null;

    const connectHeaders: Record<string, string> = {
      Host: `${parsedTarget.hostname}:${targetPort}`,
    };
    if (proxyAuth) {
      connectHeaders['Proxy-Authorization'] = proxyAuth;
    }

    const connectReq = (proxyUrl.protocol === 'https:' ? https.request : http.request)({
      hostname: proxyUrl.hostname,
      port: Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${parsedTarget.hostname}:${targetPort}`,
      headers: connectHeaders,
      family: 4,
      ...(PRIMARY_LOCAL_IPV4 ? { localAddress: PRIMARY_LOCAL_IPV4 } : {}),
      timeout: options.timeoutMs,
    });

    connectReq.on('connect', (connectRes, socket) => {
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Static proxy CONNECT failed with HTTP ${connectRes.statusCode}`));
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: parsedTarget.hostname,
      });

      const reqHeaders: Record<string, string> = {
        Host: parsedTarget.hostname,
        Connection: 'close',
        ...(options.headers || {}),
      };
      if (options.bodyBuf) {
        reqHeaders['Content-Length'] = String(options.bodyBuf.byteLength);
      }

      const req = https.request(
        {
          hostname: parsedTarget.hostname,
          port: targetPort,
          path: `${parsedTarget.pathname}${parsedTarget.search}`,
          method: options.method || 'GET',
          headers: reqHeaders,
          createConnection: () => tlsSocket,
          timeout: options.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const status = res.statusCode ?? 500;
            const rawDate = res.headers.date;
            resolve({
              status,
              ok: status >= 200 && status < 300,
              dateHeader: Array.isArray(rawDate) ? rawDate[0] : (rawDate ?? null),
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`Proxy request to ${parsedTarget.hostname} timed out.`));
      });
      req.on('error', (err) => reject(err));
      if (options.bodyBuf) req.write(options.bodyBuf);
      req.end();
    });

    connectReq.on('timeout', () => {
      connectReq.destroy(new Error('Static egress proxy connection timed out.'));
    });
    connectReq.on('error', (err) => reject(err));
    connectReq.end();
  });
}

function ipv4HttpsRequest(
  targetUrl: string,
  options: {
    method?: 'GET' | 'POST' | 'DELETE';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  } = {}
): Promise<{
  status: number;
  ok: boolean;
  dateHeader: string | null;
  text: string;
}> {
  const parsed = new URL(targetUrl);
  const bodyBuf = options.body !== undefined ? Buffer.from(options.body, 'utf8') : null;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const staticProxyUrl = process.env.BROKER_EGRESS_PROXY_URL?.trim() || '';

  if (
    staticProxyUrl &&
    /^https?:\/\//i.test(staticProxyUrl) &&
    parsed.hostname !== 'integrate.api.nvidia.com'
  ) {
    return ipv4TunnelViaProxy(staticProxyUrl, parsed, {
      method: options.method,
      headers: options.headers,
      bodyBuf,
      timeoutMs,
    });
  }

  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string> = {
      ...(options.headers || {}),
    };
    if (bodyBuf) {
      reqHeaders['Content-Length'] = String(bodyBuf.byteLength);
    }

    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method || 'GET',
        headers: reqHeaders,
        agent: STATIC_IPV4_AGENT,
        family: 4, // Guarantee locked IPv4 egress matching the displayed Server IP
        ...(PRIMARY_LOCAL_IPV4 ? { localAddress: PRIMARY_LOCAL_IPV4 } : {}),
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 500;
          const rawDate = res.headers.date;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            dateHeader: Array.isArray(rawDate) ? rawDate[0] : (rawDate ?? null),
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request to ${parsed.hostname} timed out.`));
    });
    req.on('error', (err) => reject(err));

    if (bodyBuf) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

// ============================================================================
// Server-Side AES-256-GCM Credential Vault (Deterministic Key Derivation, Zero Plaintext)
// ============================================================================
function buildVaultCandidateKeys(): Buffer[] {
  const salt = `laxmiai-broker-vault-v2-${FIREBASE_PROJECT_ID}`;
  const seeds = [
    process.env.BROKER_VAULT_MASTER_KEY?.trim(),
    process.env.GEMINI_API_KEY?.trim(),
    process.env.NVIDIA_API_KEY?.trim(),
    `laxmiai-project-seed-${FIREBASE_PROJECT_ID}`,
  ].filter((s): s is string => Boolean(s && s.length >= 8));

  const uniqueSeeds = Array.from(new Set(seeds));
  return uniqueSeeds.map((seed) => crypto.scryptSync(seed, salt, 32));
}

const VAULT_CANDIDATE_KEYS = buildVaultCandidateKeys();
const PRIMARY_VAULT_KEY = VAULT_CANDIDATE_KEYS[0];

interface EncryptedBrokerCredentials {
  broker: BrokerProvider;
  ivHex: string;
  authTagHex: string;
  cipherHex: string;
  maskedKey: string;
}

function maskApiKeyString(apiKey: string): string {
  const clean = apiKey.trim();
  if (clean.length <= 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

/**
 * Safely trims whitespace, newlines, tabs, and zero-width clipboard artifacts
 * WITHOUT corrupting valid Base64/HMAC '=' characters inside API keys or secrets.
 */
function sanitizeRawSecretInput(raw: string): string {
  let cleaned = raw.replace(/[\r\n\t\u200B-\u200D\uFEFF]/g, '').trim();
  // Strip ONLY explicit known .env variable prefixes if user pasted a KEY=value line
  cleaned = cleaned.replace(
    /^(?:COINDCX_API_KEY|COINDCX_API_SECRET|DELTA_API_KEY|DELTA_API_SECRET|API_KEY|API_SECRET|API_PASSPHRASE|PASSPHRASE)\s*=\s*/i,
    ''
  );
  // Strip matching surrounding quotes or backticks only
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'")) ||
    (cleaned.startsWith('`') && cleaned.endsWith('`'))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  // Strip any remaining internal spaces
  cleaned = cleaned.replace(/\s+/g, '').trim();
  return cleaned;
}

function validateCredentialFormat(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a valid string.`);
  }
  const cleaned = sanitizeRawSecretInput(value);
  if (cleaned.length < 6 || cleaned.length > 512) {
    throw new Error(`${label} looks incomplete (must be at least 6 characters).`);
  }
  return cleaned;
}

function encryptBrokerCredentials(
  broker: BrokerProvider,
  apiKey: string,
  apiSecret: string,
  passphrase?: string
): EncryptedBrokerCredentials {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', PRIMARY_VAULT_KEY, iv);
  const cleanKey = sanitizeRawSecretInput(apiKey);
  const cleanSecret = sanitizeRawSecretInput(apiSecret);
  const cleanPass = passphrase ? sanitizeRawSecretInput(passphrase) : undefined;
  const plaintext = JSON.stringify({
    apiKey: cleanKey,
    apiSecret: cleanSecret,
    ...(cleanPass ? { passphrase: cleanPass } : {}),
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    broker,
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    cipherHex: encrypted.toString('hex'),
    maskedKey: maskApiKeyString(cleanKey),
  };
}

function decryptBrokerCredentials(
  vault: EncryptedBrokerCredentials
): { apiKey: string; apiSecret: string; passphrase?: string } {
  const ivBuf = Buffer.from(vault.ivHex, 'hex');
  const tagBuf = Buffer.from(vault.authTagHex, 'hex');
  const cipherBuf = Buffer.from(vault.cipherHex, 'hex');

  let lastErr: unknown = null;
  for (const key of VAULT_CANDIDATE_KEYS) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf);
      decipher.setAuthTag(tagBuf);
      const decrypted = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
      const parsed = JSON.parse(decrypted.toString('utf8')) as {
        apiKey: string;
        apiSecret: string;
        passphrase?: string;
      };
      return {
        apiKey: sanitizeRawSecretInput(parsed.apiKey),
        apiSecret: sanitizeRawSecretInput(parsed.apiSecret),
        ...(parsed.passphrase ? { passphrase: sanitizeRawSecretInput(parsed.passphrase) } : {}),
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Unable to decrypt broker vault entry.');
}

function isUsableEnvSecret(val: string | undefined): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  if (trimmed.length < 8) return false;
  const upper = trimmed.toUpperCase();
  if (
    upper === 'UNDEFINED' ||
    upper === 'NULL' ||
    upper === 'COINDCX_API_KEY' ||
    upper === 'COINDCX_API_SECRET' ||
    upper === 'DELTA_API_KEY' ||
    upper === 'DELTA_API_SECRET' ||
    upper.startsWith('MY_') ||
    upper.startsWith('YOUR_')
  ) {
    return false;
  }
  return true;
}

function getEnvCoinDcxSecrets(): { apiKey: string; apiSecret: string } | null {
  const k = process.env.COINDCX_API_KEY;
  const s = process.env.COINDCX_API_SECRET;
  if (isUsableEnvSecret(k) && isUsableEnvSecret(s)) {
    return { apiKey: k.trim(), apiSecret: s.trim() };
  }
  return null;
}

function getEnvDeltaSecrets(): { apiKey: string; apiSecret: string } | null {
  const k = process.env.DELTA_API_KEY;
  const s = process.env.DELTA_API_SECRET;
  if (isUsableEnvSecret(k) && isUsableEnvSecret(s)) {
    return { apiKey: k.trim(), apiSecret: s.trim() };
  }
  return null;
}

// ============================================================================
// Dual-AI Collaboration & Automatic Failover Router (NVIDIA AI <-> Google Gemini)
// ============================================================================
interface DualAiProviderStats {
  lastLatencyMs: number | null;
  lastError: string | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  activeModel: string;
  healthState: AiProviderHealthState;
  quotaExhaustedUntil: number | null;
  cooldownUntil: number | null;
  consecutiveFailures: number;
  failoverCount: number;
  requestsServed: number;
}

const dualAiStats: { google: DualAiProviderStats; nvidia: DualAiProviderStats } = {
  google: {
    lastLatencyMs: null,
    lastError: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    activeModel: 'gemini-2.5-pro',
    healthState: 'UNCONFIGURED',
    quotaExhaustedUntil: null,
    cooldownUntil: null,
    consecutiveFailures: 0,
    failoverCount: 0,
    requestsServed: 0,
  },
  nvidia: {
    lastLatencyMs: null,
    lastError: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    activeModel: process.env.NVIDIA_MODEL?.trim() || 'nvidia/nemotron-3-ultra',
    healthState: 'UNCONFIGURED',
    quotaExhaustedUntil: null,
    cooldownUntil: null,
    consecutiveFailures: 0,
    failoverCount: 0,
    requestsServed: 0,
  },
};

let lastDualAiHealthProbeAt = 0;
const lastProviderKeyFingerprints: { nvidia: string; google: string } = {
  nvidia: '',
  google: '',
};

function sanitizeApiKeySecret(raw: string | undefined): string {
  if (!raw) return '';
  let cleaned = raw
    // Remove BOM, zero-width chars, CR/LF/tabs, and ASCII control characters
    .replace(/[\uFEFF\u200B-\u200D\r\n\t\x00-\x1F\x7F]/g, '')
    .trim();
  // Strip accidental surrounding single or double quotes from Secret Manager / .env entries
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  // Strip accidental "Bearer " prefix so Authorization header never sends "Bearer Bearer ..."
  if (/^bearer\s+/i.test(cleaned)) {
    cleaned = cleaned.replace(/^bearer\s+/i, '').trim();
  }
  return cleaned;
}

// ============================================================================
// 5-Key Google Gemini Pool & 3-Tier Model Cascade Auto-Recovery Orchestrator
// ============================================================================
interface GeminiModelTierConfig {
  tier: 1 | 2 | 3;
  label: string;
  model: string;
  compatFallbackModel?: string;
}

const GEMINI_MODEL_TIERS: readonly GeminiModelTierConfig[] = [
  {
    tier: 1,
    label: 'Tier 1 Primary',
    model: 'gemini-2.5-pro',
  },
  {
    tier: 2,
    label: 'Tier 2 Fallback',
    model: 'gemini-2.5-flash',
  },
  {
    tier: 3,
    label: 'Tier 3 Lite Fallback',
    model: 'gemini-2.5-flash-lite',
    compatFallbackModel: 'gemini-4-hydrogen',
  },
] as const;

interface GeminiKeyTierCooldown {
  cooldownUntil: number;
  kind: 'RPM_429' | 'RPD_DAILY_429' | 'AUTH_ERROR' | 'MODEL_UNAVAILABLE' | 'TRANSIENT';
  reason: string;
  lastProbedAt: number;
}

interface GeminiKeyRuntimeStats {
  fingerprint: string;
  requestsServed: number;
  failoverCount: number;
  lastError: string | null;
  lastSuccessAt: number | null;
  lastActiveTier: 1 | 2 | 3 | null;
  authCooldownUntil: number | null;
  tierCooldowns: Partial<Record<1 | 2 | 3, GeminiKeyTierCooldown>>;
}

interface ResolvedGeminiKeySlot {
  slot: number; // 1..5 for canonical pool, 6 if distinct GEMINI_API_KEY backup exists
  label: string;
  envName: string;
  apiKey: string | null;
  fingerprint: string;
}

const geminiKeyRuntimeBySlot = new Map<number, GeminiKeyRuntimeStats>();
let geminiPoolActiveSlot = 1;
let geminiPoolActiveTier: 1 | 2 | 3 = 1;
let geminiPoolActiveModel = GEMINI_MODEL_TIERS[0].model;
let geminiPoolLastRecoveryEvent: string | null = null;
let geminiPoolLastRecoveryAt: number | null = null;
let geminiAutoRecoveryBusy = false;
let lastGeminiAutoRecoveryScanAt = 0;

function getOrCreateGeminiKeyRuntime(slot: number, fp: string): GeminiKeyRuntimeStats {
  let rt = geminiKeyRuntimeBySlot.get(slot);
  if (!rt) {
    rt = {
      fingerprint: fp,
      requestsServed: 0,
      failoverCount: 0,
      lastError: null,
      lastSuccessAt: null,
      lastActiveTier: null,
      authCooldownUntil: null,
      tierCooldowns: {},
    };
    geminiKeyRuntimeBySlot.set(slot, rt);
  } else if (rt.fingerprint !== fp) {
    // Secret rotated or newly added for this slot — clear stale cooldowns immediately
    rt.fingerprint = fp;
    rt.lastError = null;
    rt.authCooldownUntil = null;
    rt.tierCooldowns = {};
  }
  return rt;
}

function resolveGeminiKeyPoolSlots(): ResolvedGeminiKeySlot[] {
  const envFallbackRaw = sanitizeApiKeySecret(
    process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY
  );
  const envFallback = isUsableEnvSecret(envFallbackRaw) ? envFallbackRaw : null;

  const rawSlots: Array<{ slot: number; envName: string; rawVal: string | undefined }> = [
    { slot: 1, envName: 'GEMINI_KEY_1', rawVal: process.env.GEMINI_KEY_1 },
    { slot: 2, envName: 'GEMINI_KEY_2', rawVal: process.env.GEMINI_KEY_2 },
    { slot: 3, envName: 'GEMINI_KEY_3', rawVal: process.env.GEMINI_KEY_3 },
    { slot: 4, envName: 'GEMINI_KEY_4', rawVal: process.env.GEMINI_KEY_4 },
    { slot: 5, envName: 'GEMINI_KEY_5', rawVal: process.env.GEMINI_KEY_5 },
  ];

  const seenKeys = new Set<string>();
  const resolved: ResolvedGeminiKeySlot[] = [];

  for (const item of rawSlots) {
    let cleaned = sanitizeApiKeySecret(item.rawVal);
    let usable = isUsableEnvSecret(cleaned) ? cleaned : null;
    let envName = item.envName;

    // If Slot 1 (GEMINI_KEY_1) isn't populated, seamlessly bind existing GEMINI_API_KEY to Slot 1
    if (item.slot === 1 && !usable && envFallback) {
      usable = envFallback;
      envName = 'GEMINI_KEY_1 (via GEMINI_API_KEY)';
    }

    if (usable) {
      seenKeys.add(usable);
    }

    const fp = usable
      ? crypto.createHash('sha256').update(usable).digest('hex').slice(0, 16)
      : '';
    getOrCreateGeminiKeyRuntime(item.slot, fp);

    resolved.push({
      slot: item.slot,
      label: `Key ${item.slot} of 5`,
      envName,
      apiKey: usable,
      fingerprint: fp,
    });
  }

  // If GEMINI_API_KEY is also configured and distinct from GEMINI_KEY_1..5, attach it as an extra backup slot
  if (envFallback && !seenKeys.has(envFallback)) {
    const fp = crypto.createHash('sha256').update(envFallback).digest('hex').slice(0, 16);
    getOrCreateGeminiKeyRuntime(6, fp);
    resolved.push({
      slot: 6,
      label: 'Backup GEMINI_API_KEY',
      envName: 'GEMINI_API_KEY',
      apiKey: envFallback,
      fingerprint: fp,
    });
  }

  // Sync combined pool fingerprint so rotating any Gemini key resets global stale errors
  const combinedFp = resolved.map((r) => `${r.slot}:${r.fingerprint}`).join('|');
  const hasAnyKey = resolved.some((r) => Boolean(r.apiKey));
  if (lastProviderKeyFingerprints.google !== combinedFp) {
    lastProviderKeyFingerprints.google = combinedFp;
    const s = dualAiStats.google;
    s.lastError = null;
    s.quotaExhaustedUntil = null;
    s.cooldownUntil = null;
    s.consecutiveFailures = 0;
    s.healthState = hasAnyKey ? 'ACTIVE' : 'UNCONFIGURED';
    const firstConfigured = resolved.find((r) => Boolean(r.apiKey));
    geminiPoolActiveSlot = firstConfigured ? firstConfigured.slot : 1;
    geminiPoolActiveTier = 1;
    geminiPoolActiveModel = GEMINI_MODEL_TIERS[0].model;
    s.activeModel = geminiPoolActiveModel;
  }

  return resolved;
}

function isGeminiSlotTierInCooldown(slot: number, tier: 1 | 2 | 3, now = Date.now()): boolean {
  const rt = geminiKeyRuntimeBySlot.get(slot);
  if (!rt) return false;
  if (rt.authCooldownUntil && now < rt.authCooldownUntil) return true;
  const cd = rt.tierCooldowns[tier];
  return Boolean(cd && now < cd.cooldownUntil);
}

function getGeminiSlotTierCooldownUntil(slot: number, tier: 1 | 2 | 3, now = Date.now()): number | null {
  const rt = geminiKeyRuntimeBySlot.get(slot);
  if (!rt) return null;
  let until: number | null = null;
  if (rt.authCooldownUntil && now < rt.authCooldownUntil) {
    until = rt.authCooldownUntil;
  }
  const cd = rt.tierCooldowns[tier];
  if (cd && now < cd.cooldownUntil) {
    until = until ? Math.max(until, cd.cooldownUntil) : cd.cooldownUntil;
  }
  return until;
}

function clearAllGeminiPoolCooldowns(): void {
  for (const rt of geminiKeyRuntimeBySlot.values()) {
    rt.authCooldownUntil = null;
    rt.tierCooldowns = {};
    rt.lastError = null;
  }
  dualAiStats.google.cooldownUntil = null;
  dualAiStats.google.quotaExhaustedUntil = null;
  dualAiStats.google.lastError = null;
  dualAiStats.google.consecutiveFailures = 0;
}

function syncProviderKeyFingerprint(provider: 'nvidia' | 'google', key: string | null): void {
  const fp = key
    ? crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)
    : '';
  if (lastProviderKeyFingerprints[provider] !== fp) {
    lastProviderKeyFingerprints[provider] = fp;
    // Key was added, rotated, or removed — clear stale 401/cooldown/model cache immediately
    const s = dualAiStats[provider];
    s.lastError = null;
    s.quotaExhaustedUntil = null;
    s.cooldownUntil = null;
    s.consecutiveFailures = 0;
    s.healthState = key ? 'ACTIVE' : 'UNCONFIGURED';
    if (provider === 'nvidia') {
      verifiedNvidiaModel = null;
      cachedNvidiaDiscoveredModels = [];
      cachedNvidiaDiscoveryAt = 0;
    }
  }
}

function getNvidiaApiKey(): string | null {
  const cleaned = sanitizeApiKeySecret(process.env.NVIDIA_API_KEY);
  const usable = isUsableEnvSecret(cleaned) ? cleaned : null;
  syncProviderKeyFingerprint('nvidia', usable);
  return usable;
}

function getGeminiApiKey(): string | null {
  const slots = resolveGeminiKeyPoolSlots();
  const active = slots.find((s) => s.slot === geminiPoolActiveSlot && s.apiKey);
  if (active?.apiKey) return active.apiKey;
  const first = slots.find((s) => Boolean(s.apiKey));
  return first?.apiKey ?? null;
}

function hasAnyReadyGeminiSlotTier(now = Date.now()): boolean {
  const slots = resolveGeminiKeyPoolSlots().filter((s) => Boolean(s.apiKey));
  if (slots.length === 0) return false;
  for (const tierCfg of GEMINI_MODEL_TIERS) {
    for (const slot of slots) {
      if (!isGeminiSlotTierInCooldown(slot.slot, tierCfg.tier, now)) {
        return true;
      }
    }
  }
  return false;
}

function buildGeminiPoolHealthSummary(): {
  configuredKeysCount: number;
  totalSlots: number;
  activeKeySlot: number;
  activeKeyLabel: string;
  activeTier: 1 | 2 | 3;
  activeTierLabel: string;
  activeModel: string;
  isDowngraded: boolean;
  nextRecoveryAt: number | null;
  recoveryTargetLabel: string | null;
  lastRecoveryEvent: string | null;
  lastRecoveryAt: number | null;
  tiers: Array<{
    tier: 1 | 2 | 3;
    label: string;
    model: string;
    status: 'Active' | 'Ready' | 'Cooldown' | 'Standby';
    availableKeysCount: number;
    configuredKeysCount: number;
    earliestCooldownUntil: number | null;
  }>;
  keys: Array<{
    slot: number;
    label: string;
    envName: string;
    configured: boolean;
    status: 'Active' | 'Ready' | 'Cooldown / Limit Reached' | 'Auth Error' | 'Not Configured';
    activeTier: 1 | 2 | 3 | null;
    cooldownUntil: number | null;
    cooldownReason: string | null;
    requestsServed: number;
    failoverCount: number;
    lastError: string | null;
  }>;
} {
  const now = Date.now();
  const allSlots = resolveGeminiKeyPoolSlots();
  const canonicalFive = allSlots.filter((s) => s.slot <= 5);
  const configuredSlots = allSlots.filter((s) => Boolean(s.apiKey));
  const configuredFiveCount = canonicalFive.filter((s) => Boolean(s.apiKey)).length;

  // Determine effective active tier & slot right now (respecting live cooldown expirations)
  let effectiveTier: 1 | 2 | 3 = geminiPoolActiveTier;
  let effectiveSlot = geminiPoolActiveSlot;
  let effectiveModel = geminiPoolActiveModel;

  // If current active (slot, tier) is in cooldown or unconfigured, preview the next ready candidate
  const currentSlotValid = configuredSlots.some((s) => s.slot === effectiveSlot);
  if (!currentSlotValid || isGeminiSlotTierInCooldown(effectiveSlot, effectiveTier, now)) {
    outer: for (const tierCfg of GEMINI_MODEL_TIERS) {
      for (const s of configuredSlots) {
        if (!isGeminiSlotTierInCooldown(s.slot, tierCfg.tier, now)) {
          effectiveTier = tierCfg.tier;
          effectiveSlot = s.slot;
          effectiveModel = tierCfg.model;
          break outer;
        }
      }
    }
  }

  const tierCfgObj =
    GEMINI_MODEL_TIERS.find((t) => t.tier === effectiveTier) || GEMINI_MODEL_TIERS[0];
  const firstConfiguredSlot = configuredSlots[0]?.slot ?? 1;
  const isDowngraded =
    configuredSlots.length > 0 &&
    (effectiveTier > 1 || effectiveSlot > firstConfiguredSlot || !hasAnyReadyGeminiSlotTier(now));

  // Find earliest cooldown expiration among higher-priority (tier, slot) pairs to drive live Auto-Recovery countdown
  let nextRecoveryAt: number | null = null;
  let recoveryTargetLabel: string | null = null;
  if (configuredSlots.length > 0) {
    for (const tierCfg of GEMINI_MODEL_TIERS) {
      for (const s of configuredSlots) {
        const isHigherPriority =
          !hasAnyReadyGeminiSlotTier(now) ||
          tierCfg.tier < effectiveTier ||
          (tierCfg.tier === effectiveTier && s.slot < effectiveSlot);
        if (!isHigherPriority) continue;
        const cdUntil = getGeminiSlotTierCooldownUntil(s.slot, tierCfg.tier, now);
        if (cdUntil && (nextRecoveryAt === null || cdUntil < nextRecoveryAt)) {
          nextRecoveryAt = cdUntil;
          recoveryTargetLabel = `${tierCfg.label} (${tierCfg.model}) · Key ${s.slot}`;
        }
      }
    }
  }

  const tiers = GEMINI_MODEL_TIERS.map((tierCfg) => {
    let availableKeysCount = 0;
    let earliestCooldownUntil: number | null = null;
    for (const s of configuredSlots) {
      const cdUntil = getGeminiSlotTierCooldownUntil(s.slot, tierCfg.tier, now);
      if (!cdUntil) {
        availableKeysCount += 1;
      } else if (earliestCooldownUntil === null || cdUntil < earliestCooldownUntil) {
        earliestCooldownUntil = cdUntil;
      }
    }
    const status: 'Active' | 'Ready' | 'Cooldown' | 'Standby' =
      configuredSlots.length === 0
        ? 'Standby'
        : tierCfg.tier === effectiveTier && availableKeysCount > 0
          ? 'Active'
          : availableKeysCount > 0
            ? 'Ready'
            : 'Cooldown';
    return {
      tier: tierCfg.tier,
      label: tierCfg.label,
      model: tierCfg.model,
      status,
      availableKeysCount,
      configuredKeysCount: configuredSlots.length,
      earliestCooldownUntil: availableKeysCount === 0 ? earliestCooldownUntil : null,
    };
  });

  const keys = canonicalFive.map((s) => {
    const rt = getOrCreateGeminiKeyRuntime(s.slot, s.fingerprint);
    if (!s.apiKey) {
      return {
        slot: s.slot,
        label: s.label,
        envName: s.envName,
        configured: false,
        status: 'Not Configured' as const,
        activeTier: null,
        cooldownUntil: null,
        cooldownReason: null,
        requestsServed: rt.requestsServed,
        failoverCount: rt.failoverCount,
        lastError: null,
      };
    }

    const authCooling = Boolean(rt.authCooldownUntil && now < rt.authCooldownUntil);
    const activeTierCd = rt.tierCooldowns[effectiveTier];
    const activeTierCooling = Boolean(activeTierCd && now < activeTierCd.cooldownUntil);
    // Check if cooling on Tier 1 even if currently serving a lower tier
    const tier1Cd = rt.tierCooldowns[1];
    const allTiersCooling = GEMINI_MODEL_TIERS.every((t) =>
      isGeminiSlotTierInCooldown(s.slot, t.tier, now)
    );

    let status: 'Active' | 'Ready' | 'Cooldown / Limit Reached' | 'Auth Error' = 'Ready';
    let cooldownUntil: number | null = null;
    let cooldownReason: string | null = null;

    if (authCooling) {
      status = 'Auth Error';
      cooldownUntil = rt.authCooldownUntil;
      cooldownReason = rt.lastError || 'API key rejected';
    } else if (s.slot === effectiveSlot && !activeTierCooling) {
      status = 'Active';
      if (effectiveTier > 1 && tier1Cd && now < tier1Cd.cooldownUntil) {
        cooldownUntil = tier1Cd.cooldownUntil;
        cooldownReason = `Tier 1 cooldown (${tier1Cd.kind === 'RPD_DAILY_429' ? 'Daily' : 'RPM'}) · Running Tier ${effectiveTier}`;
      }
    } else if (allTiersCooling || activeTierCooling) {
      status = 'Cooldown / Limit Reached';
      const cd = activeTierCd && now < activeTierCd.cooldownUntil ? activeTierCd : tier1Cd;
      cooldownUntil = cd ? cd.cooldownUntil : null;
      cooldownReason = cd ? cd.reason : 'Rate / quota limit cooldown';
    } else {
      status = 'Ready';
      if (tier1Cd && now < tier1Cd.cooldownUntil) {
        cooldownUntil = tier1Cd.cooldownUntil;
        cooldownReason = 'Tier 1 cooling · Ready on lower tier';
      }
    }

    return {
      slot: s.slot,
      label: s.label,
      envName: s.envName,
      configured: true,
      status,
      activeTier: status === 'Active' ? effectiveTier : rt.lastActiveTier,
      cooldownUntil,
      cooldownReason,
      requestsServed: rt.requestsServed,
      failoverCount: rt.failoverCount,
      lastError: rt.lastError,
    };
  });

  const activeKeyLabel =
    configuredSlots.length === 0
      ? 'No Keys Configured'
      : effectiveSlot <= 5
        ? `Key ${effectiveSlot} of 5`
        : 'Backup GEMINI_API_KEY';

  return {
    configuredKeysCount: configuredFiveCount || configuredSlots.length,
    totalSlots: 5,
    activeKeySlot: configuredSlots.length > 0 ? Math.min(effectiveSlot, 5) : 0,
    activeKeyLabel,
    activeTier: effectiveTier,
    activeTierLabel: tierCfgObj.label,
    activeModel: effectiveModel,
    isDowngraded,
    nextRecoveryAt,
    recoveryTargetLabel,
    lastRecoveryEvent: geminiPoolLastRecoveryEvent,
    lastRecoveryAt: geminiPoolLastRecoveryAt,
    tiers,
    keys,
  };
}

function redactSecretTokens(msg: string): string {
  return msg
    .replace(/nvapi-[A-Za-z0-9_\-]{8,}/g, 'nvapi-[REDACTED]')
    .replace(/AIza[A-Za-z0-9_\-]{12,}/g, 'AIza[REDACTED]')
    .replace(/AQ\.[A-Za-z0-9_\-]{12,}/g, 'AQ.[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._\-]{12,}/gi, 'Bearer [REDACTED]');
}

function classifyAiProviderError(err: unknown): {
  kind: 'QUOTA_EXHAUSTED' | 'AUTH_ERROR' | 'TRANSIENT_ERROR';
  retryAfterMs: number;
  cleanMessage: string;
} {
  const rawMsg = redactSecretTokens(
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : JSON.stringify(err || 'AI provider error')
  );
  const lower = rawMsg.toLowerCase();
  const statusObj = err as { status?: number; code?: number; statusCode?: number } | null;
  const httpStatus = Number(statusObj?.status ?? statusObj?.code ?? statusObj?.statusCode ?? 0);

  const isQuotaOrRateLimit =
    httpStatus === 429 ||
    /\b429\b/.test(lower) ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit') ||
    lower.includes('daily limit') ||
    lower.includes('limit reached') ||
    lower.includes('credits exhausted') ||
    lower.includes('exceeded your current');

  if (isQuotaOrRateLimit) {
    const isDaily =
      lower.includes('daily') ||
      lower.includes('quota') ||
      lower.includes('resource_exhausted') ||
      lower.includes('credits');
    return {
      kind: 'QUOTA_EXHAUSTED',
      retryAfterMs: isDaily ? 15 * 60_000 : 2 * 60_000,
      cleanMessage: rawMsg.slice(0, 220),
    };
  }

  const isAuth =
    httpStatus === 401 ||
    httpStatus === 403 ||
    /\b401\b|\b403\b/.test(lower) ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized');

  if (isAuth) {
    return {
      kind: 'AUTH_ERROR',
      retryAfterMs: 5 * 60_000,
      cleanMessage: rawMsg.slice(0, 220),
    };
  }

  return {
    kind: 'TRANSIENT_ERROR',
    retryAfterMs: 60_000,
    cleanMessage: rawMsg.slice(0, 220),
  };
}

function recordAiProviderSuccess(
  provider: 'nvidia' | 'google',
  model: string,
  latencyMs: number
): void {
  const s = dualAiStats[provider];
  s.lastLatencyMs = latencyMs;
  s.lastError = null;
  s.lastSuccessAt = Date.now();
  s.activeModel = model;
  s.healthState = 'ACTIVE';
  s.quotaExhaustedUntil = null;
  s.cooldownUntil = null;
  s.consecutiveFailures = 0;
  s.requestsServed += 1;
}

function recordAiProviderFailure(
  provider: 'nvidia' | 'google',
  err: unknown,
  opts?: { countFailover?: boolean }
): { kind: 'QUOTA_EXHAUSTED' | 'AUTH_ERROR' | 'TRANSIENT_ERROR'; cleanMessage: string } {
  const s = dualAiStats[provider];
  const now = Date.now();
  const classified = classifyAiProviderError(err);
  s.lastFailureAt = now;
  s.lastError = classified.cleanMessage;
  s.consecutiveFailures += 1;
  if (opts?.countFailover) {
    s.failoverCount += 1;
  }
  if (classified.kind === 'QUOTA_EXHAUSTED') {
    s.healthState = 'QUOTA_EXHAUSTED';
    s.quotaExhaustedUntil = now + classified.retryAfterMs;
    s.cooldownUntil = s.quotaExhaustedUntil;
  } else {
    s.healthState = 'ERROR';
    s.cooldownUntil = now + classified.retryAfterMs;
  }
  return classified;
}

function isAiProviderConfigured(provider: 'nvidia' | 'google'): boolean {
  return provider === 'nvidia' ? Boolean(getNvidiaApiKey()) : Boolean(getGeminiApiKey());
}

function resolveAiProviderHealthState(provider: 'nvidia' | 'google'): AiProviderHealthState {
  if (!isAiProviderConfigured(provider)) return 'UNCONFIGURED';
  if (provider === 'google' && hasAnyReadyGeminiSlotTier()) {
    return 'ACTIVE';
  }
  const s = dualAiStats[provider];
  const now = Date.now();
  if (s.quotaExhaustedUntil && now < s.quotaExhaustedUntil) {
    return 'QUOTA_EXHAUSTED';
  }
  if (s.cooldownUntil && now < s.cooldownUntil && s.lastError) {
    return 'ERROR';
  }
  if (s.healthState === 'QUOTA_EXHAUSTED' && s.quotaExhaustedUntil && now >= s.quotaExhaustedUntil) {
    // Cooldown expired — allow live probe/retry on next call
    return 'ACTIVE';
  }
  if (s.cooldownUntil && now >= s.cooldownUntil && (!s.quotaExhaustedUntil || now >= s.quotaExhaustedUntil)) {
    // Transient/error cooldown expired — immediately unlock for recovery retry
    return 'ACTIVE';
  }
  if (s.lastError && !s.lastSuccessAt && s.consecutiveFailures > 0) {
    return s.healthState === 'QUOTA_EXHAUSTED' ? 'QUOTA_EXHAUSTED' : 'ERROR';
  }
  return 'ACTIVE';
}

function isAiProviderReady(
  provider: 'nvidia' | 'google',
  opts?: { ignoreCooldown?: boolean }
): boolean {
  if (!isAiProviderConfigured(provider)) return false;
  if (opts?.ignoreCooldown) return true;
  if (provider === 'google') {
    return hasAnyReadyGeminiSlotTier();
  }
  const now = Date.now();
  const s = dualAiStats[provider];
  if (s.quotaExhaustedUntil && now < s.quotaExhaustedUntil) return false;
  if (s.cooldownUntil && now < s.cooldownUntil) return false;
  return true;
}

function formatAiProviderBadge(
  state: AiProviderHealthState,
  peerReady: boolean
): string {
  if (state === 'ACTIVE') return 'Active';
  if (state === 'QUOTA_EXHAUSTED') {
    return peerReady ? 'Daily Limit Reached (Failover Active)' : 'Daily Limit Reached';
  }
  if (state === 'UNCONFIGURED') {
    return peerReady ? 'Not Configured (Failover Active)' : 'Not Configured';
  }
  return peerReady ? 'Error (Failover Active)' : 'Error';
}

function computeDualAiRoutingStatus(): DualAiRoutingSummary {
  const nvidiaState = resolveAiProviderHealthState('nvidia');
  const geminiState = resolveAiProviderHealthState('google');
  const nvidiaReady = nvidiaState === 'ACTIVE';
  const geminiReady = geminiState === 'ACTIVE';

  const nvidiaBadge = formatAiProviderBadge(nvidiaState, geminiReady);
  const geminiBadge = formatAiProviderBadge(geminiState, nvidiaReady);

  let routingMode: DualAiRoutingMode = 'BOTH_UNAVAILABLE';
  let routingLabel = 'Both AI Engines Unavailable — New Entries Paused';
  let activeProviderLabel = 'None (New Entries Paused)';
  let failoverReason: string | null = null;

  if (nvidiaReady && geminiReady) {
    routingMode = 'DUAL_AI_ACTIVE';
    routingLabel = 'Dual-AI Active';
    activeProviderLabel = 'NVIDIA AI + Google Gemini (Collaborative)';
  } else if (geminiReady && !nvidiaReady) {
    routingMode = 'SINGLE_AI_FAILOVER_GEMINI';
    routingLabel = 'Single-AI Failover Active';
    activeProviderLabel = 'Google Gemini (100% Failover)';
    failoverReason =
      nvidiaState === 'QUOTA_EXHAUSTED'
        ? 'NVIDIA AI daily limit reached — 100% of tasks routed seamlessly to Google Gemini.'
        : nvidiaState === 'UNCONFIGURED'
          ? 'NVIDIA_API_KEY not configured — Google Gemini handling 100% of AI workloads.'
          : `NVIDIA AI unavailable (${(dualAiStats.nvidia.lastError || 'transient error').slice(0, 90)}) — routed to Google Gemini.`;
  } else if (nvidiaReady && !geminiReady) {
    routingMode = 'SINGLE_AI_FAILOVER_NVIDIA';
    routingLabel = 'Single-AI Failover Active';
    activeProviderLabel = 'NVIDIA AI (100% Failover)';
    failoverReason =
      geminiState === 'QUOTA_EXHAUSTED'
        ? 'Google Gemini daily limit reached — 100% of tasks routed seamlessly to NVIDIA AI.'
        : geminiState === 'UNCONFIGURED'
          ? 'GEMINI_API_KEY not configured — NVIDIA AI handling 100% of AI workloads.'
          : `Google Gemini unavailable (${(dualAiStats.google.lastError || 'transient error').slice(0, 90)}) — routed to NVIDIA AI.`;
  } else {
    failoverReason =
      'Both NVIDIA AI and Google Gemini are simultaneously unavailable. New trade entries are safely paused while open-position protections remain active.';
  }

  return {
    routingMode,
    routingLabel,
    activeProviderLabel,
    entriesPausedByAiOutage: routingMode === 'BOTH_UNAVAILABLE',
    failoverReason,
    nvidiaBadge,
    geminiBadge,
  };
}

type AiUsageCategory = 'live_confirm' | 'offline_learning' | 'chat' | 'health_probe';

function getCurrentIstDateKey(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

interface DailyTokenSpeedAccumulator {
  dateKeyIst: string;
  dailyTotalTokens: number;
  dailyPromptTokens: number;
  dailyCompletionTokens: number;
  liveConfirmCalls: number;
  liveConfirmTokens: number;
  verdictCacheHits: number;
  estimatedTokensSaved: number;
  offlineLearningCalls: number;
  chatCalls: number;
  filterSamples: number[];
  aiConfirmLatencySamples: number[];
  orderDispatchSamples: number[];
  lastExecutionLatencyMs: number | null;
}

const COMPACT_AI_MAX_TOKENS = 150;
const COMPACT_VERDICT_CACHE_TTL_MS = 4 * 60_000; // 4 minutes

const dailyTokenSpeedAcc: DailyTokenSpeedAccumulator = {
  dateKeyIst: getCurrentIstDateKey(),
  dailyTotalTokens: 0,
  dailyPromptTokens: 0,
  dailyCompletionTokens: 0,
  liveConfirmCalls: 0,
  liveConfirmTokens: 0,
  verdictCacheHits: 0,
  estimatedTokensSaved: 0,
  offlineLearningCalls: 0,
  chatCalls: 0,
  filterSamples: [],
  aiConfirmLatencySamples: [],
  orderDispatchSamples: [],
  lastExecutionLatencyMs: null,
};

function ensureTokenStatsDateFresh(): void {
  const todayKey = getCurrentIstDateKey();
  if (dailyTokenSpeedAcc.dateKeyIst !== todayKey) {
    dailyTokenSpeedAcc.dateKeyIst = todayKey;
    dailyTokenSpeedAcc.dailyTotalTokens = 0;
    dailyTokenSpeedAcc.dailyPromptTokens = 0;
    dailyTokenSpeedAcc.dailyCompletionTokens = 0;
    dailyTokenSpeedAcc.liveConfirmCalls = 0;
    dailyTokenSpeedAcc.liveConfirmTokens = 0;
    dailyTokenSpeedAcc.verdictCacheHits = 0;
    dailyTokenSpeedAcc.estimatedTokensSaved = 0;
    dailyTokenSpeedAcc.offlineLearningCalls = 0;
    dailyTokenSpeedAcc.chatCalls = 0;
  }
}

function pushRollingSample(arr: number[], val: number, maxLen = 40): void {
  if (!Number.isFinite(val) || val < 0) return;
  arr.push(val);
  if (arr.length > maxLen) arr.shift();
}

function avgSamples(arr: number[]): number {
  if (arr.length === 0) return 0;
  return Math.round((arr.reduce((s, v) => s + v, 0) / arr.length) * 10) / 10;
}

function recordAiTokenUsage(params: {
  category: AiUsageCategory;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
}): void {
  ensureTokenStatsDateFresh();
  const pTok = Math.max(0, Math.round(params.promptTokens));
  const cTok = Math.max(0, Math.round(params.completionTokens));
  const tot = pTok + cTok;
  dailyTokenSpeedAcc.dailyPromptTokens += pTok;
  dailyTokenSpeedAcc.dailyCompletionTokens += cTok;
  dailyTokenSpeedAcc.dailyTotalTokens += tot;
  if (params.category === 'live_confirm') {
    dailyTokenSpeedAcc.liveConfirmCalls += 1;
    dailyTokenSpeedAcc.liveConfirmTokens += tot;
    pushRollingSample(dailyTokenSpeedAcc.aiConfirmLatencySamples, params.latencyMs);
  } else if (params.category === 'offline_learning') {
    dailyTokenSpeedAcc.offlineLearningCalls += 1;
  } else if (params.category === 'chat') {
    dailyTokenSpeedAcc.chatCalls += 1;
  }
}

function recordDeterministicFilterSpeed(ms: number): void {
  ensureTokenStatsDateFresh();
  pushRollingSample(dailyTokenSpeedAcc.filterSamples, ms);
}

function recordOrderDispatchSpeed(dispatchMs: number, totalExecMs: number): void {
  ensureTokenStatsDateFresh();
  pushRollingSample(dailyTokenSpeedAcc.orderDispatchSamples, dispatchMs);
  dailyTokenSpeedAcc.lastExecutionLatencyMs = Math.max(1, Math.round(totalExecMs));
}

function recordVerdictCacheHit(savedTokens = 210): void {
  ensureTokenStatsDateFresh();
  dailyTokenSpeedAcc.verdictCacheHits += 1;
  dailyTokenSpeedAcc.estimatedTokensSaved += savedTokens;
}

function buildTokenSpeedMonitorTelemetry(playbook: LocalStrategyPlaybook): TokenSpeedMonitorTelemetry {
  ensureTokenStatsDateFresh();
  return {
    dateKeyIst: dailyTokenSpeedAcc.dateKeyIst,
    avgFilterLatencyMs: avgSamples(dailyTokenSpeedAcc.filterSamples),
    avgAiConfirmLatencyMs: Math.round(avgSamples(dailyTokenSpeedAcc.aiConfirmLatencySamples)),
    avgOrderDispatchMs: Math.round(avgSamples(dailyTokenSpeedAcc.orderDispatchSamples)),
    lastExecutionLatencyMs: dailyTokenSpeedAcc.lastExecutionLatencyMs,
    dailyTotalTokens: dailyTokenSpeedAcc.dailyTotalTokens,
    dailyPromptTokens: dailyTokenSpeedAcc.dailyPromptTokens,
    dailyCompletionTokens: dailyTokenSpeedAcc.dailyCompletionTokens,
    liveConfirmCalls: dailyTokenSpeedAcc.liveConfirmCalls,
    liveConfirmTokens: dailyTokenSpeedAcc.liveConfirmTokens,
    avgTokensPerLiveConfirm:
      dailyTokenSpeedAcc.liveConfirmCalls > 0
        ? Math.round(dailyTokenSpeedAcc.liveConfirmTokens / dailyTokenSpeedAcc.liveConfirmCalls)
        : 0,
    maxTokensCap: COMPACT_AI_MAX_TOKENS,
    verdictCacheHits: dailyTokenSpeedAcc.verdictCacheHits,
    estimatedTokensSaved: dailyTokenSpeedAcc.estimatedTokensSaved,
    offlineLearningCalls: dailyTokenSpeedAcc.offlineLearningCalls,
    chatCalls: dailyTokenSpeedAcc.chatCalls,
    playbookVersion: playbook.version,
    playbookCompiledAtMs: playbook.compiledAtMs,
    playbookSummary: playbook.summaryNote,
  };
}

interface CachedCompactAiVerdict {
  verdict: 'APPROVE' | 'REJECT';
  stopLossPct: number;
  takeProfitPct: number;
  reason: string;
  providerLabel: string;
  refPriceInr: number;
  cachedAt: number;
  expiresAt: number;
}

const compactAiVerdictCache = new Map<string, CachedCompactAiVerdict>();

async function invokeSingleGeminiAttempt(params: {
  apiKey: string;
  model: string;
  contents: string;
  systemInstruction?: string;
  expectJson?: boolean;
  responseSchema?: Record<string, unknown>;
  enableGoogleSearch?: boolean;
  maxOutputTokens?: number;
  temperature?: number;
  usageCategory?: AiUsageCategory;
  timeoutMs: number;
}): Promise<{
  text: string;
  model: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  groundingChunks: Array<{ web?: { uri?: string; title?: string } }>;
}> {
  const t0 = Date.now();
  const ai = getGeminiClient(params.apiKey);
  const config: Record<string, unknown> = {};
  if (params.systemInstruction) {
    config.systemInstruction = params.systemInstruction;
  }
  if (params.enableGoogleSearch) {
    config.tools = [{ googleSearch: {} }];
  }
  if (params.expectJson && !params.enableGoogleSearch) {
    config.responseMimeType = 'application/json';
    if (params.responseSchema) {
      config.responseSchema = params.responseSchema;
    }
  }
  if (typeof params.maxOutputTokens === 'number' && params.maxOutputTokens > 0) {
    config.maxOutputTokens = params.maxOutputTokens;
  }
  // Pass low temperature on Gemini 2.5 models (skip on Gemini 4 aliases where sampling params are unsupported)
  if (
    typeof params.temperature === 'number' &&
    !/^gemini-4-/i.test(params.model)
  ) {
    config.temperature = params.temperature;
  }

  const requestPromise = ai.models.generateContent({
    model: params.model,
    contents: params.contents,
    config: Object.keys(config).length > 0 ? config : undefined,
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Google Gemini (${params.model}) request timed out after ${params.timeoutMs}ms`)),
      params.timeoutMs
    );
  });

  const resp = await Promise.race([requestPromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });

  const text = (resp.text ?? '').trim();
  if (!text) {
    throw new Error(`Google Gemini (${params.model}) returned empty content.`);
  }

  const latencyMs = Date.now() - t0;
  const usageMeta = (resp as unknown as {
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  }).usageMetadata;
  const estPrompt = Math.ceil(((params.systemInstruction?.length || 0) + params.contents.length) / 4);
  const estCompletion = Math.ceil(text.length / 4);
  const promptTokens = Number(usageMeta?.promptTokenCount) || estPrompt;
  const completionTokens = Number(usageMeta?.candidatesTokenCount) || estCompletion;
  recordAiTokenUsage({
    category: params.usageCategory ?? 'offline_learning',
    promptTokens,
    completionTokens,
    latencyMs,
  });

  const groundingChunks =
    (resp.candidates?.[0]?.groundingMetadata?.groundingChunks as Array<{
      web?: { uri?: string; title?: string };
    }>) || [];

  return { text, model: params.model, latencyMs, promptTokens, completionTokens, groundingChunks };
}

function classifyGeminiCascadeError(err: unknown): {
  kind: 'RPM_429' | 'RPD_DAILY_429' | 'AUTH_ERROR' | 'MODEL_UNAVAILABLE' | 'TRANSIENT';
  cooldownMs: number;
  cleanMessage: string;
} {
  const rawMsg = redactSecretTokens(
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : JSON.stringify(err || 'Gemini error')
  );
  const lower = rawMsg.toLowerCase();
  const statusObj = err as { status?: number; code?: number; statusCode?: number } | null;
  const httpStatus = Number(statusObj?.status ?? statusObj?.code ?? statusObj?.statusCode ?? 0);

  if (
    httpStatus === 404 ||
    /\b404\b/.test(lower) ||
    lower.includes('not_found') ||
    lower.includes('is not found') ||
    lower.includes('not supported for generatecontent')
  ) {
    return {
      kind: 'MODEL_UNAVAILABLE',
      cooldownMs: 10 * 60_000,
      cleanMessage: rawMsg.slice(0, 200),
    };
  }

  const isQuotaOrRateLimit =
    httpStatus === 429 ||
    /\b429\b/.test(lower) ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit') ||
    lower.includes('daily limit') ||
    lower.includes('limit reached');

  if (isQuotaOrRateLimit) {
    const isDaily =
      lower.includes('perday') ||
      lower.includes('per_day') ||
      lower.includes('daily') ||
      lower.includes('rpd') ||
      lower.includes('exceeded your current quota');
    return {
      kind: isDaily ? 'RPD_DAILY_429' : 'RPM_429',
      cooldownMs: isDaily ? 15 * 60_000 : 60_000,
      cleanMessage: rawMsg.slice(0, 200),
    };
  }

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    /\b401\b|\b403\b/.test(lower) ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized')
  ) {
    return {
      kind: 'AUTH_ERROR',
      cooldownMs: 5 * 60_000,
      cleanMessage: rawMsg.slice(0, 200),
    };
  }

  return {
    kind: 'TRANSIENT',
    cooldownMs: 45_000,
    cleanMessage: rawMsg.slice(0, 200),
  };
}

async function callGeminiAiCompletion(params: {
  contents: string;
  systemInstruction?: string;
  expectJson?: boolean;
  responseSchema?: Record<string, unknown>;
  enableGoogleSearch?: boolean;
  maxOutputTokens?: number;
  temperature?: number;
  preferFastModel?: boolean;
  usageCategory?: AiUsageCategory;
  timeoutMs?: number;
}): Promise<{
  text: string;
  model: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  groundingChunks: Array<{ web?: { uri?: string; title?: string } }>;
}> {
  const configuredSlots = resolveGeminiKeyPoolSlots().filter((s) => Boolean(s.apiKey));
  if (configuredSlots.length === 0) {
    throw new Error('No Gemini API keys configured (GEMINI_KEY_1..5 / GEMINI_API_KEY missing in Settings > Secrets).');
  }

  const timeoutMs = params.timeoutMs ?? (params.preferFastModel ? 6_500 : 20_000);
  const now = Date.now();
  const prevTier = geminiPoolActiveTier;
  const prevSlot = geminiPoolActiveSlot;

  let lastErr: Error = new Error('All configured Gemini API keys & model tiers are currently in cooldown.');
  let attemptedAny = false;

  // For ultra-fast live confirmation (preferFastModel: true), prioritize Tier 2 (gemini-2.5-flash)
  // -> Tier 3 (gemini-2.5-flash-lite) -> Tier 1 (gemini-2.5-pro) to minimize latency & token cost!
  const tierOrder = params.preferFastModel
    ? [GEMINI_MODEL_TIERS[1], GEMINI_MODEL_TIERS[2], GEMINI_MODEL_TIERS[0]]
    : [...GEMINI_MODEL_TIERS];

  for (const tierCfg of tierOrder) {
    const modelsToTry = tierCfg.compatFallbackModel
      ? [tierCfg.model, tierCfg.compatFallbackModel]
      : [tierCfg.model];

    for (const slotItem of configuredSlots) {
      if (!slotItem.apiKey) continue;
      if (isGeminiSlotTierInCooldown(slotItem.slot, tierCfg.tier, now)) {
        continue;
      }

      const rt = getOrCreateGeminiKeyRuntime(slotItem.slot, slotItem.fingerprint);

      for (const candidateModel of modelsToTry) {
        attemptedAny = true;
        try {
          const result = await invokeSingleGeminiAttempt({
            apiKey: slotItem.apiKey,
            model: candidateModel,
            contents: params.contents,
            systemInstruction: params.systemInstruction,
            expectJson: params.expectJson,
            responseSchema: params.responseSchema,
            enableGoogleSearch: params.enableGoogleSearch,
            maxOutputTokens: params.maxOutputTokens,
            temperature: params.temperature,
            usageCategory: params.usageCategory,
            timeoutMs,
          });

          // Success! Clear cooldown for this (slot, tier) and record promotion if we climbed back up!
          delete rt.tierCooldowns[tierCfg.tier];
          rt.authCooldownUntil = null;
          rt.lastError = null;
          rt.lastSuccessAt = Date.now();
          rt.lastActiveTier = tierCfg.tier;
          rt.requestsServed += 1;

          const promoted =
            tierCfg.tier < prevTier || (tierCfg.tier === prevTier && slotItem.slot < prevSlot);
          if (promoted) {
            geminiPoolLastRecoveryEvent = `Auto-promoted back to ${tierCfg.label} (${result.model}) · Key ${slotItem.slot}`;
            geminiPoolLastRecoveryAt = Date.now();
          }

          geminiPoolActiveSlot = slotItem.slot;
          geminiPoolActiveTier = tierCfg.tier;
          geminiPoolActiveModel = result.model;
          recordAiProviderSuccess('google', result.model, result.latencyMs);
          return result;
        } catch (err) {
          const classified = classifyGeminiCascadeError(err);
          const failNow = Date.now();
          lastErr = new Error(
            `Gemini ${tierCfg.label} (${candidateModel}) · ${slotItem.label}: ${classified.cleanMessage}`
          );
          rt.lastError = classified.cleanMessage;
          rt.failoverCount += 1;

          if (classified.kind === 'MODEL_UNAVAILABLE') {
            // If this tier has a compatibility fallback alias, try it on the same key before marking tier unavailable
            if (candidateModel !== modelsToTry[modelsToTry.length - 1]) {
              continue;
            }
            rt.tierCooldowns[tierCfg.tier] = {
              cooldownUntil: failNow + classified.cooldownMs,
              kind: 'MODEL_UNAVAILABLE',
              reason: `Model ${candidateModel} unavailable`,
              lastProbedAt: failNow,
            };
            break;
          }

          if (classified.kind === 'AUTH_ERROR') {
            // Key itself failed auth -> skip lower tiers for this bad key & immediately rotate to next key
            rt.authCooldownUntil = failNow + classified.cooldownMs;
            break;
          }

          // 429 RPM / RPD or transient error -> cool down this (slot, tier) and immediately rotate to next key
          rt.tierCooldowns[tierCfg.tier] = {
            cooldownUntil: failNow + classified.cooldownMs,
            kind: classified.kind,
            reason:
              classified.kind === 'RPD_DAILY_429'
                ? '429 Daily Quota Reached'
                : classified.kind === 'RPM_429'
                  ? '429 Rate Limit (60s cooldown)'
                  : 'Transient error',
            lastProbedAt: failNow,
          };
          break;
        }
      }
    }
  }

  // All 5 keys across all 3 tiers are temporarily exhausted or in cooldown -> compute earliest recovery timestamp
  let earliestCooldown: number | null = null;
  for (const tierCfg of GEMINI_MODEL_TIERS) {
    for (const s of configuredSlots) {
      const cdUntil = getGeminiSlotTierCooldownUntil(s.slot, tierCfg.tier, Date.now());
      if (cdUntil && (earliestCooldown === null || cdUntil < earliestCooldown)) {
        earliestCooldown = cdUntil;
      }
    }
  }

  const finalErr = attemptedAny
    ? lastErr
    : new Error(
        `All ${configuredSlots.length} Gemini keys across Tier 1–3 are cooling down after 429 limits (auto-recovery scheduled).`
      );
  recordAiProviderFailure('google', finalErr);
  if (earliestCooldown) {
    dualAiStats.google.quotaExhaustedUntil = earliestCooldown;
    dualAiStats.google.cooldownUntil = earliestCooldown;
    dualAiStats.google.healthState = 'QUOTA_EXHAUSTED';
  }
  throw finalErr;
}

async function runGeminiAutoRecoveryProbe(): Promise<void> {
  if (geminiAutoRecoveryBusy) return;
  const now = Date.now();
  if (now - lastGeminiAutoRecoveryScanAt < 30_000) return;
  lastGeminiAutoRecoveryScanAt = now;

  const configuredSlots = resolveGeminiKeyPoolSlots().filter((s) => Boolean(s.apiKey));
  if (configuredSlots.length === 0) return;

  const firstSlot = configuredSlots[0].slot;
  const allExhausted = !hasAnyReadyGeminiSlotTier(now);
  const isDowngraded = geminiPoolActiveTier > 1 || geminiPoolActiveSlot > firstSlot || allExhausted;
  if (!isDowngraded) return;

  // Find the highest-priority (tier, key) pair whose cooldown JUST expired and hasn't been probed in the last 60s
  let targetTier: GeminiModelTierConfig | null = null;
  let targetSlot: ResolvedGeminiKeySlot | null = null;

  outer: for (const tierCfg of GEMINI_MODEL_TIERS) {
    for (const s of configuredSlots) {
      const isHigher =
        allExhausted ||
        tierCfg.tier < geminiPoolActiveTier ||
        (tierCfg.tier === geminiPoolActiveTier && s.slot < geminiPoolActiveSlot);
      if (!isHigher) continue;
      const rt = getOrCreateGeminiKeyRuntime(s.slot, s.fingerprint);
      if (rt.authCooldownUntil && now < rt.authCooldownUntil) continue;
      const cd = rt.tierCooldowns[tierCfg.tier];
      // Only probe slots that actually had a cooldown which has now expired (never burn quota on healthy/unneeded probes)
      if (cd && now >= cd.cooldownUntil && now - cd.lastProbedAt >= 60_000) {
        targetTier = tierCfg;
        targetSlot = s;
        break outer;
      }
    }
  }

  if (!targetTier || !targetSlot || !targetSlot.apiKey) return;

  geminiAutoRecoveryBusy = true;
  const rt = getOrCreateGeminiKeyRuntime(targetSlot.slot, targetSlot.fingerprint);
  if (rt.tierCooldowns[targetTier.tier]) {
    rt.tierCooldowns[targetTier.tier]!.lastProbedAt = now;
  }

  try {
    const res = await invokeSingleGeminiAttempt({
      apiKey: targetSlot.apiKey,
      model: targetTier.model,
      contents: 'Reply OK.',
      timeoutMs: 10_000,
    });
    delete rt.tierCooldowns[targetTier.tier];
    rt.authCooldownUntil = null;
    rt.lastError = null;
    rt.lastSuccessAt = Date.now();
    rt.lastActiveTier = targetTier.tier;
    geminiPoolActiveSlot = targetSlot.slot;
    geminiPoolActiveTier = targetTier.tier;
    geminiPoolActiveModel = res.model;
    geminiPoolLastRecoveryEvent = `Auto-recovered & promoted to ${targetTier.label} (${res.model}) · Key ${targetSlot.slot}`;
    geminiPoolLastRecoveryAt = Date.now();
    recordAiProviderSuccess('google', res.model, res.latencyMs);
  } catch (err) {
    const classified = classifyGeminiCascadeError(err);
    const failNow = Date.now();
    rt.lastError = classified.cleanMessage;
    if (classified.kind === 'AUTH_ERROR') {
      rt.authCooldownUntil = failNow + classified.cooldownMs;
    } else {
      rt.tierCooldowns[targetTier.tier] = {
        cooldownUntil: failNow + classified.cooldownMs,
        kind: classified.kind,
        reason:
          classified.kind === 'RPD_DAILY_429'
            ? '429 Daily Quota Reached'
            : classified.kind === 'RPM_429'
              ? '429 Rate Limit (60s cooldown)'
              : classified.cleanMessage.slice(0, 80),
        lastProbedAt: failNow,
      };
    }
  } finally {
    geminiAutoRecoveryBusy = false;
  }
}

let cachedNvidiaDiscoveredModels: string[] = [];
let cachedNvidiaDiscoveryAt = 0;
let verifiedNvidiaModel: string | null = null;

async function resolveNvidiaCandidateModels(apiKey: string): Promise<string[]> {
  const now = Date.now();
  const explicitOverride = process.env.NVIDIA_MODEL?.trim();

  // Periodically query NVIDIA NIM /v1/models to discover exact active Nemotron 3 Ultra or best compatible model ID
  if (now - cachedNvidiaDiscoveryAt > 60 * 60_000) {
    cachedNvidiaDiscoveryAt = now;
    try {
      const resp = await ipv4HttpsRequest('https://integrate.api.nvidia.com/v1/models', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        timeoutMs: 6_000,
      });
      if (resp.ok) {
        const parsed = JSON.parse(resp.text) as { data?: Array<{ id?: string }> };
        const ids = (parsed.data ?? [])
          .map((m) => String(m?.id || '').trim())
          .filter(Boolean);
        const nemotron3Ultra = ids.filter((id) => /nemotron[-_]?3[-_]?ultra/i.test(id));
        const nemotron70b = ids.filter((id) => /llama-3\.1-nemotron-70b-instruct/i.test(id));
        const llamaInstruct = ids.filter((id) => /meta\/llama-3\.3-70b-instruct/i.test(id));
        const nemotronUltra = ids.filter(
          (id) => /nemotron.*ultra/i.test(id) && !nemotron3Ultra.includes(id)
        );
        const nemotronSuper = ids.filter(
          (id) => /nemotron.*super/i.test(id) && !nemotron3Ultra.includes(id) && !nemotronUltra.includes(id)
        );
        cachedNvidiaDiscoveredModels = [
          ...nemotron3Ultra,
          ...nemotron70b,
          ...llamaInstruct,
          ...nemotronUltra,
          ...nemotronSuper,
        ].slice(0, 8);
      } else if (resp.status === 401) {
        // Do not lock in empty discovery cache on 401 so a rotated key discovers immediately
        cachedNvidiaDiscoveryAt = 0;
      }
    } catch {
      // Fall back cleanly to static prioritized NIM candidate list
    }
  }

  const ordered = [
    ...(explicitOverride ? [explicitOverride] : []),
    ...(verifiedNvidiaModel ? [verifiedNvidiaModel] : []),
    ...cachedNvidiaDiscoveredModels,
    'nvidia/nemotron-3-ultra',
    'nvidia/llama-3.1-nemotron-70b-instruct',
    'meta/llama-3.3-70b-instruct',
    'nvidia/nemotron-3-ultra-253b-v1',
    'nvidia/llama-3.1-nemotron-ultra-253b-v1',
    'nvidia/llama-3.3-nemotron-super-49b-v1',
    'nvidia/nemotron-3-super-120b-a12b',
  ];

  return Array.from(new Set(ordered.filter(Boolean)));
}

async function callNvidiaAiCompletion(params: {
  systemPrompt: string;
  userPrompt: string;
  expectJson?: boolean;
  maxTokens?: number;
  temperature?: number;
  preferFastModel?: boolean;
  timeoutMs?: number;
  usageCategory?: AiUsageCategory;
}): Promise<{ text: string; model: string; latencyMs: number; promptTokens: number; completionTokens: number }> {
  const apiKey = getNvidiaApiKey();
  if (!apiKey) {
    throw new Error('NVIDIA_API_KEY not configured in server environment.');
  }

  let candidateModels = await resolveNvidiaCandidateModels(apiKey);
  if (params.preferFastModel) {
    // Prioritize lower-latency instruct models ahead of heavy 253B models for sub-second live confirmation
    const fastPreferred = [
      'meta/llama-3.3-70b-instruct',
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'nvidia/llama-3.3-nemotron-super-49b-v1',
    ];
    candidateModels = Array.from(new Set([...fastPreferred, ...candidateModels]));
  }

  let lastErr: Error = new Error('NVIDIA AI request failed.');
  for (const model of candidateModels) {
    const t0 = Date.now();
    try {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
        temperature:
          typeof params.temperature === 'number'
            ? params.temperature
            : params.expectJson
              ? 0.15
              : 0.35,
        max_tokens: params.maxTokens ?? 900,
      };
      if (params.expectJson) {
        payload.response_format = { type: 'json_object' };
      }

      const resp = await ipv4HttpsRequest('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        timeoutMs: params.timeoutMs ?? (params.preferFastModel ? 6_500 : 18_000),
      });

      const latencyMs = Date.now() - t0;
      if (!resp.ok) {
        const snippet = redactSecretTokens(resp.text.slice(0, 220));
        const lowerSnippet = snippet.toLowerCase();
        const isModelAccessFallback =
          resp.status === 404 ||
          resp.status === 400 ||
          resp.status === 422 ||
          (resp.status === 403 &&
            (lowerSnippet.includes('model') ||
              lowerSnippet.includes('not found') ||
              lowerSnippet.includes('entitlement') ||
              lowerSnippet.includes('access') ||
              lowerSnippet.includes('available')));

        if (isModelAccessFallback) {
          if (verifiedNvidiaModel === model) {
            verifiedNvidiaModel = null;
          }
          lastErr = new Error(`NVIDIA model ${model} returned ${resp.status}: ${snippet}`);
          continue;
        }

        if (resp.status === 401) {
          const authErr = new Error(
            `NVIDIA AI HTTP 401 Unauthorized: NVIDIA_API_KEY was rejected or expired on build.nvidia.com. Update NVIDIA_API_KEY in Settings > Secrets and click Check Health.${snippet ? ` (${snippet})` : ''}`
          );
          recordAiProviderFailure('nvidia', authErr);
          throw authErr;
        }

        // Fail fast on 429 / account-level 403 / 5xx so Dual-AI router fails over to Google Gemini immediately
        const err = new Error(`NVIDIA AI HTTP ${resp.status}: ${snippet}`);
        recordAiProviderFailure('nvidia', err);
        throw err;
      }

      const parsed = JSON.parse(resp.text) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawContent = parsed.choices?.[0]?.message?.content?.trim() || '';
      if (!rawContent) {
        throw new Error(`NVIDIA AI returned empty content for ${model}.`);
      }

      const promptTokens =
        Number(parsed.usage?.prompt_tokens) ||
        Math.ceil((params.systemPrompt.length + params.userPrompt.length) / 4);
      const completionTokens =
        Number(parsed.usage?.completion_tokens) || Math.ceil(rawContent.length / 4);
      recordAiTokenUsage({
        category: params.usageCategory ?? 'offline_learning',
        promptTokens,
        completionTokens,
        latencyMs,
      });

      verifiedNvidiaModel = model;
      recordAiProviderSuccess('nvidia', model, latencyMs);
      return { text: rawContent, model, latencyMs, promptTokens, completionTokens };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error('NVIDIA AI error');
      const classified = classifyAiProviderError(lastErr);
      if (classified.kind === 'QUOTA_EXHAUSTED' || classified.kind === 'AUTH_ERROR') {
        recordAiProviderFailure('nvidia', lastErr);
        throw lastErr;
      }
    }
  }
  recordAiProviderFailure('nvidia', lastErr);
  throw lastErr;
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

// ============================================================================
// Firebase RS256 ID Token Verification (Zero IAM Required)
// ============================================================================
let cachedGoogleCerts: Record<string, string> | null = null;
let cachedCertsExpiresAt = 0;

async function getGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedGoogleCerts && now < cachedCertsExpiresAt) {
    return cachedGoogleCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error(`Unable to fetch Firebase signing certificates (${resp.status})`);
  }
  const dateHdr = resp.headers.get('date');
  if (dateHdr) {
    const parsedMs = Date.parse(dateHdr);
    if (!Number.isNaN(parsedMs)) {
      googleClockOffsetMs = parsedMs - Date.now();
    }
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600_000;
  const certs = (await resp.json()) as Record<string, string>;
  cachedGoogleCerts = certs;
  cachedCertsExpiresAt = now + ttlMs;
  return certs;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

async function verifyFirebaseIdToken(idToken: string): Promise<{ uid: string; email?: string }> {
  const segments = idToken.split('.');
  if (segments.length !== 3) {
    throw new Error('Malformed bearer token.');
  }
  const [rawHeader, rawPayload, rawSig] = segments;
  const header = JSON.parse(decodeBase64Url(rawHeader).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    throw new Error('Unsupported token signing algorithm.');
  }

  let certs = await getGooglePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getGooglePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Unknown signing key identifier.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${rawHeader}.${rawPayload}`);
  verifier.end();
  if (!verifier.verify(certPem, decodeBase64Url(rawSig))) {
    throw new Error('Invalid token cryptographic signature.');
  }

  const payload = JSON.parse(decodeBase64Url(rawPayload).toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    email?: string;
  };

  const nowSec = Math.floor((Date.now() + googleClockOffsetMs) / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Token subject missing.');
  }
  if (typeof payload.exp !== 'number' || payload.exp + 300 <= nowSec) {
    throw new Error('Token expired. Please refresh.');
  }

  return { uid: payload.sub, email: payload.email };
}

async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Please sign in with Google.' });
      return;
    }
    const token = authHeader.slice(7).trim();
    const decoded = await verifyFirebaseIdToken(token);
    req.authUid = decoded.uid;
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid authentication token.';
    res.status(401).json({ error: message });
  }
}

// ============================================================================
// Shared Market & Account Models
// ============================================================================
const SUPPORTED_ASSETS: Array<{ base: string; name: string; coindcxPair: string; deltaSymbol: string }> = [
  { base: 'BTC', name: 'Bitcoin', coindcxPair: 'BTCINR', deltaSymbol: 'BTCUSD' },
  { base: 'ETH', name: 'Ethereum', coindcxPair: 'ETHINR', deltaSymbol: 'ETHUSD' },
  { base: 'SOL', name: 'Solana', coindcxPair: 'SOLINR', deltaSymbol: 'SOLUSD' },
  { base: 'XRP', name: 'XRP', coindcxPair: 'XRPINR', deltaSymbol: 'XRPUSD' },
  { base: 'BNB', name: 'BNB', coindcxPair: 'BNBINR', deltaSymbol: 'BNBUSD' },
  { base: 'DOGE', name: 'Dogecoin', coindcxPair: 'DOGEINR', deltaSymbol: 'DOGEUSD' },
  { base: 'ADA', name: 'Cardano', coindcxPair: 'ADAINR', deltaSymbol: 'ADAUSD' },
  { base: 'AVAX', name: 'Avalanche', coindcxPair: 'AVAXINR', deltaSymbol: 'AVAXUSD' },
  { base: 'LINK', name: 'Chainlink', coindcxPair: 'LINKINR', deltaSymbol: 'LINKUSD' },
  { base: 'SUI', name: 'Sui', coindcxPair: 'SUIINR', deltaSymbol: 'SUIUSD' },
  { base: 'LTC', name: 'Litecoin', coindcxPair: 'LTCINR', deltaSymbol: 'LTCUSD' },
  { base: 'DOT', name: 'Polkadot', coindcxPair: 'DOTINR', deltaSymbol: 'DOTUSD' },
];

export interface NormalizedTicker {
  pair: string;
  base: string;
  name: string;
  broker: BrokerProvider;
  marketType?: 'SPOT' | 'FUTURES' | 'OPTIONS';
  lastPriceInr: number;
  bidInr: number;
  askInr: number;
  high24hInr: number;
  low24hInr: number;
  change24hPct: number;
  volume24hInr: number;
  nativePrice?: number;
  quoteCurrency?: 'INR' | 'USD';
}

export interface WalletHoldingItem {
  currency: string;
  available: number;
  locked: number;
  total: number;
  estValueInr: number;
}

export interface BrokerOpenPositionItem {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  size: number;
  entryPrice: number;
  markPrice: number;
  quoteCurrency: 'INR' | 'USD';
  marginInr: number;
  unrealizedPnlInr: number;
}

export interface RealTradeFillItem {
  id: string;
  orderId: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  quoteCurrency: 'INR' | 'USD';
  feeAmount: number;
  timestamp: number;
}

interface RealBrokerSnapshot {
  accountId: string;
  accountHolder: string;
  accountEmail: string;
  inrAvailable: number;
  inrLocked: number;
  totalPortfolioInr: number;
  holdings: WalletHoldingItem[];
  brokerOpenPositions: BrokerOpenPositionItem[];
  byCurrencyAvailable: Record<string, number>;
}

interface CoinDcxMarketSpec {
  coindcx_name: string;
  base_currency_short_name: string;
  target_currency_short_name: string;
  base_currency_precision: number;
  target_currency_precision: number;
  min_quantity: number;
  max_quantity: number;
  max_quantity_market?: number;
  min_notional: number;
  order_types: string[];
  status: string;
}

interface DeltaContractSpec {
  productId: number;
  symbol: string;
  base: string;
  underlyingSymbol: string;
  contractType: string;
  marketType: 'FUTURES' | 'OPTIONS';
  contractValue: number;
  tickSize: number;
  closeUsd: number;
  bestBidUsd: number;
  bestAskUsd: number;
  high24hUsd: number;
  low24hUsd: number;
  change24hPct: number;
  turnoverUsd: number;
}

const DELTA_INDIA_FIXED_USD_INR = 85.0;

let cachedCoinDcxTickers: {
  updatedAt: number;
  usdtInr: number;
  tickers: NormalizedTicker[];
  byMarketPriceInr: Map<string, number>;
} | null = null;
let cachedCoinDcxSpecs: { updatedAt: number; byName: Map<string, CoinDcxMarketSpec> } | null = null;
let cachedDeltaIndiaSpecs: {
  updatedAt: number;
  specs: Map<string, DeltaContractSpec>;
  tickers: NormalizedTicker[];
} | null = null;
let cachedOutboundIp: { ip: string; fetchedAt: number } | null = null;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function floorToPrecision(value: number, precision: number): number {
  const p = Math.max(0, Math.min(8, Math.floor(precision)));
  const factor = 10 ** p;
  return Math.floor((value + 1e-12) * factor) / factor;
}

function roundToPrecision(value: number, precision: number): number {
  const p = Math.max(0, Math.min(8, Math.floor(precision)));
  const factor = 10 ** p;
  return Math.round(value * factor) / factor;
}

// Official Delta Exchange India production REST endpoint (NEVER global api.delta.exchange)
const DELTA_INDIA_BASE_URL = 'https://api.india.delta.exchange';

function getDeltaBaseUrl(): string {
  return DELTA_INDIA_BASE_URL;
}

function getBrokerLabel(broker: BrokerProvider): string {
  if (broker === 'delta_india') return 'Delta Exchange India';
  return 'CoinDCX';
}

function getBrokerFeeSchedule(broker: BrokerProvider): {
  feePct: number;
  gstPct: number;
  tdsPct: number;
  slippagePct: number;
  roundTripBreakEvenPct: number;
} {
  if (broker === 'coindcx') {
    return {
      feePct: 0.2,
      gstPct: 18.0,
      tdsPct: 1.0,
      slippagePct: 0.05,
      roundTripBreakEvenPct: 1.48,
    };
  }
  // Delta Exchange India: INR-settled contracts (0.05% taker fee + 18% GST, 0% Section 194S VDA transfer TDS)
  return {
    feePct: 0.05,
    gstPct: 18.0,
    tdsPct: 0,
    slippagePct: 0.04,
    roundTripBreakEvenPct: 0.2,
  };
}

async function resolveServerOutboundIp(): Promise<string> {
  const explicitStaticIp = process.env.STATIC_OUTBOUND_IP?.trim() || '';
  if (explicitStaticIp && net.isIPv4(explicitStaticIp)) {
    cachedOutboundIp = { ip: explicitStaticIp, fetchedAt: Date.now() };
    return explicitStaticIp;
  }
  // Once locked on the persistent IPv4 interface/proxy, return the locked IPv4 without drift
  if (cachedOutboundIp && net.isIPv4(cachedOutboundIp.ip)) {
    return cachedOutboundIp.ip;
  }
  const endpoints = [
    'https://api.ipify.org?format=json',
    'https://api4.my-ip.io/v2/ip.json',
    'https://api64.ipify.org?format=json',
  ];
  for (const url of endpoints) {
    try {
      const resp = await ipv4HttpsRequest(url, { timeoutMs: 5000 });
      if (resp.ok) {
        const data = JSON.parse(resp.text) as { ip?: string };
        if (data.ip && net.isIPv4(data.ip)) {
          cachedOutboundIp = { ip: data.ip, fetchedAt: Date.now() };
          return data.ip;
        }
      }
    } catch {
      // try next
    }
  }
  if (PRIMARY_LOCAL_IPV4) {
    return PRIMARY_LOCAL_IPV4;
  }
  throw new Error('Could not detect server outbound IPv4 address.');
}

async function syncCoinDcxServerTime(force = false): Promise<void> {
  const now = Date.now();
  if (!force && coindcxLastTimeSyncAt > 0 && now - coindcxLastTimeSyncAt < 90_000) {
    return;
  }
  try {
    const t0 = Date.now();
    const resp = await ipv4HttpsRequest('https://api.coindcx.com/exchange/v1/markets', {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'LaxmiAI-SpotEngine/1.0' },
      timeoutMs: 6_000,
    });
    const t1 = Date.now();
    if (resp.dateHeader) {
      const serverMs = Date.parse(resp.dateHeader);
      if (!Number.isNaN(serverMs)) {
        const midpointMs = t0 + Math.round((t1 - t0) / 2);
        coindcxClockOffsetMs = serverMs - midpointMs;
        coindcxLastTimeSyncAt = t1;
      }
    }
  } catch {
    // Keep existing offset if time probe fails transiently
  }
}

async function syncDeltaServerTime(force = false): Promise<void> {
  const now = Date.now();
  if (!force && deltaIndiaLastTimeSyncAt > 0 && now - deltaIndiaLastTimeSyncAt < 90_000) {
    return;
  }
  const baseUrl = getDeltaBaseUrl();
  const timeEndpoints = [`${baseUrl}/v2/time`, `${baseUrl}/v2/settings`];
  for (const endpoint of timeEndpoints) {
    try {
      const t0 = Date.now();
      const resp = await ipv4HttpsRequest(endpoint, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'laxmiai-rest-client' },
        timeoutMs: 6_000,
      });
      const t1 = Date.now();
      const midpointMs = t0 + Math.round((t1 - t0) / 2);

      let syncedFromBody = false;
      try {
        const parsed = JSON.parse(resp.text) as {
          result?: { server_time?: number | string; timestamp?: number | string } | number | string;
          server_time?: number | string;
          timestamp?: number | string;
        };
        const rawCandidate =
          typeof parsed?.result === 'number' || typeof parsed?.result === 'string'
            ? parsed.result
            : parsed?.result?.server_time ??
              parsed?.result?.timestamp ??
              parsed?.server_time ??
              parsed?.timestamp;
        const rawServerTime = Number(rawCandidate);
        if (Number.isFinite(rawServerTime) && rawServerTime > 0) {
          const serverMs =
            rawServerTime > 1e14
              ? Math.round(rawServerTime / 1000)
              : rawServerTime > 1e11
                ? Math.round(rawServerTime)
                : Math.round(rawServerTime * 1000);
          deltaIndiaClockOffsetMs = serverMs - midpointMs;
          deltaIndiaLastTimeSyncAt = t1;
          syncedFromBody = true;
          return;
        }
      } catch {
        // fall back to HTTP Date header
      }

      if (!syncedFromBody && resp.dateHeader) {
        const serverMs = Date.parse(resp.dateHeader);
        if (!Number.isNaN(serverMs)) {
          deltaIndiaClockOffsetMs = serverMs + 500 - midpointMs;
          deltaIndiaLastTimeSyncAt = t1;
          return;
        }
      }
    } catch {
      // try next time endpoint
    }
  }
}

// ============================================================================
// CoinDCX Public + Authenticated v1 Spot Adapter (All Routed Over Locked IPv4)
// ============================================================================
async function fetchCoinDcxTickers(): Promise<{
  usdtInr: number;
  tickers: NormalizedTicker[];
  byMarketPriceInr: Map<string, number>;
}> {
  const now = Date.now();
  if (cachedCoinDcxTickers && now - cachedCoinDcxTickers.updatedAt < 4_000) {
    return cachedCoinDcxTickers;
  }

  const resp = await ipv4HttpsRequest('https://api.coindcx.com/exchange/ticker', {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': 'LaxmiAI-SpotEngine/1.0' },
    timeoutMs: 12_000,
  });
  if (!resp.ok) {
    if (cachedCoinDcxTickers) return cachedCoinDcxTickers;
    throw new Error(`CoinDCX ticker feed returned HTTP ${resp.status}`);
  }

  const rawList = JSON.parse(resp.text) as Array<{
    market?: string;
    last_price?: string | number;
    bid?: string | number;
    ask?: string | number;
    high?: string | number;
    low?: string | number;
    change_24_hour?: string | number;
    volume?: string | number;
  }>;

  const byMarket = new Map<string, (typeof rawList)[number]>();
  for (const item of rawList) {
    if (item && typeof item.market === 'string') {
      byMarket.set(item.market.toUpperCase(), item);
    }
  }

  const usdtInr = Number(byMarket.get('USDTINR')?.last_price) || 87.5;
  const byMarketPriceInr = new Map<string, number>();
  byMarketPriceInr.set('INR', 1);
  byMarketPriceInr.set('USDT', usdtInr);
  byMarketPriceInr.set('USD', usdtInr);

  for (const [mkt, row] of byMarket.entries()) {
    const px = Number(row.last_price) || 0;
    if (px <= 0) continue;
    if (mkt.endsWith('INR')) {
      const sym = mkt.slice(0, -3);
      byMarketPriceInr.set(sym, px);
    } else if (mkt.endsWith('USDT')) {
      const sym = mkt.slice(0, -4);
      if (!byMarketPriceInr.has(sym)) {
        byMarketPriceInr.set(sym, px * usdtInr);
      }
    }
  }

  const knownNamesByBase = new Map(SUPPORTED_ASSETS.map((a) => [a.base, a.name]));
  const excludedStableBases = new Set([
    'USDT',
    'USDC',
    'DAI',
    'BUSD',
    'TUSD',
    'FDUSD',
    'USDE',
    'PYUSD',
    'INR',
  ]);

  const tickers: NormalizedTicker[] = [];
  for (const [mkt, row] of byMarket.entries()) {
    if (!mkt.endsWith('INR') || mkt.length <= 3) continue;
    const base = mkt.slice(0, -3);
    if (!base || excludedStableBases.has(base) || !/^[A-Z0-9]+$/.test(base)) continue;
    const last = Number(row.last_price) || 0;
    if (last <= 0) continue;

    tickers.push({
      pair: mkt,
      base,
      name: knownNamesByBase.get(base) || base,
      broker: 'coindcx',
      marketType: 'SPOT',
      lastPriceInr: round2(last),
      bidInr: round2(Number(row.bid) || last),
      askInr: round2(Number(row.ask) || last),
      high24hInr: round2(Number(row.high) || last),
      low24hInr: round2(Number(row.low) || last),
      change24hPct: round2(Number(row.change_24_hour) || 0),
      volume24hInr: round2(Number(row.volume) || 0),
      nativePrice: round2(last),
      quoteCurrency: 'INR',
    });
  }

  tickers.sort((a, b) => b.volume24hInr - a.volume24hInr);

  cachedCoinDcxTickers = { updatedAt: now, usdtInr, tickers, byMarketPriceInr };
  return cachedCoinDcxTickers;
}

async function fetchCoinDcxCandlesInr(pair: string, interval = '15m'): Promise<OhlcvCandle[]> {
  const upperPair = pair.trim().toUpperCase();
  const base = upperPair.endsWith('USDT')
    ? upperPair.slice(0, -4)
    : upperPair.endsWith('INR')
      ? upperPair.slice(0, -3)
      : upperPair.endsWith('USD')
        ? upperPair.slice(0, -3)
        : upperPair;
  if (!base) throw new Error(`Invalid CoinDCX pair: ${pair}`);
  const { usdtInr } = await fetchCoinDcxTickers();

  const candidates = [
    { code: `I-${base}_INR`, scale: 1 },
    { code: `B-${base}_USDT`, scale: usdtInr },
  ];

  for (const c of candidates) {
    const url = new URL('https://public.coindcx.com/market_data/candles');
    url.searchParams.set('pair', c.code);
    url.searchParams.set('interval', interval);
    url.searchParams.set('limit', '120');

    const resp = await ipv4HttpsRequest(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'LaxmiAI-SpotEngine/1.0' },
      timeoutMs: 12_000,
    });
    if (!resp.ok) continue;

    let rows: Array<{
      time?: number;
      open?: number;
      high?: number;
      low?: number;
      close?: number;
      volume?: number;
    }> = [];
    try {
      rows = JSON.parse(resp.text);
    } catch {
      continue;
    }

    if (Array.isArray(rows) && rows.length >= 25) {
      return rows
        .filter((r) => Number(r.close) > 0 && Number(r.time) > 0)
        .map((r) => ({
          time: Number(r.time),
          open: round2(Number(r.open) * c.scale),
          high: round2(Number(r.high) * c.scale),
          low: round2(Number(r.low) * c.scale),
          close: round2(Number(r.close) * c.scale),
          volume: round2(Number(r.volume) || 0),
        }))
        .sort((a, b) => a.time - b.time);
    }
  }
  throw new Error(`Unable to fetch live CoinDCX candles for ${pair}`);
}

async function getCoinDcxMarketSpecs(): Promise<Map<string, CoinDcxMarketSpec>> {
  const now = Date.now();
  if (cachedCoinDcxSpecs && now - cachedCoinDcxSpecs.updatedAt < 300_000) {
    return cachedCoinDcxSpecs.byName;
  }
  const resp = await ipv4HttpsRequest('https://api.coindcx.com/exchange/v1/markets_details', {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': 'LaxmiAI-SpotEngine/1.0' },
    timeoutMs: 12_000,
  });
  if (!resp.ok) {
    throw new Error(`CoinDCX markets_details returned HTTP ${resp.status}`);
  }
  const list = JSON.parse(resp.text) as CoinDcxMarketSpec[];
  const byName = new Map<string, CoinDcxMarketSpec>();
  for (const m of list) {
    if (m && typeof m.coindcx_name === 'string') {
      byName.set(m.coindcx_name.toUpperCase(), m);
    }
  }
  cachedCoinDcxSpecs = { updatedAt: now, byName };
  return byName;
}

async function coindcxSignedPost<T>(
  creds: { apiKey: string; apiSecret: string; passphrase?: string },
  endpointPath: string,
  payload: Record<string, unknown>,
  retriedClockSync = false
): Promise<T> {
  await syncCoinDcxServerTime(retriedClockSync);
  const cleanKey = sanitizeRawSecretInput(creds.apiKey);
  const cleanSecret = sanitizeRawSecretInput(creds.apiSecret);
  const timestampMs = Math.round(Date.now() + coindcxClockOffsetMs);
  const bodyObj = { ...payload, timestamp: timestampMs };
  const rawBody = JSON.stringify(bodyObj);
  const signature = crypto
    .createHmac('sha256', cleanSecret)
    .update(rawBody)
    .digest('hex');

  const t0 = Date.now();
  const resp = await ipv4HttpsRequest(`https://api.coindcx.com${endpointPath}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-AUTH-APIKEY': cleanKey,
      'X-AUTH-SIGNATURE': signature,
      'User-Agent': 'LaxmiAI-SpotEngine/1.0',
    },
    body: rawBody,
  });
  const t1 = Date.now();

  if (resp.dateHeader) {
    const serverMs = Date.parse(resp.dateHeader);
    if (!Number.isNaN(serverMs)) {
      const midpointMs = t0 + Math.round((t1 - t0) / 2);
      coindcxClockOffsetMs = serverMs + 500 - midpointMs;
      coindcxLastTimeSyncAt = t1;
    }
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(resp.text);
  } catch {
    parsed = { message: resp.text };
  }

  if (!resp.ok) {
    const errObj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    const codePart = errObj.code ? `[${String(errObj.code)}] ` : '';
    const msgPart =
      typeof errObj.message === 'string'
        ? errObj.message
        : typeof errObj.error === 'string'
          ? errObj.error
          : `CoinDCX rejected request (HTTP ${resp.status})`;
    const errMsg = `${codePart}${msgPart}`.trim();

    if (
      !retriedClockSync &&
      (resp.status === 401 || /timestamp|expired|signature/i.test(errMsg))
    ) {
      await syncCoinDcxServerTime(true);
      return coindcxSignedPost<T>(creds, endpointPath, payload, true);
    }

    if (
      /permission|unauthori|forbidden|403/i.test(errMsg) &&
      (endpointPath ?? '').toString().includes('/orders/')
    ) {
      throw new Error(
        `${errMsg} — Ensure "Spot Trade" permission is enabled on your CoinDCX API Key.`
      );
    }
    throw new Error(errMsg);
  }

  return parsed as T;
}

async function fetchRealCoinDcxAccountSnapshot(creds: {
  apiKey: string;
  apiSecret: string;
}): Promise<RealBrokerSnapshot> {
  const [userInfo, balanceRows, tickerBundle, futuresPositionRows] = await Promise.all([
    coindcxSignedPost<{
      coindcx_id?: string;
      first_name?: string;
      last_name?: string;
      email?: string;
    }>(creds, '/exchange/v1/users/info', {}).catch(() => ({
      coindcx_id: 'Verified',
      first_name: 'CoinDCX',
      last_name: 'Account',
      email: '',
    })),
    coindcxSignedPost<
      Array<{ currency: string; balance: string | number; locked_balance: string | number }>
    >(creds, '/exchange/v1/users/balances', {}),
    fetchCoinDcxTickers(),
    coindcxSignedPost<
      Array<{
        id?: string;
        pair?: string;
        active_pos?: number | string;
        avg_price?: number | string;
        mark_price?: number | string;
        unrealized_pnl?: number | string;
        locked_margin?: number | string;
        initial_margin?: number | string;
        margin_currency_short_name?: string;
      }>
    >(creds, '/exchange/v1/derivatives/futures/positions', {
      page: '1',
      size: '50',
      margin_currency_short_name: ['INR', 'USDT'],
    }).catch(() => []),
  ]);

  const byCurrencyAvailable: Record<string, number> = {};
  const holdings: WalletHoldingItem[] = [];
  let inrAvailable = 0;
  let inrLocked = 0;
  let totalPortfolioInr = 0;

  if (Array.isArray(balanceRows)) {
    for (const r of balanceRows) {
      const sym = String(r.currency || '').toUpperCase();
      const avail = Number(r.balance) || 0;
      const locked = Number(r.locked_balance) || 0;
      const totalUnits = avail + locked;
      byCurrencyAvailable[sym] = avail;

      if (sym === 'INR') {
        inrAvailable = round2(avail);
        inrLocked = round2(locked);
      }

      if (totalUnits > 0) {
        const unitPxInr = tickerBundle.byMarketPriceInr.get(sym) ?? 0;
        const estValueInr = round2(totalUnits * unitPxInr);
        if (sym === 'INR' || estValueInr >= 0.01 || totalUnits > 0) {
          totalPortfolioInr += estValueInr;
          holdings.push({
            currency: sym,
            available: avail,
            locked,
            total: totalUnits,
            estValueInr,
          });
        }
      }
    }
  }

  const brokerOpenPositions: BrokerOpenPositionItem[] = [];
  if (Array.isArray(futuresPositionRows)) {
    const usdtInr = tickerBundle.byMarketPriceInr.get('USDT') ?? 86;
    for (const fp of futuresPositionRows) {
      const rawSize = Number(fp.active_pos) || 0;
      if (Math.abs(rawSize) <= 0 || !fp.pair) continue;
      const marginCur = String(fp.margin_currency_short_name || 'USDT').toUpperCase();
      const fx = marginCur === 'INR' ? 1 : usdtInr;
      const side: 'LONG' | 'SHORT' = rawSize > 0 ? 'LONG' : 'SHORT';
      const sym = String(fp.pair).toUpperCase();
      const entryPrice = round2((Number(fp.avg_price) || 0) * fx);
      const markPrice = round2((Number(fp.mark_price) || Number(fp.avg_price) || 0) * fx);
      const lockedMarginRaw = Number(fp.locked_margin ?? fp.initial_margin ?? 0);
      const estMarginInr =
        lockedMarginRaw > 0
          ? round2(lockedMarginRaw * fx)
          : round2(Math.abs(rawSize) * entryPrice);
      brokerOpenPositions.push({
        id: `${String(fp.id || sym)}_${side}`,
        symbol: sym,
        side,
        size: Math.abs(rawSize),
        entryPrice,
        markPrice,
        quoteCurrency: 'INR',
        marginInr: estMarginInr,
        unrealizedPnlInr: round2((Number(fp.unrealized_pnl) || 0) * fx),
      });
    }
  }

  holdings.sort((a, b) => b.estValueInr - a.estValueInr || b.total - a.total);
  const fullName = [userInfo.first_name, userInfo.last_name].filter(Boolean).join(' ').trim();

  return {
    accountId: String(userInfo.coindcx_id || 'Verified'),
    accountHolder: fullName || 'Verified CoinDCX Trader',
    accountEmail: String(userInfo.email || ''),
    inrAvailable,
    inrLocked,
    totalPortfolioInr: round2(totalPortfolioInr),
    holdings,
    brokerOpenPositions,
    byCurrencyAvailable,
  };
}

async function fetchRealCoinDcxTradeHistory(creds: {
  apiKey: string;
  apiSecret: string;
}): Promise<RealTradeFillItem[]> {
  try {
    const raw = await coindcxSignedPost<
      Array<{
        id?: string | number;
        order_id?: string;
        symbol?: string;
        side?: string;
        quantity?: string | number;
        price?: string | number;
        fee_amount?: string | number;
        timestamp?: number;
      }>
    >(creds, '/exchange/v1/orders/trade_history', { limit: 30 });

    if (!Array.isArray(raw)) return [];
    return raw.slice(0, 30).map((item) => ({
      id: String(item.id || `${item.order_id}_${item.timestamp}`),
      orderId: String(item.order_id || ''),
      symbol: String(item.symbol || ''),
      side: String(item.side || '').toLowerCase() === 'sell' ? 'sell' : 'buy',
      quantity: Number(item.quantity) || 0,
      price: Number(item.price) || 0,
      quoteCurrency: 'INR',
      feeAmount: Number(item.fee_amount) || 0,
      timestamp: Number(item.timestamp) || Date.now(),
    }));
  } catch {
    return [];
  }
}

async function executeRealCoinDcxSpotOrder(
  creds: { apiKey: string; apiSecret: string },
  params: {
    side: 'buy' | 'sell';
    pair: string;
    desiredQuantity: number;
    referencePriceInr: number;
  }
): Promise<{
  orderId: string;
  executedQty: number;
  executedPriceInr: number;
}> {
  const specs = await getCoinDcxMarketSpecs();
  const spec = specs.get(params.pair);
  if (!spec || spec.status !== 'active') {
    throw new Error(`CoinDCX market ${params.pair} is not currently active.`);
  }

  let qty = floorToPrecision(params.desiredQuantity, spec.target_currency_precision);

  if (params.side === 'sell') {
    const snap = await fetchRealCoinDcxAccountSnapshot(creds);
    const heldCoin = snap.byCurrencyAvailable[spec.target_currency_short_name] ?? 0;
    const flooredHeld = floorToPrecision(heldCoin, spec.target_currency_precision);
    if (flooredHeld > 0) {
      qty = Math.min(qty, flooredHeld);
    }
  }

  if (qty < spec.min_quantity) {
    throw new Error(
      `Quantity ${qty} is below CoinDCX minimum (${spec.min_quantity} ${spec.target_currency_short_name}).`
    );
  }

  const notionalInr = qty * params.referencePriceInr;
  if (params.side === 'buy' && notionalInr < spec.min_notional) {
    throw new Error(
      `Order value ₹${round2(notionalInr)} is below CoinDCX ₹${spec.min_notional} minimum.`
    );
  }

  const canMarketOrder =
    (Array.isArray(spec?.order_types) ? spec.order_types : []).includes('market_order') &&
    (!spec?.max_quantity_market || qty <= spec.max_quantity_market);

  const orderPayload: Record<string, unknown> = {
    side: params.side,
    market: params.pair,
    total_quantity: qty,
    client_order_id: `lx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
  };

  if (canMarketOrder) {
    orderPayload.order_type = 'market_order';
  } else {
    orderPayload.order_type = 'limit_order';
    const limitPx =
      params.side === 'buy'
        ? params.referencePriceInr * 1.0025
        : params.referencePriceInr * 0.9975;
    orderPayload.price_per_unit = roundToPrecision(limitPx, spec.base_currency_precision);
  }

  const res = await coindcxSignedPost<{
    orders?: Array<{
      id?: string;
      total_quantity?: number | string;
      avg_price?: number | string;
      price_per_unit?: number | string;
    }>;
  }>(creds, '/exchange/v1/orders/create', orderPayload);

  const created = Array.isArray(res.orders) && res.orders[0] ? res.orders[0] : null;
  const avgPx =
    Number(created?.avg_price) || Number(created?.price_per_unit) || params.referencePriceInr;
  const filledQty = Number(created?.total_quantity) || qty;

  return {
    orderId: String(created?.id || orderPayload.client_order_id),
    executedQty: filledQty,
    executedPriceInr: round2(avgPx),
  };
}

interface CoinDcxFuturesInstrument {
  pair: string;
  base: string;
  marginCurrency: 'INR' | 'USDT';
}

let cachedCoinDcxFuturesInstruments: {
  updatedAt: number;
  byBase: Map<string, CoinDcxFuturesInstrument>;
} | null = null;

async function fetchCoinDcxFuturesInstruments(): Promise<Map<string, CoinDcxFuturesInstrument>> {
  const now = Date.now();
  if (cachedCoinDcxFuturesInstruments && now - cachedCoinDcxFuturesInstruments.updatedAt < 10 * 60_000) {
    return cachedCoinDcxFuturesInstruments.byBase;
  }
  const byBase = new Map<string, CoinDcxFuturesInstrument>();
  try {
    const httpResp = await ipv4HttpsRequest(
      'https://api.coindcx.com/exchange/v1/derivatives/futures/data/active_instruments?margin_currency_short_name[]=INR&margin_currency_short_name[]=USDT',
      {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'LaxmiAI-SpotEngine/1.0' },
        timeoutMs: 8_000,
      }
    );
    const resp = httpResp.ok ? (JSON.parse(httpResp.text) as unknown) : null;
    if (Array.isArray(resp)) {
      for (const rawPair of resp) {
        const pair = String(rawPair || '').trim().toUpperCase();
        // Format: B-BTC_USDT or B-BTC_INR
        const match = /^B-([A-Z0-9]+)_(INR|USDT)$/.exec(pair);
        if (!match) continue;
        const base = match[1];
        const marginCurrency = match[2] === 'INR' ? 'INR' : 'USDT';
        const existing = byBase.get(base);
        // Prefer INR-margined Futures contract when available; otherwise use USDT-margined contract
        if (!existing || (existing.marginCurrency !== 'INR' && marginCurrency === 'INR')) {
          byBase.set(base, { pair, base, marginCurrency });
        }
      }
    }
  } catch {
    // Non-fatal; returns empty map if CoinDCX Futures directory is unreachable
  }
  cachedCoinDcxFuturesInstruments = { updatedAt: now, byBase };
  return byBase;
}

async function executeRealCoinDcxFuturesOrder(
  creds: { apiKey: string; apiSecret: string },
  params: {
    side: 'buy' | 'sell';
    pair: string;
    marginCurrency?: 'INR' | 'USDT';
    desiredInrNotional?: number;
    exactQty?: number;
    leverage?: number;
    referencePriceInr: number;
    reduceOnly?: boolean;
  }
): Promise<{
  orderId: string;
  executedQty: number;
  executedPriceInr: number;
  futuresPair: string;
}> {
  const marginCurrency: 'INR' | 'USDT' =
    params.marginCurrency || (params.pair.endsWith('_INR') ? 'INR' : 'USDT');
  const leverage = Math.max(1, Math.min(5, Math.round(params.leverage || 1)));
  const rawQty =
    params.exactQty && params.exactQty > 0
      ? params.exactQty
      : (params.desiredInrNotional || 0) / Math.max(0.01, params.referencePriceInr);
  const qty = Number(Math.max(0.0001, rawQty).toFixed(4));

  const orderBody: Record<string, unknown> = {
    side: params.side,
    pair: params.pair,
    order_type: 'market_order',
    total_quantity: qty,
    leverage,
    margin_currency_short_name: marginCurrency,
    time_in_force: 'good_till_cancel',
    hidden: false,
    post_only: false,
    notification: 'no_notification',
  };
  if (params.reduceOnly) {
    orderBody.reduce_only = true;
  }

  type CoinDcxFuturesOrderRow = {
    id?: string;
    total_quantity?: number | string;
    avg_price?: number | string;
    price?: number | string;
  };
  const res = await coindcxSignedPost<
    | CoinDcxFuturesOrderRow[]
    | (CoinDcxFuturesOrderRow & { order?: CoinDcxFuturesOrderRow })
  >(creds, '/exchange/v1/derivatives/futures/orders/create', { order: orderBody });

  const first: CoinDcxFuturesOrderRow | undefined = Array.isArray(res)
    ? res[0]
    : res?.order || res;
  const usdtInr = marginCurrency === 'INR' ? 1 : DELTA_INDIA_FIXED_USD_INR;
  const rawAvg = Number(first?.avg_price) || Number(first?.price) || 0;
  const executedPriceInr =
    rawAvg > 0
      ? marginCurrency === 'INR'
        ? round2(rawAvg)
        : round2(rawAvg * usdtInr)
      : round2(params.referencePriceInr);

  return {
    orderId: String(first?.id || `cdx_fut_${Date.now()}`),
    executedQty: Number(first?.total_quantity) || qty,
    executedPriceInr,
    futuresPair: params.pair,
  };
}

// ============================================================================
// Delta Exchange India Public + Authenticated v2 REST Adapter (api.india.delta.exchange)
// ============================================================================
async function getDeltaUsdInrRate(): Promise<number> {
  return DELTA_INDIA_FIXED_USD_INR;
}

async function fetchDeltaTickersAndSpecs(): Promise<{
  usdInr: number;
  tickers: NormalizedTicker[];
  specs: Map<string, DeltaContractSpec>;
}> {
  const now = Date.now();
  const usdInr = await getDeltaUsdInrRate();

  if (cachedDeltaIndiaSpecs && now - cachedDeltaIndiaSpecs.updatedAt < 4_000) {
    return {
      usdInr,
      tickers: cachedDeltaIndiaSpecs.tickers,
      specs: cachedDeltaIndiaSpecs.specs,
    };
  }

  const baseUrl = getDeltaBaseUrl();
  // Fetch ALL tradable Perpetual Futures + Call & Put Options contracts dynamically (zero hardcoded coin filters)
  const url = `${baseUrl}/v2/tickers?contract_types=perpetual_futures,call_options,put_options`;
  const resp = await ipv4HttpsRequest(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': 'laxmiai-rest-client' },
    timeoutMs: 14_000,
  });
  if (!resp.ok) {
    if (cachedDeltaIndiaSpecs) {
      return {
        usdInr,
        tickers: cachedDeltaIndiaSpecs.tickers,
        specs: cachedDeltaIndiaSpecs.specs,
      };
    }
    throw new Error(`Delta Exchange India ticker feed returned HTTP ${resp.status}`);
  }

  const json = JSON.parse(resp.text) as {
    success?: boolean;
    result?: Array<{
      product_id?: number;
      symbol?: string;
      contract_type?: string;
      underlying_asset_symbol?: string;
      contract_value?: string | number;
      tick_size?: string | number;
      close?: string | number;
      mark_price?: string | number;
      high?: string | number;
      low?: string | number;
      ltp_change_24h?: string | number;
      mark_change_24h?: string | number;
      turnover_usd?: string | number;
      quotes?: {
        best_bid?: string | number;
        best_ask?: string | number;
      };
    }>;
  };

  const knownNamesByBase = new Map(SUPPORTED_ASSETS.map((a) => [a.base, a.name]));
  const specs = new Map<string, DeltaContractSpec>();
  const tickers: NormalizedTicker[] = [];
  const rows = Array.isArray(json.result) ? json.result : [];

  for (const row of rows) {
    try {
      if (!row || typeof row !== 'object' || !row.product_id || !row.symbol) continue;
      const symbol = String(row.symbol ?? '').trim().toUpperCase();
      if (!symbol || symbol.length > 36 || !/^[A-Z0-9_\-]+$/.test(symbol)) continue;

      const quotesObj = row.quotes && typeof row.quotes === 'object' ? row.quotes : {};
      const rawClose = Number(row.close) || Number(row.mark_price) || 0;
      const rawBid = Number(quotesObj.best_bid) || 0;
      const rawAsk = Number(quotesObj.best_ask) || 0;
      const closeUsd =
        rawClose > 0 ? rawClose : rawBid > 0 && rawAsk > 0 ? (rawBid + rawAsk) / 2 : 0;
      if (!Number.isFinite(closeUsd) || closeUsd <= 0) continue;

      const bestBidUsd = Number.isFinite(rawBid) && rawBid > 0 ? rawBid : closeUsd;
      const bestAskUsd = Number.isFinite(rawAsk) && rawAsk > 0 ? rawAsk : closeUsd;
      const highUsd = Number(row.high) > 0 ? Number(row.high) : closeUsd;
      const lowUsd = Number(row.low) > 0 ? Number(row.low) : closeUsd;
      const chgPct = Number(row.ltp_change_24h ?? row.mark_change_24h) || 0;
      const turnoverUsd = Number(row.turnover_usd) || 0;
      const parsedCv = Number(row.contract_value);
      const contractValue = Number.isFinite(parsedCv) && parsedCv > 0 ? parsedCv : 0.001;
      const parsedTick = Number(row.tick_size);
      const tickSize = Number.isFinite(parsedTick) && parsedTick > 0 ? parsedTick : 0.01;
      const contractType = String(row.contract_type ?? '').trim().toLowerCase();
      const isOption =
        contractType === 'call_options' ||
        contractType === 'put_options' ||
        /^(C|P)-/.test(symbol);
      const marketType: 'FUTURES' | 'OPTIONS' = isOption ? 'OPTIONS' : 'FUTURES';
      const underlyingSymbol = String(
        row.underlying_asset_symbol ??
          symbol
            .replace(/^(C|P)-/, '')
            .split('-')[0]
            .replace(/USD[T]?$/, '')
      )
        .trim()
        .toUpperCase();
      const friendlyBase = knownNamesByBase.get(underlyingSymbol) || underlyingSymbol || symbol;
      const displayName = isOption
        ? `${friendlyBase} ${contractType === 'put_options' || symbol.startsWith('P-') ? 'Put' : 'Call'} Option`
        : `${friendlyBase} Perpetual`;

      specs.set(symbol, {
        productId: Number(row.product_id),
        symbol,
        base: underlyingSymbol || symbol,
        underlyingSymbol: underlyingSymbol || symbol,
        contractType: contractType || (isOption ? 'call_options' : 'perpetual_futures'),
        marketType,
        contractValue,
        tickSize,
        closeUsd,
        bestBidUsd,
        bestAskUsd,
        high24hUsd: highUsd,
        low24hUsd: lowUsd,
        change24hPct: chgPct,
        turnoverUsd,
      });

      tickers.push({
        pair: symbol,
        base: underlyingSymbol || symbol,
        name: displayName,
        broker: 'delta_india',
        marketType,
        lastPriceInr: round2(closeUsd * usdInr),
        bidInr: round2(bestBidUsd * usdInr),
        askInr: round2(bestAskUsd * usdInr),
        high24hInr: round2(highUsd * usdInr),
        low24hInr: round2(lowUsd * usdInr),
        change24hPct: round2(chgPct),
        volume24hInr: round2(turnoverUsd * usdInr),
        nativePrice: closeUsd,
        quoteCurrency: 'USD',
      });
    } catch {
      // Skip individual malformed Delta Exchange India ticker row without aborting feed
      continue;
    }
  }

  tickers.sort((a, b) => b.volume24hInr - a.volume24hInr);

  cachedDeltaIndiaSpecs = { updatedAt: now, specs, tickers };
  return { usdInr, tickers, specs };
}

async function fetchDeltaCandlesInr(
  symbol: string,
  resolution = '15m'
): Promise<OhlcvCandle[]> {
  const baseUrl = getDeltaBaseUrl();
  const usdInr = await getDeltaUsdInrRate();
  const endSec = Math.floor(Date.now() / 1000);
  const startSec = endSec - 120 * 15 * 60;

  const tryFetch = async (targetSymbol: string): Promise<OhlcvCandle[] | null> => {
    const url = new URL(`${baseUrl}/v2/history/candles`);
    url.searchParams.set('symbol', targetSymbol);
    url.searchParams.set('resolution', resolution);
    url.searchParams.set('start', String(startSec));
    url.searchParams.set('end', String(endSec));

    const resp = await ipv4HttpsRequest(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'laxmiai-rest-client' },
      timeoutMs: 12_000,
    });
    if (!resp.ok) return null;
    const data = JSON.parse(resp.text) as {
      result?: Array<{
        time?: number;
        open?: number;
        high?: number;
        low?: number;
        close?: number;
        volume?: number;
      }>;
    };
    const rows = Array.isArray(data.result) ? data.result : [];
    if (rows.length < 25) return null;
    return rows
      .filter((r) => Number(r.close) > 0 && Number(r.time) > 0)
      .map((r) => ({
        time: Number(r.time) * 1000,
        open: round2(Number(r.open) * usdInr),
        high: round2(Number(r.high) * usdInr),
        low: round2(Number(r.low) * usdInr),
        close: round2(Number(r.close) * usdInr),
        volume: round2(Number(r.volume) || 0),
      }))
      .sort((a, b) => a.time - b.time);
  };

  const direct = await tryFetch(symbol);
  if (direct) return direct;

  // For newly listed Options contracts with thin candle history, fall back to the underlying Perpetual Futures candles
  const upperSym = symbol.toUpperCase();
  if (/^(C|P)-/.test(upperSym)) {
    const underlying = upperSym.replace(/^(C|P)-/, '').split('-')[0];
    if (underlying) {
      const proxyCandles = await tryFetch(`${underlying}USD`);
      if (proxyCandles) return proxyCandles;
    }
  }

  throw new Error(`Insufficient candle history on Delta Exchange India for ${symbol}`);
}

async function deltaSignedRequest<T>(
  creds: { apiKey: string; apiSecret: string; passphrase?: string },
  method: 'GET' | 'POST' | 'DELETE',
  requestPath: string,
  queryParams?: Record<string, string | number>,
  bodyObj?: Record<string, unknown>,
  retriedClockSync = false
): Promise<T> {
  await syncDeltaServerTime(retriedClockSync);
  const baseUrl = getDeltaBaseUrl();
  const cleanKey = sanitizeRawSecretInput(creds.apiKey);
  const cleanSecret = sanitizeRawSecretInput(creds.apiSecret);
  const syncedMs = Date.now() + deltaIndiaClockOffsetMs;
  // Delta Exchange India v2 API requires Unix epoch timestamp in SECONDS
  const timestamp = String(Math.floor(syncedMs / 1000));

  let queryString = '';
  if (queryParams && Object.keys(queryParams).length > 0) {
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(queryParams)) {
      usp.append(k, String(v));
    }
    queryString = `?${usp.toString()}`;
  }

  const payload = bodyObj ? JSON.stringify(bodyObj) : '';
  // Official Delta Exchange India v2 signature: HMAC-SHA256(secret, method + timestamp + path + query_string + payload)
  const signatureData = `${method}${timestamp}${requestPath}${queryString}${payload}`;
  const signature = crypto
    .createHmac('sha256', cleanSecret)
    .update(signatureData)
    .digest('hex');

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'api-key': cleanKey,
    timestamp,
    signature,
    'User-Agent': 'laxmiai-rest-client',
  };
  if (bodyObj) {
    headers['Content-Type'] = 'application/json';
  }

  const t0 = Date.now();
  const resp = await ipv4HttpsRequest(`${baseUrl}${requestPath}${queryString}`, {
    method,
    headers,
    body: bodyObj ? payload : undefined,
  });
  const t1 = Date.now();

  if (resp.dateHeader) {
    const serverMs = Date.parse(resp.dateHeader);
    if (!Number.isNaN(serverMs)) {
      const midpointMs = t0 + Math.round((t1 - t0) / 2);
      deltaIndiaClockOffsetMs = serverMs + 500 - midpointMs;
      deltaIndiaLastTimeSyncAt = t1;
    }
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(resp.text);
  } catch {
    parsed = { error: { code: `HTTP_${resp.status}`, message: resp.text } };
  }

  const obj = parsed as {
    success?: boolean;
    error?: { code?: string; context?: unknown; message?: string } | string;
    message?: string;
    result?: T;
  };

  if (!resp.ok || obj?.success === false) {
    let errDetail = `Delta Exchange India rejected request (HTTP ${resp.status})`;
    let errCode = '';
    if (typeof obj?.error === 'string') {
      errDetail = obj.error;
    } else if (obj?.error && typeof obj?.error === 'object') {
      errCode = String(obj.error.code || '');
      const ctx = obj.error.context ? ` (${JSON.stringify(obj.error.context)})` : '';
      const extraMsg = obj.error.message ? ` - ${obj.error.message}` : '';
      errDetail = `${errCode}${extraMsg}${ctx}`.trim() || errDetail;
    } else if (typeof obj?.message === 'string') {
      errDetail = obj.message;
    }

    if (
      !retriedClockSync &&
      (resp.status === 401 ||
        errCode === 'expired_signature' ||
        /expired_signature|signature|timestamp/i.test(errDetail)) &&
      !/ip_not_whitelisted|unauthorised_ip/i.test(errDetail)
    ) {
      await syncDeltaServerTime(true);
      return deltaSignedRequest<T>(
        creds,
        method,
        requestPath,
        queryParams,
        bodyObj,
        true
      );
    }

    if (
      /unauthorized|forbidden|permission|not_allowed|trade_not_allowed/i.test(errDetail) &&
      (requestPath ?? '').toString().includes('/orders')
    ) {
      throw new Error(
        `${errDetail} — Ensure "Trading / Futures Trade" permission is enabled on your Delta Exchange India API Key.`
      );
    }

    throw new Error(errDetail);
  }

  return (obj.result !== undefined ? obj.result : (parsed as T)) as T;
}

async function fetchRealDeltaAccountSnapshot(
  creds: { apiKey: string; apiSecret: string }
): Promise<RealBrokerSnapshot> {
  const [walletRows, profile, marginedPositions, deltaMkt] = await Promise.all([
    deltaSignedRequest<
      Array<{
        asset_id?: number;
        asset_symbol?: string;
        balance?: string | number;
        available_balance?: string | number;
        blocked_margin?: string | number;
        position_margin?: string | number;
        order_margin?: string | number;
        balance_inr?: string | number;
        available_balance_inr?: string | number;
      }>
    >(creds, 'GET', '/v2/wallet/balances'),
    deltaSignedRequest<{
      id?: number | string;
      userid?: number | string;
      email?: string;
      first_name?: string;
      last_name?: string;
      account_name?: string;
    }>(creds, 'GET', '/v2/profile').catch(() => ({
      id: 'Verified',
      userid: undefined,
      email: '',
      first_name: 'Delta',
      last_name: 'Trader',
      account_name: '',
    })),
    deltaSignedRequest<
      Array<{
        product_id?: number;
        product_symbol?: string;
        size?: number | string;
        entry_price?: string | number;
        margin?: string | number;
        realized_pnl?: string | number;
      }>
    >(creds, 'GET', '/v2/positions/margined').catch(() => []),
    fetchDeltaTickersAndSpecs(),
  ]);

  const usdInr = deltaMkt.usdInr;
  const byCurrencyAvailable: Record<string, number> = {};
  const holdings: WalletHoldingItem[] = [];
  let inrAvailable = 0;
  let inrLocked = 0;
  let totalPortfolioInr = 0;

  if (Array.isArray(walletRows)) {
    for (const w of walletRows) {
      const sym = String(w.asset_symbol || '').toUpperCase();
      const totalBal = Number(w.balance) || 0;
      const availBal = Number(w.available_balance) || 0;
      const blocked =
        Number(w.blocked_margin) ||
        (Number(w.position_margin) || 0) + (Number(w.order_margin) || 0) ||
        Math.max(0, totalBal - availBal);

      byCurrencyAvailable[sym] = availBal;

      let unitInr = 0;
      if (sym === 'INR') {
        unitInr = 1;
      } else if (sym === 'USD' || sym === 'USDT' || sym === 'DETO') {
        unitInr = sym === 'DETO' ? 5 : usdInr;
      } else {
        const spec = deltaMkt.specs.get(`${sym}USD`);
        unitInr = spec ? spec.closeUsd * usdInr : 0;
      }

      const explicitAvailInr =
        w.available_balance_inr !== undefined ? Number(w.available_balance_inr) : availBal * unitInr;
      const explicitTotalInr =
        w.balance_inr !== undefined ? Number(w.balance_inr) : totalBal * unitInr;
      const explicitLockedInr = Math.max(0, explicitTotalInr - explicitAvailInr);

      if (sym === 'INR' || sym === 'USD' || sym === 'USDT') {
        inrAvailable += explicitAvailInr;
        inrLocked += explicitLockedInr;
      }

      if (totalBal > 0 || availBal > 0 || blocked > 0) {
        const estValueInr = round2(explicitTotalInr);
        totalPortfolioInr += estValueInr;
        holdings.push({
          currency: sym,
          available: availBal,
          locked: blocked,
          total: totalBal,
          estValueInr,
        });
      }
    }
  }

  holdings.sort((a, b) => b.estValueInr - a.estValueInr || b.total - a.total);

  const brokerOpenPositions: BrokerOpenPositionItem[] = [];
  if (Array.isArray(marginedPositions)) {
    for (const p of marginedPositions) {
      const rawSize = Number(p.size) || 0;
      if (rawSize === 0) continue;
      const symbol = String(p.product_symbol || '').toUpperCase();
      const spec = deltaMkt.specs.get(symbol);
      const contractVal = spec?.contractValue ?? 1;
      const markUsd = spec?.closeUsd ?? (Number(p.entry_price) || 0);
      const entryUsd = Number(p.entry_price) || 0;
      const marginUsd = Number(p.margin) || 0;
      const side = rawSize > 0 ? 'LONG' : 'SHORT';
      const absLots = Math.abs(rawSize);
      const pnlUsd =
        side === 'LONG'
          ? (markUsd - entryUsd) * absLots * contractVal
          : (entryUsd - markUsd) * absLots * contractVal;

      brokerOpenPositions.push({
        id: `${p.product_id || symbol}_${side}`,
        symbol,
        side,
        size: absLots,
        entryPrice: entryUsd,
        markPrice: markUsd,
        quoteCurrency: 'USD',
        marginInr: round2(marginUsd * usdInr),
        unrealizedPnlInr: round2(pnlUsd * usdInr),
      });
    }
  }

  const fullName =
    [profile.first_name, profile.last_name].filter(Boolean).join(' ').trim() ||
    String(profile.account_name || '').trim() ||
    (profile.email ? String(profile.email).split('@')[0] : 'Verified Delta Trader');

  return {
    accountId: String(profile.id ?? profile.userid ?? 'Verified'),
    accountHolder: fullName,
    accountEmail: String(profile.email || ''),
    inrAvailable: round2(inrAvailable),
    inrLocked: round2(inrLocked),
    totalPortfolioInr: round2(totalPortfolioInr),
    holdings,
    brokerOpenPositions,
    byCurrencyAvailable,
  };
}

async function fetchRealDeltaTradeHistory(
  creds: { apiKey: string; apiSecret: string }
): Promise<RealTradeFillItem[]> {
  try {
    const fills = await deltaSignedRequest<
      Array<{
        id?: number | string;
        order_id?: number | string;
        product_symbol?: string;
        side?: string;
        size?: number | string;
        price?: number | string;
        commission?: number | string;
        created_at?: string;
        timestamp?: number;
      }>
    >(creds, 'GET', '/v2/fills', { page_size: 30 });

    if (!Array.isArray(fills)) return [];
    return fills.slice(0, 30).map((f) => {
      let ts = Date.now();
      if (f.created_at) {
        const parsedTs = Date.parse(f.created_at);
        if (!Number.isNaN(parsedTs)) ts = parsedTs;
      } else if (typeof f.timestamp === 'number') {
        ts = f.timestamp > 1e14 ? Math.floor(f.timestamp / 1000) : f.timestamp;
      }
      return {
        id: String(f.id || `${f.order_id}_${ts}`),
        orderId: String(f.order_id || ''),
        symbol: String(f.product_symbol || ''),
        side: String(f.side || '').toLowerCase() === 'sell' ? 'sell' : 'buy',
        quantity: Number(f.size) || 0,
        price: Number(f.price) || 0,
        quoteCurrency: 'USD',
        feeAmount: Number(f.commission) || 0,
        timestamp: ts,
      };
    });
  } catch {
    return [];
  }
}

async function executeRealDeltaOrder(
  creds: { apiKey: string; apiSecret: string },
  params: {
    side: 'buy' | 'sell';
    symbol: string;
    desiredInrNotional?: number;
    exactLots?: number;
    reduceOnly?: boolean;
    leverage?: number;
    preValidatedSpec?: {
      productId: number;
      contractValue: number;
      marketType: 'FUTURES' | 'OPTIONS';
      usdInr: number;
      refPriceUsd: number;
      leverageAlreadySet?: boolean;
    };
  }
): Promise<{
  orderId: string;
  productId: number;
  lots: number;
  executedBaseQty: number;
  executedPriceInr: number;
  marketType: 'FUTURES' | 'OPTIONS';
}> {
  let usdInr: number;
  let spec: {
    productId: number;
    contractValue: number;
    marketType: 'FUTURES' | 'OPTIONS';
    bestAskUsd: number;
    bestBidUsd: number;
  };

  if (params.preValidatedSpec && params.exactLots && params.exactLots >= 1) {
    // Stage 2 zero-latency fast path: skip ticker/spec HTTP lookup completely
    usdInr = params.preValidatedSpec.usdInr;
    spec = {
      productId: params.preValidatedSpec.productId,
      contractValue: params.preValidatedSpec.contractValue,
      marketType: params.preValidatedSpec.marketType,
      bestAskUsd: params.preValidatedSpec.refPriceUsd,
      bestBidUsd: params.preValidatedSpec.refPriceUsd,
    };
  } else {
    const fetched = await fetchDeltaTickersAndSpecs();
    usdInr = fetched.usdInr;
    const found =
      fetched.specs.get(params.symbol.toUpperCase()) || fetched.specs.get(params.symbol);
    if (!found) {
      throw new Error(`Delta Exchange India contract ${params.symbol} is unavailable.`);
    }
    spec = found;
  }

  const isOption = spec.marketType === 'OPTIONS';
  const effectiveLeverage = isOption
    ? 1
    : Math.max(1, Math.min(5, Math.round(params.leverage || 1)));
  const refUsd = params.side === 'buy' ? spec.bestAskUsd : spec.bestBidUsd;
  const lotNotionalInr = spec.contractValue * refUsd * usdInr;
  // Options buyers pay 1x live option premium; Perpetual Futures margin scales by leverage
  const lotMarginInr = isOption ? lotNotionalInr : lotNotionalInr / effectiveLeverage;

  const lots =
    params.exactLots && params.exactLots >= 1
      ? Math.floor(params.exactLots)
      : Math.floor((params.desiredInrNotional || 0) / Math.max(0.0001, lotMarginInr));

  if (lots < 1) {
    throw new Error(
      `1 contract lot of ${params.symbol} requires ~₹${round2(lotMarginInr)} ${isOption ? 'option premium' : `margin (${effectiveLeverage}x)`}. Increase Investment Amount or let AI pick a lower-lot Futures/Options contract.`
    );
  }

  // Apply AI-scaled safe leverage (1x–5x) on Perpetual Futures before entry (skip if already pre-set in Stage 1 or Options)
  if (!params.reduceOnly && !isOption && !params.preValidatedSpec?.leverageAlreadySet) {
    await deltaSignedRequest(
      creds,
      'POST',
      `/v2/products/${spec.productId}/orders/leverage`,
      undefined,
      { leverage: String(effectiveLeverage) }
    ).catch(() => null);
  }

  const orderBody: Record<string, unknown> = {
    product_id: spec.productId,
    size: lots,
    side: params.side,
    order_type: 'market_order',
    client_order_id: `lx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
  };
  if (params.reduceOnly) {
    orderBody.reduce_only = true;
  }

  const created = await deltaSignedRequest<{
    id?: number | string;
    average_fill_price?: string | number;
    limit_price?: string | number;
    size?: number | string;
  }>(creds, 'POST', '/v2/orders', undefined, orderBody);

  const fillUsd = Number(created?.average_fill_price) || refUsd;
  const filledLots = Number(created?.size) || lots;
  const executedBaseQty = Number((filledLots * spec.contractValue).toFixed(8));

  return {
    orderId: String(created?.id || orderBody.client_order_id),
    productId: spec.productId,
    lots: filledLots,
    executedBaseQty,
    executedPriceInr: round2(fillUsd * usdInr),
    marketType: spec.marketType,
  };
}

// ============================================================================
// Unified Broker Dispatcher (Strictly 2 Brokers: CoinDCX + Delta Exchange India)
// ============================================================================
async function fetchBrokerMarketTickers(broker: BrokerProvider): Promise<NormalizedTicker[]> {
  if (broker === 'coindcx') {
    const { tickers } = await fetchCoinDcxTickers();
    return tickers;
  }
  const { tickers } = await fetchDeltaTickersAndSpecs();
  return tickers;
}

async function fetchBrokerAccountSnapshot(
  broker: BrokerProvider,
  creds: { apiKey: string; apiSecret: string }
): Promise<RealBrokerSnapshot> {
  if (broker === 'coindcx') {
    return fetchRealCoinDcxAccountSnapshot(creds);
  }
  return fetchRealDeltaAccountSnapshot(creds);
}

async function fetchBrokerTradeHistory(
  broker: BrokerProvider,
  creds: { apiKey: string; apiSecret: string }
): Promise<RealTradeFillItem[]> {
  if (broker === 'coindcx') {
    return fetchRealCoinDcxTradeHistory(creds);
  }
  return fetchRealDeltaTradeHistory(creds);
}

const geminiClientCache = new Map<string, GoogleGenAI>();

function getGeminiClient(apiKeyOverride?: string): GoogleGenAI {
  const apiKey = apiKeyOverride || getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_KEY_1..5 / GEMINI_API_KEY missing in Settings > Secrets.');
  }
  const cacheKey = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
  let client = geminiClientCache.get(cacheKey);
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    if (geminiClientCache.size > 12) {
      geminiClientCache.clear();
    }
    geminiClientCache.set(cacheKey, client);
  }
  return client;
}

// ============================================================================
// Quantitative Strategy Ranking & Live Non-Guesswork Signal Scanner (15m Candles)
// ============================================================================
export interface AutoStrategyRanking {
  pair: string;
  archetype: StrategyArchetype;
  title: string;
  category: 'MOST_USED_INSTITUTIONAL' | 'LAXMIAI_PROPRIETARY';
  timeframe: '15m';
  netWinRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  totalNetPnlInr: number;
  tradesCount: number;
  equityCurve: { time: number; equityInr: number }[];
  entryRule: string;
  exitRule: string;
}

const cachedQuantBundleByBroker = new Map<
  string,
  {
    updatedAt: number;
    rankings: AutoStrategyRanking[];
    signals: LiveQuantitativeSignal[];
  }
>();

function parseExecutionMode(raw: unknown, fallback: ExecutionMode = 'AI_AUTO'): ExecutionMode {
  if (
    raw === 'AI_AUTO' ||
    raw === 'INSTITUTIONAL_ONLY' ||
    raw === 'LAXMIAI_QUANT' ||
    raw === 'CAPITAL_SHIELD'
  ) {
    return raw;
  }
  return fallback;
}

async function computeQuantitativeBundle(
  broker: BrokerProvider,
  mode: ExecutionMode,
  capitalPerTradeInr = 10000,
  liveTickersByPair?: Map<string, NormalizedTicker>,
  preferredCoins?: string[]
): Promise<{ rankings: AutoStrategyRanking[]; signals: LiveQuantitativeSignal[] }> {
  const normalizedPreferredCoins = Array.isArray(preferredCoins)
    ? preferredCoins
        .map((c) => String(c || '').trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 6)
    : [];
  const cacheKey = `${broker}:${mode}:${normalizedPreferredCoins.join(',')}`;
  const now = Date.now();
  const cached = cachedQuantBundleByBroker.get(cacheKey);
  if (cached && now - cached.updatedAt < 10_000) {
    return { rankings: cached.rankings, signals: cached.signals };
  }

  const fees = getBrokerFeeSchedule(broker);
  const targetPct = broker === 'coindcx' ? 2.4 : 1.35;
  const stopPct = broker === 'coindcx' ? 1.25 : 0.9;

  const allArchetypes = Object.keys(STRATEGY_CATALOG) as StrategyArchetype[];
  const eligibleArchetypes = allArchetypes.filter((arch) => {
    if (mode === 'INSTITUTIONAL_ONLY') return arch !== 'LAXMIAI_ADAPTIVE_QUANT';
    if (mode === 'LAXMIAI_QUANT') return arch === 'LAXMIAI_ADAPTIVE_QUANT';
    return true;
  });

  const rankings: AutoStrategyRanking[] = [];
  const signals: LiveQuantitativeSignal[] = [];

  // Dynamically discover top-liquidity + top-momentum Spot, Perpetual Futures, and Options contracts directly from live broker feeds (ZERO hardcoded symbol filters)
  const allTickers =
    liveTickersByPair && liveTickersByPair.size > 0
      ? Array.from(liveTickersByPair.values())
      : await fetchBrokerMarketTickers(broker).catch(() => []);

  const selectedMap = new Map<string, NormalizedTicker>();
  // PRIORITY 1: Always scan Local Strategy Playbook preferred coins FIRST (proven winners from recent trades)
  if (normalizedPreferredCoins.length > 0) {
    const prefSet = new Set(normalizedPreferredCoins);
    const preferredTickers = allTickers
      .filter((t) => t.lastPriceInr > 0 && prefSet.has(extractBaseAsset(t.pair)))
      .sort((a, b) => b.volume24hInr - a.volume24hInr);
    for (const tk of preferredTickers.slice(0, 10)) {
      selectedMap.set(tk.pair, tk);
    }
  }

  if (broker === 'delta_india') {
    const futures = allTickers.filter((t) => t.marketType !== 'OPTIONS');
    const options = allTickers.filter((t) => t.marketType === 'OPTIONS' && t.lastPriceInr > 0);
    // Top 18 Perpetual Futures by 24h liquidity/turnover
    for (const tk of futures.slice(0, 18)) {
      selectedMap.set(tk.pair, tk);
    }
    // Top 6 biggest 24h momentum movers across ALL Perpetual Futures
    const futuresMovers = [...futures]
      .filter((t) => t.volume24hInr >= 5_000_000)
      .sort((a, b) => Math.abs(b.change24hPct) - Math.abs(a.change24hPct));
    for (const tk of futuresMovers.slice(0, 6)) {
      selectedMap.set(tk.pair, tk);
    }
    // Small-capital adaptation: always include top 8 lowest-price/lowest-margin liquid Futures so ₹500–₹2000 accounts always have scored affordable contracts
    const lowMarginFutures = [...futures]
      .filter((t) => t.lastPriceInr > 0 && t.volume24hInr >= 1_000_000)
      .sort((a, b) => a.lastPriceInr - b.lastPriceInr);
    for (const tk of lowMarginFutures.slice(0, 8)) {
      selectedMap.set(tk.pair, tk);
    }
    // Top 8 most liquid Call & Put Options contracts
    for (const tk of options.slice(0, 8)) {
      selectedMap.set(tk.pair, tk);
    }
  } else {
    // Top 20 CoinDCX Spot INR coins by 24h volume
    for (const tk of allTickers.slice(0, 20)) {
      selectedMap.set(tk.pair, tk);
    }
    // Top 6 biggest 24h momentum movers across ALL Spot INR coins
    const spotMovers = [...allTickers]
      .filter((t) => t.volume24hInr >= 1_000_000)
      .sort((a, b) => Math.abs(b.change24hPct) - Math.abs(a.change24hPct));
    for (const tk of spotMovers.slice(0, 6)) {
      selectedMap.set(tk.pair, tk);
    }
  }

  const scanTargets = Array.from(selectedMap.values());
  const batchSize = 8;

  for (let i = 0; i < scanTargets.length; i += batchSize) {
    const batch = scanTargets.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (tk) => {
        const pair = tk.pair;
        try {
          const candles =
            broker === 'coindcx'
              ? await fetchCoinDcxCandlesInr(pair, '15m')
              : await fetchDeltaCandlesInr(pair, '15m');

          // Blend real-time ticker quote into the latest forming candle when on matching price scale
          const liveTk = liveTickersByPair?.get(pair) || tk;
          if (liveTk && liveTk.lastPriceInr > 0 && candles.length > 0) {
            const latest = candles[candles.length - 1];
            const scaleDelta = Math.abs(latest.close - liveTk.lastPriceInr) / Math.max(1, latest.close);
            if (scaleDelta < 0.35) {
              latest.close = liveTk.lastPriceInr;
              if (liveTk.lastPriceInr > latest.high) latest.high = liveTk.lastPriceInr;
              if (liveTk.lastPriceInr < latest.low) latest.low = liveTk.lastPriceInr;
            }
          }

          const sig = evaluateLiveQuantitativeSignal(pair, candles, mode);
          signals.push(sig);

          for (const arch of eligibleArchetypes) {
            const meta = STRATEGY_CATALOG[arch];
            const bt = backtestCandleStrategy(
              candles,
              {
                archetype: arch,
                fastPeriod: 9,
                slowPeriod: 21,
                stopLossPct: stopPct,
                targetPct,
                capitalPerTradeInr,
              },
              {
                feePct: fees.feePct,
                gstPct: fees.gstPct,
                tdsPct: fees.tdsPct,
                slippagePct: fees.slippagePct,
              }
            );

            rankings.push({
              pair,
              archetype: arch,
              title: meta.title,
              category: meta.category,
              timeframe: '15m',
              netWinRatePct: bt.netWinRatePct,
              profitFactor: bt.profitFactor,
              maxDrawdownPct: bt.maxDrawdownPct,
              totalNetPnlInr: bt.totalNetPnlInr,
              tradesCount: bt.tradesCount,
              equityCurve: bt.equityCurve,
              entryRule: meta.entryFormula,
              exitRule: meta.exitFormula,
            });
          }
        } catch {
          // skip pair if upstream candle endpoint rate-limited or delisted
        }
      })
    );
  }

  rankings.sort((a, b) => b.profitFactor - a.profitFactor || b.totalNetPnlInr - a.totalNetPnlInr);
  signals.sort((a, b) => b.confluenceScore - a.confluenceScore);

  const topRankings = rankings.slice(0, 15);
  cachedQuantBundleByBroker.set(cacheKey, {
    updatedAt: now,
    rankings: topRankings,
    signals,
  });
  return { rankings: topRankings, signals };
}

// ============================================================================
// Autonomous Per-User Trading Engine State
// ============================================================================
export type EngineLifecycleStatus =
  | 'Initializing'
  | 'Researching'
  | 'Analysing'
  | 'Monitoring'
  | 'Trading Active'
  | 'Target Reached'
  | 'Paused'
  | 'Stopped'
  | 'Error';

export interface ActiveAutoPosition {
  positionId: string;
  sessionId?: string;
  brokerOrderId: string;
  broker: BrokerProvider;
  pair: string;
  direction?: 'LONG' | 'SHORT';
  futuresPair?: string;
  marketType?: 'SPOT' | 'FUTURES' | 'OPTIONS';
  productId?: number;
  lots?: number;
  quantity: number;
  entryPriceInr: number;
  grossBuyInr: number;
  buyFeeGstInr: number;
  stopLossInr: number;
  initialStopLossInr?: number;
  trailingStopActive?: boolean;
  peakPriceInr?: number;
  troughPriceInr?: number;
  maxDrawdownPct?: number;
  peakNetPnlInr?: number;
  lastAiExitCheckAt?: number;
  targetPriceInr: number;
  strategyUsed: string;
  confluenceScore: number;
  openedAt: number;
  entryContext?: EntryMarketContext;
}

export interface AiDecisionLogEntry {
  id: string;
  timestamp: number;
  stage?: 'RESEARCH' | 'INTELLIGENCE' | 'STRATEGY' | 'RISK' | 'EXECUTION' | 'EXIT' | 'SYSTEM';
  regime: string;
  pair: string;
  direction?: 'LONG' | 'SHORT';
  strategy: string;
  confluenceScore: number;
  decision: string;
  reason: string;
  patternMatchTag?: string;
  patternConfidenceDelta?: number;
  triggerDispatchMs?: number;
  executionLatencyMs?: number;
}

export interface ReconciliationLogEntry {
  id: string;
  timestamp: number;
  broker: BrokerProvider;
  status: 'MATCHED' | 'ADJUSTED' | 'WARNING';
  brokerAvailableInr: number;
  appTrackedCapitalInr: number;
  openBrokerPositions: number;
  openAppPositions: number;
  summary: string;
}

export interface PaperOpenPosition {
  id: string;
  pair: string;
  direction?: 'LONG' | 'SHORT';
  strategy: string;
  quantity: number;
  entryPriceInr: number;
  grossBuyInr: number;
  stopLossInr: number;
  targetPriceInr: number;
  openedAt: number;
  currentPriceInr: number;
  unrealizedPnlInr: number;
  troughPriceInr?: number;
  maxDrawdownPct?: number;
  entryContext?: EntryMarketContext;
}

export interface PaperClosedTrade {
  id: string;
  pair: string;
  direction?: 'LONG' | 'SHORT';
  strategy: string;
  entryPriceInr: number;
  exitPriceInr: number;
  quantity: number;
  feesInr: number;
  netPnlInr: number;
  exitReason: string;
  closedAt: number;
}

export interface PaperTradingState {
  enabled: boolean;
  broker: BrokerProvider;
  virtualCapitalInr: number;
  virtualCashInr: number;
  realizedNetPnlInr: number;
  tradesCount: number;
  winsCount: number;
  lastEvaluatedAt: number | null;
  statusNote: string;
  openPosition: PaperOpenPosition | null;
  closedTrades: PaperClosedTrade[];
}

export interface PendingLedgerSyncEvent {
  eventId: string;
  kind: 'OPEN_BUY' | 'CLOSE_SELL';
  sessionId: string;
  positionId: string;
  pair: string;
  direction?: 'LONG' | 'SHORT';
  quantity: number;
  entryPriceInr: number;
  grossBuyInr: number;
  buyFeeGstInr: number;
  stopLossInr: number;
  targetPriceInr: number;
  exitPriceInr: number;
  grossSellInr: number;
  sellFeeGstInr: number;
  sellTdsInr: number;
  netRealizedPnlInr: number;
  brokerOrderId: string;
  brokerLabel: string;
  strategyUsed: string;
  exitReason?: string;
  sessionTargetReached: boolean;
  timestamp: number;
}

interface VerifiedBrokerMeta {
  lastVerifiedAt: number;
  permissions: string[];
  healthStatus: 'Healthy' | 'Degraded' | 'Disconnected';
}

interface PersistedUserVaultRecord {
  activeBroker: BrokerProvider;
  brokerActiveDesired: boolean;
  savedCredsByBroker: Partial<Record<BrokerProvider, EncryptedBrokerCredentials>>;
  verifiedBrokerMeta: Partial<Record<BrokerProvider, VerifiedBrokerMeta>>;
  deletedBrokers: Partial<Record<BrokerProvider, boolean>>;
  lastBalanceByBroker: Partial<Record<BrokerProvider, number>>;
  userDisconnectedManually: boolean;
  updatedAt: number;
}

const PERSISTED_VAULT_DIR = path.resolve(__dirname, '.data');
const PERSISTED_VAULT_FILE = path.resolve(PERSISTED_VAULT_DIR, 'broker-vault.enc.json');
let persistedVaultCache: Record<string, PersistedUserVaultRecord> | null = null;

function readPersistedVaultStore(): Record<string, PersistedUserVaultRecord> {
  if (persistedVaultCache) return persistedVaultCache;
  try {
    if (fs.existsSync(PERSISTED_VAULT_FILE)) {
      const raw = fs.readFileSync(PERSISTED_VAULT_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, PersistedUserVaultRecord>;
      if (parsed && typeof parsed === 'object') {
        persistedVaultCache = parsed;
        return persistedVaultCache;
      }
    }
  } catch {
    // Ignore corrupt/unreadable vault file and initialize cleanly
  }
  persistedVaultCache = {};
  return persistedVaultCache;
}

function writePersistedVaultStore(store: Record<string, PersistedUserVaultRecord>): void {
  persistedVaultCache = store;
  try {
    if (!fs.existsSync(PERSISTED_VAULT_DIR)) {
      fs.mkdirSync(PERSISTED_VAULT_DIR, { recursive: true, mode: 0o700 });
    }
    fs.writeFileSync(PERSISTED_VAULT_FILE, JSON.stringify(store, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Non-fatal if container filesystem is read-only; Firestore /brokerVault still persists envelopes
  }
}

function savePersistedUserVault(st: UserAutoPilotState): void {
  const store = readPersistedVaultStore();
  store[st.uid] = {
    activeBroker: st.activeBroker,
    brokerActiveDesired: !st.userDisconnectedManually && Boolean(
      st.savedCredsByBroker[st.activeBroker] || (!st.deletedBrokers[st.activeBroker] && resolveUserBrokerCredentials(st, st.activeBroker))
    ),
    savedCredsByBroker: { ...st.savedCredsByBroker },
    verifiedBrokerMeta: { ...st.verifiedBrokerMeta },
    deletedBrokers: { ...st.deletedBrokers },
    lastBalanceByBroker: { ...st.lastBalanceByBroker },
    userDisconnectedManually: st.userDisconnectedManually,
    updatedAt: Date.now(),
  };
  writePersistedVaultStore(store);
}

interface UserAutoPilotState {
  uid: string;
  activeBroker: BrokerProvider;
  executionMode: ExecutionMode;
  extraProfitMode: boolean;
  engineStatus: EngineLifecycleStatus;
  agentPipelineStage: string;
  staleDataPaused: boolean;
  lastMarketDataAt: number | null;
  encryptedCreds: EncryptedBrokerCredentials | null;
  savedCredsByBroker: Partial<Record<BrokerProvider, EncryptedBrokerCredentials>>;
  verifiedBrokerMeta: Partial<Record<BrokerProvider, VerifiedBrokerMeta>>;
  deletedBrokers: Partial<Record<BrokerProvider, boolean>>;
  lastBalanceByBroker: Partial<Record<BrokerProvider, number>>;
  lastAutoRestoreAttemptAt: number;
  userDisconnectedManually: boolean;
  userStoppedManually: boolean;
  brokerVerified: boolean;
  maskedApiKey: string;
  brokerAccountId: string;
  accountHolder: string;
  accountEmail: string;
  inrWalletBalance: number;
  inrLockedBalance: number;
  totalPortfolioInr: number;
  lastSyncedAt: number | null;
  holdings: WalletHoldingItem[];
  brokerOpenPositions: BrokerOpenPositionItem[];
  aiRiskProfile: AiDynamicRiskProfile;
  liveQuantSignals: LiveQuantitativeSignal[];
  killSwitchActive: boolean;
  running: boolean;
  busyTick: boolean;
  sessionId: string | null;
  investmentInr: number;
  profitTargetInr: number;
  confirmedNetPnlInr: number;
  currentRegime: string;
  activeStrategyLabel: string;
  statusLabel: string;
  lastScanAt: number;
  lastBrokerTruthSyncAt: number;
  lastError: string | null;
  activePositions: ActiveAutoPosition[];
  aiDecisionLog: AiDecisionLogEntry[];
  pendingEvents: PendingLedgerSyncEvent[];
  reconciliationLogs: ReconciliationLogEntry[];
  paperTrading: PaperTradingState;
  learningSnapshots: LearningSnapshotRecord[];
  learnedPatterns: LearnedPatternRecord[];
  tradeReflections: TradeReflectionRule[];
  pendingLearningSnapshots: LearningSnapshotRecord[];
  pendingLearnedPatterns: LearnedPatternRecord[];
  pendingTradeReflections: TradeReflectionRule[];
  blockedByPenaltyCount: number;
  btcMacroTrend: BtcMacroTrendState;
  lastPatternTrainedAt: number | null;
  lastPatternTrainedProvider: string;
  lastPatternTrainingNote: string;
  patternTrainingBusy: boolean;
  lastRejectedSnapshotByPair: Record<string, number>;
  lastLiveAiEvalAt: number;
  lastLiveAiCandidateSig: string;
  lastPaperAiEvalAt: number;
  lastPaperAiCandidateSig: string;
  // Two-Stage Pre-Analysis Armed Watchlist + Zero-Latency Trigger Engine
  armedWatchlist: ArmedTradePlan[];
  armedTelemetry: ArmedWatchlistTelemetry;
  lastStage1PreAnalysisAt: number;
  stage2FiringIds: Set<string>;
  // Offline/Idle-Compiled Local Strategy Playbook (100% deterministic, zero LLM calls during live trading)
  strategyPlaybook: LocalStrategyPlaybook;
}

interface PersistedLearningMemoryRecord {
  snapshots: LearningSnapshotRecord[];
  patterns: LearnedPatternRecord[];
  reflections?: TradeReflectionRule[];
  blockedByPenaltyCount?: number;
  lastPatternTrainedAt: number | null;
  lastPatternTrainedProvider: string;
  lastPatternTrainingNote: string;
  strategyPlaybook?: LocalStrategyPlaybook;
  updatedAt: number;
}

const PERSISTED_LEARNING_FILE = path.resolve(PERSISTED_VAULT_DIR, 'learning-memory.json');
let persistedLearningCache: Record<string, PersistedLearningMemoryRecord> | null = null;

function readPersistedLearningStore(): Record<string, PersistedLearningMemoryRecord> {
  if (persistedLearningCache) return persistedLearningCache;
  try {
    if (fs.existsSync(PERSISTED_LEARNING_FILE)) {
      const raw = fs.readFileSync(PERSISTED_LEARNING_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, PersistedLearningMemoryRecord>;
      if (parsed && typeof parsed === 'object') {
        persistedLearningCache = parsed;
        return persistedLearningCache;
      }
    }
  } catch {
    // Ignore unreadable cache and rebuild from Firestore hydration
  }
  persistedLearningCache = {};
  return persistedLearningCache;
}

function savePersistedLearningMemory(st: UserAutoPilotState): void {
  const store = readPersistedLearningStore();
  store[st.uid] = {
    snapshots: st.learningSnapshots.slice(0, 500),
    patterns: st.learnedPatterns.slice(0, 32),
    reflections: st.tradeReflections.slice(0, 80),
    blockedByPenaltyCount: st.blockedByPenaltyCount,
    lastPatternTrainedAt: st.lastPatternTrainedAt,
    lastPatternTrainedProvider: st.lastPatternTrainedProvider,
    lastPatternTrainingNote: st.lastPatternTrainingNote,
    strategyPlaybook: st.strategyPlaybook,
    updatedAt: Date.now(),
  };
  persistedLearningCache = store;
  try {
    if (!fs.existsSync(PERSISTED_VAULT_DIR)) {
      fs.mkdirSync(PERSISTED_VAULT_DIR, { recursive: true, mode: 0o700 });
    }
    fs.writeFileSync(PERSISTED_LEARNING_FILE, JSON.stringify(store, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Non-fatal; Firestore /learningSnapshots, /learnedPatterns, and /tradeReflections persist durably
  }
}

const autoPilotByUid = new Map<string, UserAutoPilotState>();
const localStrategyPlaybookCache = new Map<string, LocalStrategyPlaybook>();

function getBrokerSupportedMarkets(broker: BrokerProvider): string[] {
  if (broker === 'coindcx') {
    return ['Spot'];
  }
  return ['Perpetual Futures', 'Options'];
}

function createInitialPaperTradingState(broker: BrokerProvider): PaperTradingState {
  return {
    enabled: false,
    broker,
    virtualCapitalInr: 100000,
    virtualCashInr: 100000,
    realizedNetPnlInr: 0,
    tradesCount: 0,
    winsCount: 0,
    lastEvaluatedAt: null,
    statusNote: 'Isolated virtual wallet ready (₹1,00,000 simulated INR). Never touches real broker funds.',
    openPosition: null,
    closedTrades: [],
  };
}

function getOrCreateAutoPilotState(uid: string): UserAutoPilotState {
  let st = autoPilotByUid.get(uid);
  if (!st) {
    const persistedStore = readPersistedVaultStore();
    const persisted = persistedStore[uid];
    const defaultBroker: BrokerProvider =
      persisted?.activeBroker === 'delta_india' || persisted?.activeBroker === 'coindcx'
        ? persisted.activeBroker
        : getEnvDeltaSecrets() && !getEnvCoinDcxSecrets()
          ? 'delta_india'
          : 'coindcx';
    const fees = getBrokerFeeSchedule(defaultBroker);

    const restoredSavedCreds: Partial<Record<BrokerProvider, EncryptedBrokerCredentials>> = {};
    if (persisted?.savedCredsByBroker) {
      for (const b of ['coindcx', 'delta_india'] as BrokerProvider[]) {
        const env = persisted.savedCredsByBroker[b];
        if (env && env.ivHex && env.authTagHex && env.cipherHex) {
          try {
            decryptBrokerCredentials(env);
            restoredSavedCreds[b] = { ...env, broker: b };
          } catch {
            // Skip unreadable envelope from an older key
          }
        }
      }
    }

    const restoredDeleted: Partial<Record<BrokerProvider, boolean>> = {};
    if (persisted?.deletedBrokers) {
      if (persisted.deletedBrokers.coindcx && !restoredSavedCreds.coindcx) {
        restoredDeleted.coindcx = true;
      }
      if (persisted.deletedBrokers.delta_india && !restoredSavedCreds.delta_india) {
        restoredDeleted.delta_india = true;
      }
    }

    st = {
      uid,
      activeBroker: defaultBroker,
      executionMode: 'AI_AUTO',
      extraProfitMode: false,
      engineStatus: 'Stopped',
      agentPipelineStage: 'Standby',
      staleDataPaused: false,
      lastMarketDataAt: null,
      encryptedCreds: restoredSavedCreds[defaultBroker] || null,
      savedCredsByBroker: restoredSavedCreds,
      verifiedBrokerMeta: persisted?.verifiedBrokerMeta ? { ...persisted.verifiedBrokerMeta } : {},
      deletedBrokers: restoredDeleted,
      lastBalanceByBroker: persisted?.lastBalanceByBroker ? { ...persisted.lastBalanceByBroker } : {},
      lastAutoRestoreAttemptAt: 0,
      userDisconnectedManually: Boolean(persisted?.userDisconnectedManually),
      userStoppedManually: false,
      brokerVerified: false,
      maskedApiKey: restoredSavedCreds[defaultBroker]?.maskedKey || '',
      brokerAccountId: '',
      accountHolder: '',
      accountEmail: '',
      inrWalletBalance: persisted?.lastBalanceByBroker?.[defaultBroker] ?? 0,
      inrLockedBalance: 0,
      totalPortfolioInr: persisted?.lastBalanceByBroker?.[defaultBroker] ?? 0,
      lastSyncedAt: null,
      holdings: [],
      brokerOpenPositions: [],
      aiRiskProfile: computeAiDynamicRiskProfile({
        signals: [],
        mode: 'AI_AUTO',
        roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
        killSwitchActive: false,
        confirmedNetPnlInr: 0,
        investmentInr: 0,
        profitTargetInr: 0,
        broker: defaultBroker,
      }),
      liveQuantSignals: [],
      killSwitchActive: false,
      running: false,
      busyTick: false,
      sessionId: null,
      investmentInr: 0,
      profitTargetInr: 0,
      confirmedNetPnlInr: 0,
      currentRegime: 'Awaiting Broker Verification',
      activeStrategyLabel: 'VWAP + EMA(9/21) & LaxmiAI Quant',
      statusLabel:
        'Connect your CoinDCX or Delta Exchange India API keys to verify your real account and start autonomous trading.',
      lastScanAt: 0,
      lastBrokerTruthSyncAt: 0,
      lastError: null,
      activePositions: [],
      aiDecisionLog: [],
      pendingEvents: [],
      reconciliationLogs: [],
      paperTrading: createInitialPaperTradingState(defaultBroker),
      learningSnapshots: (() => {
        const mem = readPersistedLearningStore()[uid];
        return Array.isArray(mem?.snapshots) ? mem.snapshots.slice(0, 500) : [];
      })(),
      learnedPatterns: (() => {
        const mem = readPersistedLearningStore()[uid];
        return Array.isArray(mem?.patterns) ? mem.patterns.slice(0, 32) : [];
      })(),
      tradeReflections: (() => {
        const mem = readPersistedLearningStore()[uid];
        return Array.isArray(mem?.reflections) ? mem.reflections.slice(0, 80) : [];
      })(),
      pendingLearningSnapshots: [],
      pendingLearnedPatterns: [],
      pendingTradeReflections: [],
      blockedByPenaltyCount: readPersistedLearningStore()[uid]?.blockedByPenaltyCount ?? 0,
      btcMacroTrend: 'NEUTRAL',
      lastPatternTrainedAt: readPersistedLearningStore()[uid]?.lastPatternTrainedAt ?? null,
      lastPatternTrainedProvider:
        readPersistedLearningStore()[uid]?.lastPatternTrainedProvider || 'Standby',
      lastPatternTrainingNote:
        readPersistedLearningStore()[uid]?.lastPatternTrainingNote ||
        `Collecting trade & setup outcomes. Mandatory Pre-Trade Reward/Penalty Audit active; minimum ${MIN_PROMOTION_SAMPLES} verified trades required for statistical pattern promotion.`,
      patternTrainingBusy: false,
      lastRejectedSnapshotByPair: {},
      lastLiveAiEvalAt: 0,
      lastLiveAiCandidateSig: '',
      lastPaperAiEvalAt: 0,
      lastPaperAiCandidateSig: '',
      armedWatchlist: [],
      armedTelemetry: {
        streamMode: 'STANDBY',
        streamConnected: false,
        streamBroker: defaultBroker,
        lastTickAt: null,
        lastPreAnalysisAt: null,
        nextPreAnalysisAt: null,
        lastTriggerDispatchMs: null,
        lastExecutionLatencyMs: null,
        lastTriggeredInstrument: null,
        armedCount: 0,
      },
      lastStage1PreAnalysisAt: 0,
      stage2FiringIds: new Set<string>(),
      strategyPlaybook: normalizeLocalStrategyPlaybook(
        readPersistedLearningStore()[uid]?.strategyPlaybook,
        compileLocalStrategyPlaybookFromMemory({
          patterns: readPersistedLearningStore()[uid]?.patterns || [],
          reflections: readPersistedLearningStore()[uid]?.reflections || [],
          prevVersion: 0,
          providerLabel: 'Deterministic Quant Baseline',
        })
      ),
    };
    localStrategyPlaybookCache.set(uid, st.strategyPlaybook);
    autoPilotByUid.set(uid, st);
  }
  return st;
}

// ============================================================================
// Local Strategy Playbook Cache-First Store & 24-Hour Winning Trade Rebuilder
// ============================================================================

interface ExternalWinningTradeInput {
  id?: string;
  pair: string;
  direction?: TradeDirection;
  strategy?: string;
  netPnlInr: number;
  closedAtMs: number;
  rsiAtEntry?: number;
  volumeRatioAtEntry?: number;
  maxDrawdownPct?: number;
}

/**
 * Guarantees every persisted or cached LocalStrategyPlaybook has valid arrays,
 * numeric ranges, and defaults so legacy disk caches can NEVER throw undefined.includes().
 */
function normalizeLocalStrategyPlaybook(
  raw: Partial<LocalStrategyPlaybook> | null | undefined,
  fallback?: LocalStrategyPlaybook
): LocalStrategyPlaybook {
  const base: LocalStrategyPlaybook = fallback || {
    version: 1,
    compiledAtMs: Date.now(),
    compiledByProvider: 'Deterministic Quant Baseline',
    minEntryConfidence: STRICT_MIN_CONFIRMATION_SCORE,
    minVolumeRatio: 0.88,
    longRsiRange: [44, 73],
    shortRsiRange: [27, 56],
    optimalStopLossPct: 1.2,
    emaRule: 'LONG: EMA9 > EMA21 | SHORT: EMA9 < EMA21',
    allowLong: true,
    allowShort: true,
    preferredCoins: [],
    preferredStrategies: [],
    avoidedMistakeCategories: [],
    winningPatternsCount: 0,
    avoidedTrapsCount: 0,
    activePenaltiesCount: 0,
    activeRewardsCount: 0,
    last24hWindowHours: 24,
    cacheSource: 'MEMORY_CACHE',
    summaryNote: 'Playbook v1 baseline initialized.',
  };

  if (!raw || typeof raw !== 'object') {
    return base;
  }

  const normalizePairRange = (
    val: unknown,
    def: [number, number]
  ): [number, number] => {
    if (
      Array.isArray(val) &&
      val.length >= 2 &&
      Number.isFinite(Number(val[0])) &&
      Number.isFinite(Number(val[1]))
    ) {
      return [Number(val[0]), Number(val[1])];
    }
    return def;
  };

  const normalizeStringList = (val: unknown, def: string[]): string[] =>
    Array.isArray(val)
      ? val.map((x) => String(x ?? '').trim()).filter(Boolean)
      : def;

  return {
    ...base,
    ...raw,
    version: Number.isFinite(Number(raw.version)) && Number(raw.version) > 0 ? Number(raw.version) : base.version,
    compiledAtMs: Number.isFinite(Number(raw.compiledAtMs)) ? Number(raw.compiledAtMs) : base.compiledAtMs,
    compiledByProvider: String(raw.compiledByProvider ?? base.compiledByProvider),
    minEntryConfidence: Number.isFinite(Number(raw.minEntryConfidence))
      ? Number(raw.minEntryConfidence)
      : base.minEntryConfidence,
    minVolumeRatio: Number.isFinite(Number(raw.minVolumeRatio))
      ? Number(raw.minVolumeRatio)
      : base.minVolumeRatio,
    longRsiRange: normalizePairRange(raw.longRsiRange, base.longRsiRange),
    shortRsiRange: normalizePairRange(raw.shortRsiRange, base.shortRsiRange),
    optimalStopLossPct: Number.isFinite(Number(raw.optimalStopLossPct))
      ? Number(raw.optimalStopLossPct)
      : base.optimalStopLossPct,
    emaRule: String(raw.emaRule ?? base.emaRule),
    allowLong: typeof raw.allowLong === 'boolean' ? raw.allowLong : base.allowLong,
    allowShort: typeof raw.allowShort === 'boolean' ? raw.allowShort : base.allowShort,
    preferredCoins: normalizeStringList(raw.preferredCoins, base.preferredCoins),
    preferredStrategies: normalizeStringList(raw.preferredStrategies, base.preferredStrategies),
    avoidedMistakeCategories: normalizeStringList(
      raw.avoidedMistakeCategories,
      base.avoidedMistakeCategories
    ),
    winningPatternsCount: Number.isFinite(Number(raw.winningPatternsCount))
      ? Number(raw.winningPatternsCount)
      : base.winningPatternsCount,
    avoidedTrapsCount: Number.isFinite(Number(raw.avoidedTrapsCount))
      ? Number(raw.avoidedTrapsCount)
      : base.avoidedTrapsCount,
    activePenaltiesCount: Number.isFinite(Number(raw.activePenaltiesCount))
      ? Number(raw.activePenaltiesCount)
      : base.activePenaltiesCount,
    activeRewardsCount: Number.isFinite(Number(raw.activeRewardsCount))
      ? Number(raw.activeRewardsCount)
      : base.activeRewardsCount,
    summaryNote: String(raw.summaryNote ?? base.summaryNote),
  };
}

/**
 * Cache-first accessor prioritized by the backend trading loops (live & paper).
 * 1) Reads hot RAM cache first (<0.1ms, 0 I/O, 0 tokens).
 * 2) Hydrates from persisted disk cache if RAM cache is cold.
 * 3) Compiles deterministically only if both caches are empty/cleared.
 */
function getCachedLocalStrategyPlaybook(st: UserAutoPilotState): {
  playbook: LocalStrategyPlaybook;
  source: 'MEMORY_CACHE' | 'DISK_CACHE' | 'REBUILT_24H';
} {
  const memHit = localStrategyPlaybookCache.get(st.uid);
  if (memHit) {
    const safeMem = normalizeLocalStrategyPlaybook(memHit);
    localStrategyPlaybookCache.set(st.uid, safeMem);
    st.strategyPlaybook = safeMem;
    return {
      playbook: safeMem,
      source: safeMem.cacheSource === 'REBUILT_24H' ? 'REBUILT_24H' : 'MEMORY_CACHE',
    };
  }

  const diskHit = readPersistedLearningStore()[st.uid]?.strategyPlaybook;
  if (diskHit) {
    const hydrated = normalizeLocalStrategyPlaybook({
      ...diskHit,
      cacheSource: diskHit.cacheSource || 'DISK_CACHE',
    });
    localStrategyPlaybookCache.set(st.uid, hydrated);
    st.strategyPlaybook = hydrated;
    return { playbook: hydrated, source: 'DISK_CACHE' };
  }

  const fallback = normalizeLocalStrategyPlaybook(
    compileLocalStrategyPlaybookFromMemory({
      patterns: st.learnedPatterns,
      reflections: st.tradeReflections,
      prevVersion: st.strategyPlaybook?.version ?? 0,
      providerLabel: 'Deterministic Playbook Cache',
    })
  );
  localStrategyPlaybookCache.set(st.uid, fallback);
  st.strategyPlaybook = fallback;
  return { playbook: fallback, source: 'MEMORY_CACHE' };
}

function setCachedLocalStrategyPlaybook(
  st: UserAutoPilotState,
  playbook: LocalStrategyPlaybook
): LocalStrategyPlaybook {
  const safePlaybook = normalizeLocalStrategyPlaybook(playbook);
  localStrategyPlaybookCache.set(st.uid, safePlaybook);
  st.strategyPlaybook = safePlaybook;
  savePersistedLearningMemory(st);
  return safePlaybook;
}

/**
 * Manually clears the user's cached Local Strategy Playbook + compact AI verdict cache
 * and rebuilds a fresh Playbook strictly from the last 24 hours of successful (profitable) trades.
 */
function clearAndRebuildPlaybookFrom24hWins(
  st: UserAutoPilotState,
  external24hTrades: ExternalWinningTradeInput[] = []
): {
  playbook: LocalStrategyPlaybook;
  last24hWinCount: number;
  last24hAvgWinInr: number;
  clearedVerdictCacheEntries: number;
} {
  const nowMs = Date.now();
  const cutoff24hMs = nowMs - 24 * 60 * 60 * 1000;
  const prevVersion = st.strategyPlaybook?.version ?? 0;

  // 1. Explicitly CLEAR existing Local Strategy Playbook cache, armed buffer & stale verdict cache entries
  localStrategyPlaybookCache.delete(st.uid);
  st.armedWatchlist = [];
  st.armedTelemetry.armedCount = 0;

  const uidPrefix = `${st.uid}:`;
  let clearedVerdictCacheEntries = 0;
  for (const key of Array.from(compactAiVerdictCache.keys())) {
    if (key.startsWith(uidPrefix)) {
      compactAiVerdictCache.delete(key);
      clearedVerdictCacheEntries += 1;
    }
  }
  cachedQuantBundleByBroker.clear();

  // 2. Gather & deduplicate ALL successful (netPnlInr > 0) trades from the last 24 hours
  interface Normalized24hWin {
    dedupKey: string;
    pair: string;
    baseAsset: string;
    direction: TradeDirection;
    strategy: string;
    netPnlInr: number;
    closedAtMs: number;
    rsiAtEntry: number | null;
    volumeRatioAtEntry: number | null;
    maxDrawdownPct: number | null;
  }

  const winsByKey = new Map<string, Normalized24hWin>();
  const registerWin = (item: Normalized24hWin) => {
    if (item.netPnlInr <= 0 || item.closedAtMs < cutoff24hMs || !item.pair) return;
    const existing = winsByKey.get(item.dedupKey);
    if (!existing || item.netPnlInr > existing.netPnlInr) {
      winsByKey.set(item.dedupKey, item);
    }
  };

  // Source A: Client-supplied Firestore closed winning trades from last 24h
  for (const ext of external24hTrades) {
    const cleanPair = String(ext.pair || '').trim().toUpperCase();
    const pnl = Number(ext.netPnlInr);
    const ts = Number(ext.closedAtMs);
    if (!cleanPair || !Number.isFinite(pnl) || pnl <= 0 || !Number.isFinite(ts) || ts < cutoff24hMs) {
      continue;
    }
    const cleanStrat = String(ext.strategy || 'LaxmiAI Adaptive Quant')
      .replace(/\s*\[SHORT\]\s*/i, '')
      .trim();
    const dir: TradeDirection =
      ext.direction === 'SHORT' || /\[SHORT\]/i.test(String(ext.strategy || ''))
        ? 'SHORT'
        : 'LONG';
    const minuteBucket = Math.floor(ts / 60_000);
    registerWin({
      dedupKey: ext.id ? `fs_${ext.id}` : `${cleanPair}:${dir}:${minuteBucket}:${Math.round(pnl)}`,
      pair: cleanPair,
      baseAsset: extractBaseAsset(cleanPair),
      direction: dir,
      strategy: cleanStrat || 'LaxmiAI Adaptive Quant',
      netPnlInr: round2(pnl),
      closedAtMs: ts,
      rsiAtEntry:
        typeof ext.rsiAtEntry === 'number' && Number.isFinite(ext.rsiAtEntry)
          ? ext.rsiAtEntry
          : null,
      volumeRatioAtEntry:
        typeof ext.volumeRatioAtEntry === 'number' && Number.isFinite(ext.volumeRatioAtEntry)
          ? ext.volumeRatioAtEntry
          : null,
      maxDrawdownPct:
        typeof ext.maxDrawdownPct === 'number' && Number.isFinite(ext.maxDrawdownPct)
          ? ext.maxDrawdownPct
          : null,
    });
  }

  // Source B: Server learning snapshots (completed live + paper winning trades from last 24h)
  for (const snap of st.learningSnapshots) {
    if (
      (snap.outcomeKind === 'COMPLETED_TRADE' || snap.outcomeKind === 'PAPER_TRADE') &&
      snap.netPnlInr > 0 &&
      snap.recordedAtMs >= cutoff24hMs
    ) {
      const cleanPair = String(snap.pair || '').trim().toUpperCase();
      const dir: TradeDirection = /\[SHORT\]/i.test(snap.strategyUsed || '') ? 'SHORT' : 'LONG';
      const cleanStrat = String(snap.strategyUsed || 'LaxmiAI Adaptive Quant')
        .replace(/\s*\[SHORT\]\s*/i, '')
        .trim();
      const minuteBucket = Math.floor(snap.recordedAtMs / 60_000);
      registerWin({
        dedupKey: `${cleanPair}:${dir}:${minuteBucket}:${Math.round(snap.netPnlInr)}`,
        pair: cleanPair,
        baseAsset: extractBaseAsset(cleanPair),
        direction: dir,
        strategy: cleanStrat || 'LaxmiAI Adaptive Quant',
        netPnlInr: round2(snap.netPnlInr),
        closedAtMs: snap.recordedAtMs,
        rsiAtEntry: Number.isFinite(snap.rsi14) && snap.rsi14 > 0 ? snap.rsi14 : null,
        volumeRatioAtEntry:
          Number.isFinite(snap.volumeRatio) && snap.volumeRatio > 0 ? snap.volumeRatio : null,
        maxDrawdownPct:
          Number.isFinite(snap.maxDrawdownPct) && snap.maxDrawdownPct > 0
            ? snap.maxDrawdownPct
            : null,
      });
    }
  }

  // Source C: Isolated paper trading closed winning trades from last 24h
  for (const pt of st.paperTrading.closedTrades || []) {
    if (pt.netPnlInr > 0 && pt.closedAt >= cutoff24hMs) {
      const cleanPair = String(pt.pair || '').trim().toUpperCase();
      const dir: TradeDirection =
        pt.direction === 'SHORT' || /\[SHORT\]/i.test(pt.strategy || '') ? 'SHORT' : 'LONG';
      const cleanStrat = String(pt.strategy || 'LaxmiAI Adaptive Quant')
        .replace(/\s*\[SHORT\]\s*/i, '')
        .trim();
      const minuteBucket = Math.floor(pt.closedAt / 60_000);
      registerWin({
        dedupKey: `${cleanPair}:${dir}:${minuteBucket}:${Math.round(pt.netPnlInr)}`,
        pair: cleanPair,
        baseAsset: extractBaseAsset(cleanPair),
        direction: dir,
        strategy: cleanStrat || 'LaxmiAI Adaptive Quant',
        netPnlInr: round2(pt.netPnlInr),
        closedAtMs: pt.closedAt,
        rsiAtEntry: null,
        volumeRatioAtEntry: null,
        maxDrawdownPct: null,
      });
    }
  }

  // Source D: Recent 24h REWARD trade reflections (fills RSI/volume stats when available)
  for (const rw of st.tradeReflections) {
    if (rw.ruleType === 'REWARD' && rw.lastNetPnlInr > 0 && rw.recordedAtMs >= cutoff24hMs) {
      const cleanPair = String(rw.pair || '').trim().toUpperCase();
      const cleanStrat = String(rw.strategyUsed || 'LaxmiAI Adaptive Quant')
        .replace(/\s*\[SHORT\]\s*/i, '')
        .trim();
      const minuteBucket = Math.floor(rw.recordedAtMs / 60_000);
      registerWin({
        dedupKey: `${cleanPair}:${rw.direction}:${minuteBucket}:${Math.round(rw.lastNetPnlInr)}`,
        pair: cleanPair,
        baseAsset: rw.baseAsset || extractBaseAsset(cleanPair),
        direction: rw.direction,
        strategy: cleanStrat || 'LaxmiAI Adaptive Quant',
        netPnlInr: round2(rw.lastNetPnlInr),
        closedAtMs: rw.recordedAtMs,
        rsiAtEntry: Number.isFinite(rw.rsiAtEntry) && rw.rsiAtEntry > 0 ? rw.rsiAtEntry : null,
        volumeRatioAtEntry:
          Number.isFinite(rw.volumeRatioAtEntry) && rw.volumeRatioAtEntry > 0
            ? rw.volumeRatioAtEntry
            : null,
        maxDrawdownPct: null,
      });
    }
  }

  const wins24h = Array.from(winsByKey.values()).sort((a, b) => b.closedAtMs - a.closedAtMs);
  const last24hWinCount = wins24h.length;
  const last24hAvgWinInr =
    last24hWinCount > 0
      ? round2(wins24h.reduce((s, w) => s + w.netPnlInr, 0) / last24hWinCount)
      : 0;

  // Start from clean deterministic baseline (respecting active penalty guardrails)
  const baseline = compileLocalStrategyPlaybookFromMemory({
    patterns: st.learnedPatterns,
    reflections: st.tradeReflections,
    prevVersion,
    providerLabel:
      last24hWinCount > 0
        ? `24h Winning Trades Rebuild (${last24hWinCount} wins)`
        : '24h Clean Baseline Rebuild',
  });

  if (last24hWinCount === 0) {
    const cleanBaseline: LocalStrategyPlaybook = {
      ...baseline,
      last24hWinCount: 0,
      last24hAvgWinInr: 0,
      last24hWindowHours: 24,
      builtFrom24hWinsOnly: false,
      cacheSource: 'REBUILT_24H',
      summaryNote: `Playbook v${baseline.version} (Cleared & Rebuilt): 0 winning trades in last 24h — loaded clean baseline (Gate ≥${baseline.minEntryConfidence}%, Vol ≥${baseline.minVolumeRatio.toFixed(2)}x, SL ${baseline.optimalStopLossPct}%).`,
    };
    setCachedLocalStrategyPlaybook(st, cleanBaseline);
    pushAiLog(st, {
      stage: 'INTELLIGENCE',
      regime: st.currentRegime,
      pair: 'PLAYBOOK',
      strategy: `Strategy Playbook v${cleanBaseline.version}`,
      confluenceScore: 100,
      decision: 'PLAYBOOK CACHE REFRESHED',
      reason: cleanBaseline.summaryNote,
    });
    return {
      playbook: cleanBaseline,
      last24hWinCount: 0,
      last24hAvgWinInr: 0,
      clearedVerdictCacheEntries,
    };
  }

  // 3. Derive exact numeric Playbook thresholds from the last 24 hours of successful trades
  const coinWeightMap = new Map<string, number>();
  const stratWeightMap = new Map<string, number>();
  const longRsis: number[] = [];
  const shortRsis: number[] = [];
  const winVolRatios: number[] = [];
  const winDrawdowns: number[] = [];

  for (const w of wins24h) {
    const weight = 1 + Math.min(5, w.netPnlInr / Math.max(10, last24hAvgWinInr || 50));
    if (w.baseAsset) {
      coinWeightMap.set(w.baseAsset, (coinWeightMap.get(w.baseAsset) || 0) + weight);
    }
    if (w.strategy) {
      stratWeightMap.set(w.strategy, (stratWeightMap.get(w.strategy) || 0) + weight);
    }
    if (w.rsiAtEntry !== null) {
      if (w.direction === 'SHORT') shortRsis.push(w.rsiAtEntry);
      else longRsis.push(w.rsiAtEntry);
    }
    if (w.volumeRatioAtEntry !== null) winVolRatios.push(w.volumeRatioAtEntry);
    if (w.maxDrawdownPct !== null) winDrawdowns.push(w.maxDrawdownPct);
  }

  const preferredCoins = Array.from(coinWeightMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([coin]) => coin);

  const preferredStrategies = Array.from(stratWeightMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([name]) => name);

  const longRsiRange: [number, number] =
    longRsis.length >= 2
      ? [
          Math.max(38, Math.min(54, Math.floor(Math.min(...longRsis) - 4))),
          Math.max(62, Math.min(76, Math.ceil(Math.max(...longRsis) + 4))),
        ]
      : baseline.longRsiRange;

  const shortRsiRange: [number, number] =
    shortRsis.length >= 2
      ? [
          Math.max(24, Math.min(38, Math.floor(Math.min(...shortRsis) - 4))),
          Math.max(46, Math.min(60, Math.ceil(Math.max(...shortRsis) + 4))),
        ]
      : baseline.shortRsiRange;

  let minVolumeRatio = baseline.minVolumeRatio;
  if (winVolRatios.length >= 1) {
    const sortedVols = [...winVolRatios].sort((a, b) => a - b);
    const p25Vol = sortedVols[Math.floor(sortedVols.length * 0.25)] ?? sortedVols[0];
    minVolumeRatio = round2(Math.max(0.82, Math.min(1.3, p25Vol * 0.92)));
  }

  let optimalStopLossPct = baseline.optimalStopLossPct;
  if (winDrawdowns.length >= 1) {
    const avgDd = winDrawdowns.reduce((s, d) => s + d, 0) / winDrawdowns.length;
    optimalStopLossPct = round2(Math.max(0.75, Math.min(2.2, avgDd * 1.2)));
  }

  const minEntryConfidence =
    last24hWinCount >= 3 && baseline.activePenaltiesCount === 0
      ? 60
      : baseline.minEntryConfidence;

  const rebuilt: LocalStrategyPlaybook = {
    ...baseline,
    compiledAtMs: nowMs,
    compiledByProvider: `24h Winning Trades Rebuild (${last24hWinCount} wins)`,
    minEntryConfidence,
    minVolumeRatio,
    longRsiRange,
    shortRsiRange,
    optimalStopLossPct,
    preferredCoins: preferredCoins.length > 0 ? preferredCoins : baseline.preferredCoins,
    preferredStrategies:
      preferredStrategies.length > 0 ? preferredStrategies : baseline.preferredStrategies,
    last24hWinCount,
    last24hAvgWinInr,
    last24hWindowHours: 24,
    builtFrom24hWinsOnly: true,
    cacheSource: 'REBUILT_24H',
    summaryNote: `Playbook v${baseline.version} (24h Rebuild · ${last24hWinCount} wins, avg +₹${last24hAvgWinInr.toFixed(2)}): Top [${(preferredCoins.length > 0 ? preferredCoins : ['ALL']).slice(0, 4).join(', ')}] · Gate ≥${minEntryConfidence}%, Vol ≥${minVolumeRatio.toFixed(2)}x, Long RSI ${longRsiRange[0]}–${longRsiRange[1]}, Short RSI ${shortRsiRange[0]}–${shortRsiRange[1]}, SL ${optimalStopLossPct}%.`,
  };

  setCachedLocalStrategyPlaybook(st, rebuilt);
  pushAiLog(st, {
    stage: 'INTELLIGENCE',
    regime: st.currentRegime,
    pair: 'PLAYBOOK',
    strategy: `Strategy Playbook v${rebuilt.version}`,
    confluenceScore: 100,
    decision: `PLAYBOOK REBUILT (${last24hWinCount} 24H WINS)`,
    reason: rebuilt.summaryNote,
    patternMatchTag: `24h Wins: ${last24hWinCount} · Avg +₹${last24hAvgWinInr.toFixed(0)}`,
  });

  return {
    playbook: rebuilt,
    last24hWinCount,
    last24hAvgWinInr,
    clearedVerdictCacheEntries,
  };
}

/**
 * Compiles all learned patterns, winning strategies, reward lessons, and avoided mistake penalties
 * into a fast, zero-LLM Local Strategy Playbook used directly by the live trading scanner.
 */
function compileLocalStrategyPlaybookFromMemory(params: {
  patterns: LearnedPatternRecord[];
  reflections: TradeReflectionRule[];
  prevVersion: number;
  providerLabel: string;
}): LocalStrategyPlaybook {
  const nowMs = Date.now();
  const winningPatterns = params.patterns.filter((p) => p.promotedToLive && p.category === 'WINNING');
  const losingTraps = params.patterns.filter((p) => p.promotedToLive && p.category === 'LOSING_TRAP');
  const activePenalties = params.reflections.filter(
    (r) => r.ruleType === 'PENALTY' && r.activeBlockUntilMs > nowMs
  );
  const activeRewards = params.reflections.filter((r) => r.ruleType === 'REWARD');

  const repeatedMistakeSet = new Set<string>(
    activePenalties
      .filter((p) => p.occurrences >= 2)
      .map((p) => p.mistakeCategory)
  );

  // Adaptive indicator thresholds tuned from historical outcomes (bounded safely so scanner never paralyzes)
  const hasLowVolLosses = repeatedMistakeSet.has('LOW_VOLUME_FALSE_BREAKOUT');
  const hasOverextendedLosses = repeatedMistakeSet.has('OVEREXTENDED_CHASE');
  const hasPrematureShortLosses = repeatedMistakeSet.has('PREMATURE_SHORTING');

  let minEntryConfidence = STRICT_MIN_CONFIRMATION_SCORE; // 62 baseline
  if (activePenalties.length >= 3 && winningPatterns.length === 0) {
    minEntryConfidence = 66;
  } else if (winningPatterns.length >= 2 && activePenalties.length === 0) {
    minEntryConfidence = 60;
  }

  const minVolumeRatio = hasLowVolLosses ? 1.02 : 0.88;
  const longRsiRange: [number, number] = hasOverextendedLosses ? [46, 69] : [44, 73];
  const shortRsiRange: [number, number] = hasPrematureShortLosses ? [29, 51] : [27, 56];

  // Rank preferred strategies & coins from winning rewards & promoted patterns
  const strategyCounts = new Map<string, number>();
  const coinScores = new Map<string, number>();
  for (const rw of activeRewards) {
    const clean = rw.strategyUsed.replace(/\s*\[SHORT\]\s*/i, '').trim();
    if (clean) strategyCounts.set(clean, (strategyCounts.get(clean) || 0) + rw.occurrences);
    if (rw.baseAsset) coinScores.set(rw.baseAsset, (coinScores.get(rw.baseAsset) || 0) + rw.occurrences * 2);
  }
  for (const wp of winningPatterns) {
    if (wp.pairFilter && wp.pairFilter !== 'ALL') {
      coinScores.set(wp.pairFilter, (coinScores.get(wp.pairFilter) || 0) + wp.sampleCount);
    }
  }
  const preferredStrategies = Array.from(strategyCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name]) => name);
  const preferredCoins = Array.from(coinScores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([coin]) => coin);

  const avgWinDd =
    winningPatterns.length > 0
      ? winningPatterns.reduce((s, p) => s + (p.avgMaxDrawdownPct || 0.9), 0) / winningPatterns.length
      : 1.05;
  const optimalStopLossPct = round2(Math.max(0.75, Math.min(2.2, avgWinDd * 1.15)));
  const emaRule = 'LONG: EMA9 > EMA21 | SHORT: EMA9 < EMA21';

  const version = Math.max(1, params.prevVersion + 1);
  const avoidedMistakeCategories = Array.from(repeatedMistakeSet);
  const summaryNote = `Playbook v${version} (${params.providerLabel}): Gate ≥${minEntryConfidence}%, Vol ≥${minVolumeRatio.toFixed(2)}x, Long RSI ${longRsiRange[0]}–${longRsiRange[1]}, Short RSI ${shortRsiRange[0]}–${shortRsiRange[1]}, SL ${optimalStopLossPct}% · ${winningPatterns.length} win patterns, ${activePenalties.length} penalties.`;

  return {
    version,
    compiledAtMs: nowMs,
    compiledByProvider: params.providerLabel,
    minEntryConfidence,
    minVolumeRatio,
    longRsiRange,
    shortRsiRange,
    optimalStopLossPct,
    emaRule,
    allowLong: true,
    allowShort: true,
    preferredCoins,
    preferredStrategies,
    avoidedMistakeCategories,
    winningPatternsCount: winningPatterns.length,
    avoidedTrapsCount: losingTraps.length,
    activePenaltiesCount: activePenalties.length,
    activeRewardsCount: activeRewards.length,
    last24hWindowHours: 24,
    cacheSource: 'MEMORY_CACHE',
    summaryNote,
  };
}

// ============================================================================
// Live Internet Strategy & Market Research Engine (Gemini Google Search Grounding)
// ============================================================================
const liveInternetResearchByBroker = new Map<
  BrokerProvider,
  { updatedAt: number; brief: LiveInternetResearchBrief; inflight?: Promise<LiveInternetResearchBrief | null> }
>();

function getCachedLiveInternetResearch(broker: BrokerProvider): LiveInternetResearchBrief | null {
  return liveInternetResearchByBroker.get(broker)?.brief ?? null;
}

async function getOrRefreshLiveInternetResearch(
  broker: BrokerProvider,
  opts?: { force?: boolean; currentRegimeSummary?: string; btcTrend?: BtcMacroTrendState }
): Promise<LiveInternetResearchBrief | null> {
  const existing = liveInternetResearchByBroker.get(broker);
  const now = Date.now();
  // Cache live internet research for 60 minutes unless explicitly forced (prevents 429 quota burn)
  if (!opts?.force && existing?.brief && now - existing.updatedAt < 60 * 60_000) {
    return existing.brief;
  }
  if (existing?.inflight) {
    return existing.inflight;
  }
  if (!isAiProviderReady('google') && !isAiProviderReady('nvidia')) {
    return existing?.brief ?? null;
  }

  const runPromise = (async (): Promise<LiveInternetResearchBrief | null> => {
    const brokerLabel = getBrokerLabel(broker);
    const btcState = opts?.btcTrend || 'NEUTRAL';
    const prompt = `Search the live internet right now for:
1) Latest Bitcoin (BTC), Ethereum (ETH), and major crypto market macro news, funding/volatility conditions, and current market sentiment today.
2) Proven high-win-rate institutional crypto trading strategies suited for the current market regime (${opts?.currentRegimeSummary || `BTC macro trend: ${btcState}`} on ${brokerLabel}).
3) Weak, noisy, or low-win-rate retail strategies/traps that traders should DISCARD in today's market conditions (e.g., premature counter-trend shorting, low-volume breakouts in sideways chop, chasing overextended RSI candles).

Respond ONLY with a strict valid JSON object (no markdown fences outside JSON) using this exact structure:
{
  "macroBias": "BULLISH" | "BEARISH" | "NEUTRAL" | "DEFENSIVE",
  "marketSummary": "<2 concise sentences summarizing live internet crypto macro news & current regime, max 260 chars>",
  "keyCatalysts": ["<catalyst 1>", "<catalyst 2>", "<catalyst 3>"],
  "adoptedStrategies": [
    {
      "name": "<strategy name>",
      "directionBias": "LONG" | "SHORT" | "BIDIRECTIONAL",
      "expectedWinRate": "<e.g. 62-70% in trending breakouts>",
      "regimeFit": "<e.g. Trending / Confirmed Breakout>",
      "confirmationRules": "<exact multi-indicator confirmation criteria>"
    }
  ],
  "discardedNoise": [
    {
      "name": "<weak/noisy setup name>",
      "reasonDiscarded": "<concise evidence-backed reason to reject this setup>"
    }
  ]
}`;

    const sysInstruction =
      'You are LaxmiAI Live Crypto Strategy Research Scientist. Gather high-win institutional crypto trading setups suited for the current market regime and explicitly discard noisy, low-win setups. Always prioritize capital protection and strict confirmation over trade frequency. Output strict JSON only.';

    let rawText = '';
    let providerLabel = 'Gemini Live Web Search';
    let sources: Array<{ title: string; uri: string }> = [];

    // Primary: Google Gemini with Live Google Search Grounding
    if (isAiProviderReady('google')) {
      try {
        const gemResp = await callGeminiAiCompletion({
          contents: prompt,
          systemInstruction: sysInstruction,
          enableGoogleSearch: true,
          timeoutMs: 22_000,
        });
        rawText = gemResp.text;
        const seenUri = new Set<string>();
        for (const ch of gemResp.groundingChunks) {
          const uri = String(ch?.web?.uri || '').trim();
          if (!uri || !/^https?:\/\//i.test(uri) || seenUri.has(uri)) continue;
          seenUri.add(uri);
          sources.push({
            title: String(ch?.web?.title || uri).trim().slice(0, 90),
            uri,
          });
          if (sources.length >= 6) break;
        }
      } catch {
        // Automatic failover to NVIDIA AI below
        dualAiStats.google.failoverCount += 1;
      }
    }

    // Automatic Failover: NVIDIA AI Strategy & Regime Brief when Gemini is unavailable or quota-exhausted
    if (!rawText && isAiProviderReady('nvidia')) {
      try {
        const nvResp = await callNvidiaAiCompletion({
          systemPrompt: sysInstruction,
          userPrompt: prompt,
          expectJson: true,
          maxTokens: 900,
        });
        rawText = nvResp.text;
        providerLabel = 'NVIDIA AI Strategy Brief (Gemini Failover)';
      } catch {
        // Both failed
      }
    }

    if (!rawText) {
      if (existing?.brief) {
        liveInternetResearchByBroker.set(broker, {
          updatedAt: existing.updatedAt,
          brief: existing.brief,
        });
        return existing.brief;
      }
      liveInternetResearchByBroker.delete(broker);
      return null;
    }

    try {
      const parsed = JSON.parse(extractJsonObject(rawText)) as Partial<LiveInternetResearchBrief>;
      const rawBias = String(parsed.macroBias || 'NEUTRAL').toUpperCase();
      const macroBias: LiveInternetResearchBrief['macroBias'] =
        rawBias === 'BULLISH' ||
        rawBias === 'BEARISH' ||
        rawBias === 'DEFENSIVE' ||
        rawBias === 'NEUTRAL'
          ? rawBias
          : 'NEUTRAL';

      const brief: LiveInternetResearchBrief = {
        updatedAt: Date.now(),
        providerLabel,
        macroBias,
        marketSummary: String(
          parsed.marketSummary || 'Live crypto strategy & regime research completed.'
        ).slice(0, 320),
        keyCatalysts: Array.isArray(parsed.keyCatalysts)
          ? parsed.keyCatalysts
              .map((c) => String(c || '').trim().slice(0, 140))
              .filter(Boolean)
              .slice(0, 4)
          : [],
        adoptedStrategies: Array.isArray(parsed.adoptedStrategies)
          ? parsed.adoptedStrategies
              .filter((s) => s && typeof s.name === 'string')
              .slice(0, 4)
              .map((s) => ({
                name: String(s.name).slice(0, 80),
                directionBias:
                  s.directionBias === 'LONG' || s.directionBias === 'SHORT'
                    ? s.directionBias
                    : 'BIDIRECTIONAL',
                expectedWinRate: String(s.expectedWinRate || 'High-probability confirmed').slice(
                  0,
                  50
                ),
                regimeFit: String(s.regimeFit || 'Trending / Breakout').slice(0, 60),
                confirmationRules: String(
                  s.confirmationRules || 'EMA + VWAP + RSI + Volume expansion (>=75% alignment)'
                ).slice(0, 160),
              }))
          : [],
        discardedNoise: Array.isArray(parsed.discardedNoise)
          ? parsed.discardedNoise
              .filter((d) => d && typeof d.name === 'string')
              .slice(0, 4)
              .map((d) => ({
                name: String(d.name).slice(0, 80),
                reasonDiscarded: String(
                  d.reasonDiscarded || 'Low win-rate noise / choppy whipsaw risk'
                ).slice(0, 160),
              }))
          : [],
        sources,
      };

      liveInternetResearchByBroker.set(broker, { updatedAt: Date.now(), brief });
      return brief;
    } catch {
      if (existing?.brief) {
        liveInternetResearchByBroker.set(broker, {
          updatedAt: existing.updatedAt,
          brief: existing.brief,
        });
        return existing.brief;
      }
      liveInternetResearchByBroker.delete(broker);
      return null;
    }
  })();

  liveInternetResearchByBroker.set(broker, {
    updatedAt: existing?.updatedAt ?? 0,
    brief: existing?.brief ?? {
      updatedAt: now,
      providerLabel: 'Gemini Live Web Search',
      macroBias: 'NEUTRAL',
      marketSummary: 'Refreshing live internet crypto market research...',
      keyCatalysts: [],
      adoptedStrategies: [],
      discardedNoise: [],
      sources: [],
    },
    inflight: runPromise,
  });

  return runPromise;
}

function enqueueLearningSnapshot(
  st: UserAutoPilotState,
  snap: LearningSnapshotRecord,
  triggerPostTradeTraining = false
): void {
  if (st.learningSnapshots.some((s) => s.id === snap.id)) return;
  st.learningSnapshots.unshift(snap);
  if (st.learningSnapshots.length > 500) {
    st.learningSnapshots.length = 500;
  }
  st.pendingLearningSnapshots.push(snap);
  if (st.pendingLearningSnapshots.length > 100) {
    st.pendingLearningSnapshots = st.pendingLearningSnapshots.slice(-100);
  }

  // MANDATORY POST-TRADE REFLECTION (After EVERY Completed Live or Paper Trade)
  // Profitable -> Record Reward Lesson (+trust weight). Loss/SL -> Diagnose root cause & record active Penalty Rule!
  if (snap.outcomeKind === 'COMPLETED_TRADE' || snap.outcomeKind === 'PAPER_TRADE') {
    const inferredDir: TradeDirection = /\[SHORT\]|\bSHORT\b/i.test(
      `${snap.strategyUsed} ${snap.exitReason}`
    )
      ? 'SHORT'
      : 'LONG';
    const reflection = buildTradeReflectionRule({
      pair: snap.pair,
      direction: inferredDir,
      strategyUsed: snap.strategyUsed,
      context: {
        marketType: snap.marketType,
        marketRegime: snap.marketRegime,
        rsi14: snap.rsi14,
        macdHist: snap.macdHist,
        emaAlignment: snap.emaAlignment,
        volumeRatio: snap.volumeRatio,
        spreadPct: snap.spreadPct,
        atrPct: snap.atrPct,
        confluenceScore: snap.confluenceScore,
        hourIst: snap.hourIst,
        timeBucketIst: snap.timeBucketIst,
        entryQuality: snap.entryQuality,
      },
      btcTrendAtEntry: st.btcMacroTrend || 'NEUTRAL',
      netPnlInr: snap.netPnlInr,
      exitReason: snap.exitReason,
      recordedAtMs: snap.recordedAtMs,
    });
    const { rules, merged } = mergeTradeReflectionRule(st.tradeReflections, reflection);
    st.tradeReflections = rules;
    st.pendingTradeReflections = [
      merged,
      ...st.pendingTradeReflections.filter((r) => r.id !== merged.id),
    ].slice(0, 40);

    pushAiLog(st, {
      stage: 'INTELLIGENCE',
      regime: snap.marketRegime,
      pair: snap.pair,
      direction: inferredDir,
      strategy: snap.strategyUsed,
      confluenceScore: Math.round(snap.confluenceScore),
      decision:
        merged.ruleType === 'REWARD'
          ? `REWARD LESSON (+${merged.trustWeightDelta}% TRUST)`
          : `PENALTY RULE RECORDED (${merged.mistakeCategory.replace(/_/g, ' ')})`,
      reason: merged.diagnosis,
      patternMatchTag:
        merged.ruleType === 'REWARD'
          ? `Reward ×${merged.occurrences}`
          : `Penalty Block ×${merged.occurrences}`,
      patternConfidenceDelta: merged.trustWeightDelta,
    });
  }

  savePersistedLearningMemory(st);

  if (triggerPostTradeTraining && !st.patternTrainingBusy) {
    void runPatternLearningLoop(st, { trigger: 'POST_TRADE' });
  }
}

async function runPatternLearningLoop(
  st: UserAutoPilotState,
  opts: { trigger: 'POST_TRADE' | 'PERIODIC' | 'MANUAL' | 'IDLE'; rankings?: AutoStrategyRanking[] }
): Promise<void> {
  if (st.patternTrainingBusy) return;
  // STRICT OFFLINE-ONLY HEAVY LEARNING GUARD:
  // Never run periodic heavy learning loops while live trading is active!
  if (st.running && opts.trigger === 'PERIODIC') {
    return;
  }
  st.patternTrainingBusy = true;
  try {
    const nowMs = Date.now();
    // Refresh macro internet strategy brief ONLY during Idle/Manual learning when stale (>2h) — NEVER during live trading!
    if ((opts.trigger === 'IDLE' || opts.trigger === 'PERIODIC' || opts.trigger === 'MANUAL') && !st.running) {
      const cachedWeb = getCachedLiveInternetResearch(st.activeBroker);
      if (!cachedWeb || nowMs - cachedWeb.updatedAt >= 2 * 60 * 60_000) {
        void getOrRefreshLiveInternetResearch(st.activeBroker, {
          btcTrend: st.btcMacroTrend,
          currentRegimeSummary: `Offline Playbook Learning · BTC ${st.btcMacroTrend}`,
        }).catch(() => null);
      }
    }

    let rankings = opts.rankings ?? [];
    if (rankings.length === 0 && !st.running) {
      try {
        const bundle = await computeQuantitativeBundle(
          st.activeBroker,
          st.executionMode,
          Math.max(1000, st.investmentInr || 10000)
        );
        rankings = bundle.rankings;
      } catch {
        rankings = [];
      }
    }

    const basePatterns = discoverPatternsDeterministically({
      snapshots: st.learningSnapshots,
      existingPatterns: st.learnedPatterns,
      rankings,
      nowMs,
    });

    // If live trading is currently active (e.g. POST_TRADE after 1 trade closed), update the Local Strategy Playbook
    // deterministically with 0 LLM tokens so zero latency or token waste enters the live trading loop!
    // Heavy LLM reflection runs automatically as soon as trading is stopped/idle.
    if (basePatterns.length === 0 || st.running) {
      if (basePatterns.length > 0) {
        st.learnedPatterns = basePatterns;
        st.pendingLearnedPatterns = basePatterns;
      }
      st.lastPatternTrainedAt = nowMs;
      st.lastPatternTrainedProvider = 'Quant Memory Engine (0-Token Live Sync)';
      st.lastPatternTrainingNote = st.running
        ? `Updated Playbook v${(st.strategyPlaybook?.version ?? 0) + 1} deterministically (0 tokens while live trading; full AI reflection runs when stopped).`
        : `Analysed ${st.learningSnapshots.length} stored snapshot${st.learningSnapshots.length === 1 ? '' : 's'}. Local Strategy Playbook compiled for ultra-fast live filtering.`;
      setCachedLocalStrategyPlaybook(
        st,
        compileLocalStrategyPlaybookFromMemory({
          patterns: st.learnedPatterns,
          reflections: st.tradeReflections,
          prevVersion: st.strategyPlaybook?.version ?? 0,
          providerLabel: 'Deterministic Playbook Compiler',
        })
      );
      return;
    }

    let providerLabel = 'Deterministic Quant Memory';
    let finalPatterns = basePatterns;

    // OFFLINE-ONLY Dual AI Pattern & Playbook Refinement (runs ONLY when trading is stopped/idle!)
    // Strictly refines human-readable titles/insights while deterministic guardrails lock sampleCount, promotedToLive, confidenceDelta & sizeMultiplier!
    const topForAi = basePatterns.slice(0, 10).map((p) => ({
      signatureKey: p.signatureKey,
      category: p.category,
      status: p.status,
      sampleCount: p.sampleCount,
      winRatePct: p.winRatePct,
      avgNetPnlInr: p.avgNetPnlInr,
      avgMaxDrawdownPct: p.avgMaxDrawdownPct,
      marketType: p.marketType,
      marketRegime: p.marketRegime,
      pairFilter: p.pairFilter,
      timeBucketIst: p.timeBucketIst,
      defaultTitle: p.title,
    }));

    const aiSysPrompt = `You are LaxmiAI's Quantitative Pattern Discovery Scientist.
Analyze deterministic trade-outcome clusters from real user trades.
For each cluster signatureKey, return a concise, sharp trading title (<= 75 chars) and actionable 1-sentence insight (<= 200 chars) explaining WHY it wins or WHY it is a losing trap to avoid.
Never invent statistics; stay strictly faithful to the provided winRatePct, sampleCount, and avgNetPnlInr.
Return ONLY JSON: { "insights": [ { "signatureKey": "...", "title": "...", "summary": "..." } ], "trainingNote": "<1-sentence overall memory summary <= 180 chars>" }`;

    const aiUserPrompt = JSON.stringify({
      trigger: opts.trigger,
      totalSnapshots: st.learningSnapshots.length,
      minPromotionSamples: MIN_PROMOTION_SAMPLES,
      clusters: topForAi,
      recentSampleTrades: st.learningSnapshots.slice(0, 12).map((s) => ({
        pair: s.pair,
        marketType: s.marketType,
        marketRegime: s.marketRegime,
        outcomeKind: s.outcomeKind,
        rsi14: s.rsi14,
        volumeRatio: s.volumeRatio,
        timeBucketIst: s.timeBucketIst,
        netPnlInr: s.netPnlInr,
        maxDrawdownPct: s.maxDrawdownPct,
        exitReason: s.exitReason,
      })),
    });

    let aiInsights: Array<{ signatureKey: string; title: string; summary: string }> = [];
    let aiTrainingNote = '';

    // 1. Primary Pattern Analysis via NVIDIA AI (when healthy / not in quota cooldown)
    if (isAiProviderReady('nvidia')) {
      try {
        const nv = await callNvidiaAiCompletion({
          systemPrompt: aiSysPrompt,
          userPrompt: aiUserPrompt,
          expectJson: true,
          maxTokens: 700,
        });
        const parsed = JSON.parse(extractJsonObject(nv.text)) as {
          insights?: Array<{ signatureKey?: string; title?: string; summary?: string }>;
          trainingNote?: string;
        };
        if (Array.isArray(parsed.insights)) {
          aiInsights = parsed.insights
            .filter((i) => i && typeof i.signatureKey === 'string')
            .map((i) => ({
              signatureKey: String(i.signatureKey),
              title: String(i.title || '').trim(),
              summary: String(i.summary || '').trim(),
            }));
          providerLabel = isAiProviderReady('google')
            ? 'NVIDIA AI'
            : 'NVIDIA AI (Gemini Failover)';
        }
        if (typeof parsed.trainingNote === 'string' && parsed.trainingNote.trim()) {
          aiTrainingNote = parsed.trainingNote.trim();
        }
      } catch {
        // Seamless automatic failover to Google Gemini below
        dualAiStats.nvidia.failoverCount += 1;
      }
    }

    // 2. Collaborative Cross-Verification OR 100% Automatic Failover via Google Gemini
    if (isAiProviderReady('google')) {
      try {
        const geminiContents =
          aiInsights.length > 0
            ? `Review and sharpen these NVIDIA AI discovered crypto trading pattern summaries for clarity and conciseness. Keep the exact signatureKey values.\n${JSON.stringify({
                clusters: topForAi,
                nvidiaDraft: aiInsights,
                nvidiaNote: aiTrainingNote,
              })}`
            : aiUserPrompt;
        const resp = await callGeminiAiCompletion({
          contents: geminiContents,
          systemInstruction: aiSysPrompt,
          expectJson: true,
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              insights: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    signatureKey: { type: Type.STRING },
                    title: { type: Type.STRING },
                    summary: { type: Type.STRING },
                  },
                  required: ['signatureKey', 'title', 'summary'],
                },
              },
              trainingNote: { type: Type.STRING },
            },
            required: ['insights', 'trainingNote'],
          },
          timeoutMs: 20_000,
        });
        const parsed = JSON.parse(extractJsonObject(resp.text)) as {
          insights?: Array<{ signatureKey?: string; title?: string; summary?: string }>;
          trainingNote?: string;
        };
        if (Array.isArray(parsed.insights) && parsed.insights.length > 0) {
          aiInsights = parsed.insights
            .filter((i) => i && typeof i.signatureKey === 'string')
            .map((i) => ({
              signatureKey: String(i.signatureKey),
              title: String(i.title || '').trim(),
              summary: String(i.summary || '').trim(),
            }));
          providerLabel =
            providerLabel.startsWith('NVIDIA AI')
              ? 'Dual AI (NVIDIA + Gemini)'
              : 'Google Gemini (NVIDIA Failover)';
        }
        if (typeof parsed.trainingNote === 'string' && parsed.trainingNote.trim()) {
          aiTrainingNote = parsed.trainingNote.trim();
        }
      } catch {
        if (aiInsights.length > 0) {
          dualAiStats.google.failoverCount += 1;
        }
      }
    }

    const insightMap = new Map(aiInsights.map((i) => [i.signatureKey, i]));
    finalPatterns = basePatterns.map((p) => {
      const enriched = insightMap.get(p.signatureKey);
      return {
        ...p,
        title: (enriched?.title || p.title).slice(0, 100),
        summary: (enriched?.summary || p.summary).slice(0, 240),
        aiProviderLabel: providerLabel.slice(0, 60),
        lastTrainedAtMs: nowMs,
      };
    });

    const promotedWin = finalPatterns.filter((p) => p.promotedToLive && p.category === 'WINNING').length;
    const promotedTrap = finalPatterns.filter((p) => p.promotedToLive && p.category === 'LOSING_TRAP').length;
    const observing = finalPatterns.filter((p) => !p.promotedToLive).length;

    st.learnedPatterns = finalPatterns;
    st.pendingLearnedPatterns = [...finalPatterns];
    st.lastPatternTrainedAt = nowMs;
    st.lastPatternTrainedProvider = providerLabel;
    st.lastPatternTrainingNote = (
      aiTrainingNote ||
      `Trained on ${st.learningSnapshots.length} snapshots (${promotedWin} live winning patterns, ${promotedTrap} avoided losing traps, ${observing} observing <${MIN_PROMOTION_SAMPLES} samples).`
    ).slice(0, 220);

    // Compile updated Local Strategy Playbook and store in hot RAM + disk cache
    setCachedLocalStrategyPlaybook(
      st,
      compileLocalStrategyPlaybookFromMemory({
        patterns: finalPatterns,
        reflections: st.tradeReflections,
        prevVersion: st.strategyPlaybook?.version ?? 0,
        providerLabel,
      })
    );

    if (opts.trigger === 'MANUAL' || opts.trigger === 'IDLE' || promotedWin > 0 || promotedTrap > 0) {
      pushAiLog(st, {
        stage: 'INTELLIGENCE',
        regime: st.currentRegime,
        pair: 'PLAYBOOK',
        strategy: `Strategy Playbook v${st.strategyPlaybook.version}`,
        confluenceScore: 100,
        decision: `PLAYBOOK UPDATED (${providerLabel})`,
        reason: st.strategyPlaybook.summaryNote,
        patternMatchTag: `${promotedWin} Win · ${promotedTrap} Trap · ${observing} Obs`,
      });
    }
  } finally {
    st.patternTrainingBusy = false;
  }
}

function resolveUserBrokerCredentials(
  st: UserAutoPilotState,
  broker: BrokerProvider
): {
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
  maskedKey: string;
  source: 'session_vault' | 'env_secret';
} | null {
  const vaultEntry = st.savedCredsByBroker[broker];
  if (vaultEntry) {
    try {
      const dec = decryptBrokerCredentials(vaultEntry);
      return { ...dec, maskedKey: vaultEntry.maskedKey, source: 'session_vault' };
    } catch {
      // fall through
    }
  }
  if (st.encryptedCreds && st.encryptedCreds.broker === broker) {
    try {
      const dec = decryptBrokerCredentials(st.encryptedCreds);
      return { ...dec, maskedKey: st.encryptedCreds.maskedKey, source: 'session_vault' };
    } catch {
      return null;
    }
  }
  if (st.deletedBrokers[broker]) {
    return null;
  }
  if (broker === 'coindcx') {
    const env = getEnvCoinDcxSecrets();
    if (env) return { ...env, maskedKey: maskApiKeyString(env.apiKey), source: 'env_secret' };
  } else {
    const env = getEnvDeltaSecrets();
    if (env) return { ...env, maskedKey: maskApiKeyString(env.apiKey), source: 'env_secret' };
  }
  return null;
}

function buildSavedBrokersList(st: UserAutoPilotState) {
  const brokers: BrokerProvider[] = ['coindcx', 'delta_india'];
  return brokers.map((b) => {
    const vaultEntry = st.savedCredsByBroker[b];
    const isDeleted = Boolean(st.deletedBrokers[b]);
    const envEntry = isDeleted
      ? null
      : b === 'coindcx'
        ? getEnvCoinDcxSecrets()
        : getEnvDeltaSecrets();
    const meta = st.verifiedBrokerMeta[b];
    const hasSaved = Boolean(vaultEntry || envEntry);
    const source: 'session_vault' | 'env_secret' | 'none' = vaultEntry
      ? 'session_vault'
      : envEntry
        ? 'env_secret'
        : 'none';
    const maskedKey = vaultEntry
      ? vaultEntry.maskedKey
      : envEntry
        ? maskApiKeyString(envEntry.apiKey)
        : '';
    const isActive =
      hasSaved && st.activeBroker === b && st.brokerVerified && !st.userDisconnectedManually;
    const lastBalanceInr = hasSaved
      ? isActive
        ? st.inrWalletBalance
        : typeof st.lastBalanceByBroker[b] === 'number'
          ? st.lastBalanceByBroker[b]!
          : null
      : null;
    return {
      broker: b,
      label: getBrokerLabel(b),
      hasSavedCreds: hasSaved,
      source,
      maskedKey,
      isActive,
      verified: hasSaved && (Boolean(meta?.lastVerifiedAt) || isActive),
      supportedMarkets: getBrokerSupportedMarkets(b),
      permissions: hasSaved ? meta?.permissions ?? (isActive ? ['Read', 'Trade (No Withdraw)'] : []) : [],
      healthStatus: isActive
        ? meta?.healthStatus ?? 'Healthy'
        : hasSaved && meta?.healthStatus === 'Healthy'
          ? 'Healthy'
          : 'Disconnected',
      lastVerifiedAt: hasSaved ? meta?.lastVerifiedAt ?? (isActive ? st.lastSyncedAt : null) : null,
      lastBalanceInr,
    };
  });
}

function pushReconciliationLog(
  st: UserAutoPilotState,
  entry: Omit<ReconciliationLogEntry, 'id' | 'timestamp'>
) {
  st.reconciliationLogs.unshift({
    id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    ...entry,
  });
  if (st.reconciliationLogs.length > 30) {
    st.reconciliationLogs.length = 30;
  }
}

function applySnapshotToState(st: UserAutoPilotState, snap: RealBrokerSnapshot, maskedKey: string) {
  st.brokerVerified = true;
  st.maskedApiKey = maskedKey;
  st.brokerAccountId = snap.accountId;
  st.accountHolder = snap.accountHolder;
  st.accountEmail = snap.accountEmail;
  st.inrWalletBalance = snap.inrAvailable;
  st.inrLockedBalance = snap.inrLocked;
  st.totalPortfolioInr = snap.totalPortfolioInr;
  st.lastBalanceByBroker[st.activeBroker] = snap.inrAvailable;
  st.holdings = snap.holdings;
  st.brokerOpenPositions = snap.brokerOpenPositions;
  st.lastSyncedAt = Date.now();
  st.verifiedBrokerMeta[st.activeBroker] = {
    lastVerifiedAt: Date.now(),
    permissions: ['Read Balance & Orders', 'Spot / Market Trade (Withdraw Disabled)'],
    healthStatus: 'Healthy',
  };

  // Automatic lightweight balance/position reconciliation check
  const openAppCount = st.activePositions.length;
  const openBrokerCount = snap.brokerOpenPositions.length;
  const appCap = st.investmentInr;
  const discrepancy =
    appCap > 0 && openAppCount === 0 && snap.inrAvailable + 1 < appCap;
  if (st.reconciliationLogs.length === 0 || Date.now() - st.reconciliationLogs[0].timestamp > 60_000) {
    pushReconciliationLog(st, {
      broker: st.activeBroker,
      status: discrepancy ? 'WARNING' : 'MATCHED',
      brokerAvailableInr: snap.inrAvailable,
      appTrackedCapitalInr: appCap,
      openBrokerPositions: openBrokerCount,
      openAppPositions: openAppCount,
      summary: discrepancy
        ? `Broker free balance (₹${snap.inrAvailable.toLocaleString('en-IN')}) is below allocated cap (₹${appCap.toLocaleString('en-IN')}); AI caps orders strictly to live free balance.`
        : `Reconciled ${getBrokerLabel(st.activeBroker)} wallet (₹${snap.inrAvailable.toLocaleString('en-IN')} free, ${openBrokerCount} open broker positions).`,
    });
  }
}

function pushAiLog(st: UserAutoPilotState, entry: Omit<AiDecisionLogEntry, 'id' | 'timestamp'>) {
  st.aiDecisionLog.unshift({
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    ...entry,
  });
  if (st.aiDecisionLog.length > 50) {
    st.aiDecisionLog.length = 50;
  }
}

// ============================================================================
// Single Source of Truth: Real-Time Broker Position Reconciliation (No Ghosts!)
// ============================================================================
function isPositionStillOpenOnBroker(
  broker: BrokerProvider,
  pos: ActiveAutoPosition,
  snap: RealBrokerSnapshot
): boolean {
  const upperPair = pos.pair.trim().toUpperCase();
  const upperFuturesPair = pos.futuresPair?.trim().toUpperCase();
  if (broker === 'delta_india' || pos.marketType === 'FUTURES' || pos.direction === 'SHORT') {
    return snap.brokerOpenPositions.some((bp) => {
      const sym = bp.symbol.trim().toUpperCase();
      return (
        (sym === upperPair || (upperFuturesPair ? sym === upperFuturesPair : false)) &&
        Math.abs(Number(bp.size) || 0) > 0
      );
    });
  }
  // CoinDCX Spot LONG: check live non-zero coin holding (available + locked)
  const baseAsset = upperPair.endsWith('USDT')
    ? upperPair.slice(0, -4)
    : upperPair.endsWith('INR')
      ? upperPair.slice(0, -3)
      : upperPair;
  const holding = snap.holdings.find((h) => h.currency.trim().toUpperCase() === baseAsset);
  const heldQty = holding ? Number(holding.total) || (Number(holding.available) || 0) + (Number(holding.locked) || 0) : 0;
  const minAliveQty = Math.max(1e-8, (Number(pos.quantity) || 0) * 0.15);
  return heldQty >= minAliveQty;
}

async function reconcileActivePositionsWithBrokerTruth(
  st: UserAutoPilotState,
  creds: { apiKey: string; apiSecret: string },
  snap: RealBrokerSnapshot,
  options?: {
    ignoreGraceWindow?: boolean;
    extraCandidates?: ActiveAutoPosition[];
    reasonOverride?: string;
  }
): Promise<{ reconciledCount: number; verifiedExtras: ActiveAutoPosition[] }> {
  const now = Date.now();
  st.lastBrokerTruthSyncAt = now;
  const broker = st.activeBroker;
  const brokerName = getBrokerLabel(broker);
  const fees = getBrokerFeeSchedule(broker);

  const trackedIds = new Set(st.activePositions.map((p) => p.positionId));
  const pendingCloseIds = new Set(
    st.pendingEvents.filter((e) => e.kind === 'CLOSE_SELL').map((e) => e.positionId)
  );

  const allCandidates: Array<{ pos: ActiveAutoPosition; fromExtra: boolean }> = [
    ...st.activePositions.map((pos) => ({ pos, fromExtra: false })),
  ];
  if (Array.isArray(options?.extraCandidates)) {
    for (const extra of options.extraCandidates) {
      if (extra?.positionId && !trackedIds.has(extra.positionId)) {
        allCandidates.push({ pos: extra, fromExtra: true });
      }
    }
  }

  if (allCandidates.length === 0) {
    return { reconciledCount: 0, verifiedExtras: [] };
  }

  const ghosts: Array<{ pos: ActiveAutoPosition; fromExtra: boolean }> = [];
  const verifiedExtras: ActiveAutoPosition[] = [];

  for (const item of allCandidates) {
    const { pos, fromExtra } = item;
    // Brief 12s grace window right after order placement so exchange position endpoints settle
    const ageMs = pos.openedAt ? now - pos.openedAt : Number.POSITIVE_INFINITY;
    if (!options?.ignoreGraceWindow && ageMs >= 0 && ageMs < 12_000) {
      if (fromExtra) verifiedExtras.push(pos);
      continue;
    }

    const stillOpen = isPositionStillOpenOnBroker(broker, pos, snap);
    if (stillOpen) {
      if (fromExtra) verifiedExtras.push(pos);
    } else {
      ghosts.push(item);
    }
  }

  if (ghosts.length === 0) {
    return { reconciledCount: 0, verifiedExtras };
  }

  // Lazily fetch broker trade history & live tickers ONCE to settle exact realized exit fill price
  const [recentFills, liveTickers, deltaUsdInr] = await Promise.all([
    fetchBrokerTradeHistory(broker, creds).catch(() => [] as RealTradeFillItem[]),
    fetchBrokerMarketTickers(broker).catch(() => [] as NormalizedTicker[]),
    broker === 'delta_india' ? getDeltaUsdInrRate().catch(() => DELTA_INDIA_FIXED_USD_INR) : Promise.resolve(1),
  ]);
  const tickerByPair = new Map(liveTickers.map((t) => [t.pair.toUpperCase(), t]));
  const exitReasonText = options?.reasonOverride || 'Closed externally on Broker';

  let reconciledCount = 0;

  for (const { pos } of ghosts) {
    // Immediately purge from in-memory activePositions so locked capital is freed right away
    st.activePositions = st.activePositions.filter((p) => p.positionId !== pos.positionId);

    if (pendingCloseIds.has(pos.positionId)) {
      continue;
    }

    const isShort = pos.direction === 'SHORT';
    const closingSide = isShort ? 'buy' : 'sell';
    const upperPair = pos.pair.trim().toUpperCase();
    const upperFutures = pos.futuresPair?.trim().toUpperCase();
    const matchingFill = recentFills.find(
      (f) =>
        f.side === closingSide &&
        (f.symbol.trim().toUpperCase() === upperPair ||
          (upperFutures ? f.symbol.trim().toUpperCase() === upperFutures : false)) &&
        f.timestamp >= (pos.openedAt || 0) - 60_000
    );

    const liveTk = tickerByPair.get(upperPair);
    let exitPriceInr = isShort
      ? liveTk?.askInr || liveTk?.lastPriceInr || pos.entryPriceInr
      : liveTk?.bidInr || liveTk?.lastPriceInr || pos.entryPriceInr;
    let sellOrderId = `reconciled_${Date.now()}`;
    if (matchingFill && matchingFill.price > 0) {
      exitPriceInr =
        matchingFill.quoteCurrency === 'USD'
          ? round2(matchingFill.price * deltaUsdInr)
          : round2(matchingFill.price);
      sellOrderId = matchingFill.orderId || matchingFill.id || sellOrderId;
    }

    const settled = calculateNetTradeBreakdown({
      quantity: pos.quantity,
      entryPriceInr: pos.entryPriceInr,
      exitPriceInr,
      feePct: fees.feePct,
      slippagePct: 0,
      tdsPct: fees.tdsPct,
      gstPct: fees.gstPct,
      direction: pos.direction || 'LONG',
    });
    const realizedNet = round2(settled.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr));

    const targetSessionId = pos.sessionId || st.sessionId || '';
    if (st.sessionId && targetSessionId === st.sessionId) {
      st.confirmedNetPnlInr = round2(st.confirmedNetPnlInr + realizedNet);
    }

    if (targetSessionId) {
      st.pendingEvents.push({
        eventId: `ev_reconcile_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'CLOSE_SELL',
        sessionId: targetSessionId,
        positionId: pos.positionId,
        pair: pos.pair,
        direction: pos.direction || 'LONG',
        quantity: pos.quantity,
        entryPriceInr: pos.entryPriceInr,
        grossBuyInr: pos.grossBuyInr,
        buyFeeGstInr: pos.buyFeeGstInr,
        stopLossInr: pos.stopLossInr,
        targetPriceInr: pos.targetPriceInr,
        exitPriceInr,
        grossSellInr: settled.grossSellInr,
        sellFeeGstInr: settled.sellFeeGstInr,
        sellTdsInr: settled.sellTdsInr,
        netRealizedPnlInr: realizedNet,
        brokerOrderId: sellOrderId,
        brokerLabel: brokerName,
        strategyUsed: pos.strategyUsed || 'Broker Reconciled',
        exitReason: exitReasonText,
        sessionTargetReached:
          Boolean(st.sessionId && targetSessionId === st.sessionId) &&
          st.profitTargetInr > 0 &&
          st.confirmedNetPnlInr >= st.profitTargetInr &&
          !st.extraProfitMode,
        timestamp: Date.now(),
      });
      pendingCloseIds.add(pos.positionId);
    }

    pushAiLog(st, {
      stage: 'EXIT',
      regime: st.currentRegime,
      pair: pos.pair,
      direction: pos.direction || 'LONG',
      strategy: pos.strategyUsed || 'Broker Truth Sync',
      confluenceScore: pos.confluenceScore || 100,
      decision: 'RECONCILED: CLOSED ON BROKER',
      reason: `${pos.pair} (${isShort ? 'SELL / SHORT' : 'BUY / LONG'}) reported 0 open size on ${brokerName}. Marked CLOSED (${exitReasonText}) @ ₹${exitPriceInr.toLocaleString('en-IN')} · Net ${realizedNet >= 0 ? '+' : ''}₹${realizedNet.toFixed(2)} · Capital freed immediately.`,
    });

    pushReconciliationLog(st, {
      broker,
      status: 'ADJUSTED',
      brokerAvailableInr: snap.inrAvailable,
      appTrackedCapitalInr: st.investmentInr,
      openBrokerPositions: snap.brokerOpenPositions.length,
      openAppPositions: st.activePositions.length,
      summary: `Reconciled ghost position ${pos.pair} (${exitReasonText}). Released locked capital immediately.`,
    });

    // Capture completed trade learning snapshot from reconciled broker close
    const reconCtx =
      pos.entryContext ||
      buildEntryContext({
        ticker: liveTk ?? null,
        marketType: pos.marketType || (broker === 'coindcx' ? 'SPOT' : 'FUTURES'),
        tsMs: pos.openedAt || Date.now(),
      });
    enqueueLearningSnapshot(
      st,
      createLearningSnapshot({
        pair: pos.pair,
        broker,
        outcomeKind: 'COMPLETED_TRADE',
        strategyUsed: pos.strategyUsed || 'Broker Reconciled',
        context: reconCtx,
        holdDurationSec: Math.max(0, Math.round((Date.now() - (pos.openedAt || Date.now())) / 1000)),
        feesInr: round2(pos.buyFeeGstInr + settled.sellFeeGstInr + settled.sellTdsInr),
        netPnlInr: realizedNet,
        maxDrawdownPct: pos.maxDrawdownPct ?? (realizedNet < 0 ? Math.abs(((exitPriceInr - pos.entryPriceInr) / Math.max(0.01, pos.entryPriceInr)) * 100) : 0),
        exitReason: exitReasonText,
      }),
      true
    );

    reconciledCount += 1;
  }

  if (reconciledCount > 0) {
    // Allow immediate fresh market scan now that locked capital has been released
    st.lastScanAt = 0;
    if (st.activePositions.length === 0 && st.running) {
      st.engineStatus = 'Monitoring';
      st.agentPipelineStage = 'Broker Synced · Capital Freed for New Setups';
      st.statusLabel = `Synced with ${brokerName}: reconciled ${reconciledCount} closed position${reconciledCount === 1 ? '' : 's'} & released capital. AI scanning live setups...`;
    }
  }

  return { reconciledCount, verifiedExtras };
}

interface StructuredAiTradeDecision {
  action: 'BUY' | 'SELL' | 'HOLD';
  pair: string;
  confidence: number;
  stopLossPct: number;
  takeProfitPct: number;
  positionSizePct: number;
  marketRegime: string;
  reason: string;
  providerLabel: string;
  bothAiUnavailable?: boolean;
}

async function evaluateNvidiaTradeDecision(params: {
  broker: BrokerProvider;
  brokerName: string;
  executionMode: ExecutionMode;
  candidateSignals: LiveQuantitativeSignal[];
  rankings: AutoStrategyRanking[];
  aiRisk: AiDynamicRiskProfile;
  tradeBudgetInr: number;
  roundTripBreakEvenPct: number;
  sessionProfitTargetInr?: number;
  confirmedNetPnlInr?: number;
  openPositionsCount?: number;
  existingOpenPairs?: string[];
  patternMatchByPair?: Record<string, LivePatternMatchEvaluation>;
  btcMacroTrend?: BtcMacroTrendState;
  activePenaltyRules?: TradeReflectionRule[];
  activeRewardLessons?: TradeReflectionRule[];
  liveInternetResearch?: LiveInternetResearchBrief | null;
  skipCrossCheck?: boolean;
  openPosition?: {
    pair: string;
    direction?: 'LONG' | 'SHORT';
    entryPriceInr: number;
    currentBidInr: number;
    netPnlInr: number;
    gainPct: number;
    peakGainPct: number;
    pullbackFromPeakPct: number;
    targetCapturedPct: number;
    heldMinutes: number;
    stopLossInr: number;
    targetPriceInr: number;
    betterAlternativePair?: string | null;
    betterAlternativeScore?: number;
  } | null;
}): Promise<StructuredAiTradeDecision> {
  const topSignal = params.candidateSignals[0];
  const defaultPair = params.openPosition?.pair || topSignal?.pair || 'BTCINR';
  const defaultStop = params.aiRisk.aiDynamicStopLossPct || 1.25;
  const remainingTargetInr = Math.max(
    0,
    (params.sessionProfitTargetInr ?? 0) - (params.confirmedNetPnlInr ?? 0)
  );
  const effectiveLev = params.broker === 'delta_india' ? Math.max(1, params.aiRisk.dynamicLeverage || 1) : 1;
  const exactGoalClearMovePct =
    remainingTargetInr > 0 && params.tradeBudgetInr > 0
      ? round2(
          params.roundTripBreakEvenPct +
            ((remainingTargetInr / Math.max(1, params.tradeBudgetInr)) * 100) / effectiveLev
        )
      : round2(params.aiRisk.aiDynamicTargetPct || 2.0);
  const defaultTp = round2(
    Math.max(
      params.roundTripBreakEvenPct + 0.25,
      Math.min(params.aiRisk.aiDynamicTargetPct || 2.1, Math.max(exactGoalClearMovePct, params.roundTripBreakEvenPct + 0.25))
    )
  );

  // Smart capital splitting: allow high-conviction single-trade fast strike OR concurrent multi-coin diversification
  const qualifiedCount = Math.max(1, params.candidateSignals.filter((s) => s.signalReady).length);
  const singleFastStrikeFeasible =
    qualifiedCount === 1 ||
    (topSignal &&
      topSignal.confluenceScore >= 82 &&
      remainingTargetInr > 0 &&
      exactGoalClearMovePct <= 2.2);
  const suggestedSplitPct = singleFastStrikeFeasible
    ? Math.max(60, Math.min(100, params.aiRisk.aiPositionAllocationPct || 90))
    : qualifiedCount >= 4
      ? Math.max(18, Math.min(30, Math.round(100 / Math.min(5, qualifiedCount))))
      : qualifiedCount === 3
        ? 33
        : 50;

  const instrumentClass =
    params.broker === 'delta_india'
      ? 'ALL Perpetual Futures & Call/Put Options Contracts (Bidirectional LONG & SHORT)'
      : 'ALL Live Spot INR Coins (LONG) + CoinDCX Futures (Smart Routed SHORT)';

  const minConfGate =
    params.executionMode === 'CAPITAL_SHIELD'
      ? STRICT_SHIELD_CONFIRMATION_SCORE
      : STRICT_MIN_CONFIRMATION_SCORE;

  const systemPrompt = `You are the disciplined, capital-first autonomous crypto trading & portfolio manager for LaxmiAI on ${params.brokerName} (${instrumentClass} · Mode: ${params.executionMode}).
CRITICAL ANTI-RANDOM ("NO TUKKA") MANDATE:
- YOUR STRICT DEFAULT ACTION IS "HOLD" (WAIT). NEVER guess, coin-flip, or force a BUY or SELL just because price ticked slightly.
- Capital protection and genuine multi-factor confirmation ALWAYS beat trade frequency. Waiting in cash is a winning decision whenever signals conflict or the market is choppy/sideways.
Return ONLY a valid JSON object matching this exact schema:
{
  "action": "BUY" | "SELL" | "HOLD",
  "pair": "<exact symbol from candidates>",
  "confidence": <integer 0-100>,
  "stopLossPct": <number between 0.45 and 3.5>,
  "takeProfitPct": <number between 0.35 and 6.5>,
  "positionSizePct": <number between 10 and 100>,
  "marketRegime": "<concise regime under 35 chars>",
  "reason": "<clear indicator & audit-backed reason under 140 chars>"
}
Strict Confirmation, Reward/Penalty Audit & Research Rules:
1. BALANCED DISCIPLINED ENTRY GATE (when openPosition is null):
   - Default to "HOLD" in dead sideways chop or conflicting setups, BUT approve valid confirmed setups decisively instead of waiting for perfection.
   - Approve "BUY" (LONG) with confidence >= ${minConfGate} when signalReady is true, signalBias is "LONG", longScore >= ${minConfGate}, chopDetected is false, EMA9 > EMA21, and weighted trend + momentum/VWAP/volume confirmation aligns (never chase RSI > 74).
   - Approve "SELL" (SHORT) with confidence >= ${minConfGate} when signalReady is true, signalBias is "SHORT", shortScore >= ${minConfGate}, chopDetected is false, bearish EMA9 < EMA21 structure holds, and weighted downward momentum/VWAP/volume aligns (never short RSI < 26 or blindly after 2 green candles).
   - If chopDetected is true or best candidate score < ${minConfGate}, return "HOLD" (WAIT).
2. MANDATORY PRE-TRADE REWARD & PENALTY AUDIT:
   - Inspect "activePenaltyRules". If empty (clean session), evaluate setups strictly on live technical quality and approve valid entries normally.
   - Only return "HOLD" for a Penalty Rule when a candidate clearly repeats an active losing mistake in "activePenaltyRules".
   - Respect "btcMacroTrend": avoid counter-BTC altcoin trades unless strong decoupling (>=78 score & >=1.35x volume).
   - Use "activeRewardLessons" and promoted "WINNING_BOOST" patterns to favor setups with proven historical edge.
3. LIVE INTERNET STRATEGY & NOISE FILTER:
   - Align entries with "liveInternetResearch.adoptedStrategies" and "liveInternetResearch.macroBias" when available, and strictly DISCARD any setup listed in "liveInternetResearch.discardedNoise".
4. AUTONOMOUS EARLY PROFIT-LOCKING & EXIT FREEDOM (when openPosition is present):
   - If openPosition.direction is "LONG": choose "SELL" (confidence >= 60) to lock profit early or cut a confirmed reversal, or "HOLD" to stay in.
   - If openPosition.direction is "SHORT": choose "BUY" (confidence >= 60) to cover/close the SHORT and lock profit early, or "HOLD" to stay in.`;

  const userPrompt = JSON.stringify({
    broker: params.brokerName,
    instrumentClass,
    executionMode: params.executionMode,
    strictMinConfirmationScore: minConfGate,
    btcMacroTrend: params.btcMacroTrend ?? 'NEUTRAL',
    remainingTradeBudgetInr: params.tradeBudgetInr,
    sessionProfitTargetInr: params.sessionProfitTargetInr ?? 0,
    confirmedNetPnlInr: params.confirmedNetPnlInr ?? 0,
    remainingTargetInr,
    exactGoalClearMovePct,
    openPositionsCount: params.openPositionsCount ?? 0,
    existingOpenPairs: params.existingOpenPairs ?? [],
    roundTripBreakEvenPct: params.roundTripBreakEvenPct,
    openPosition: params.openPosition || null,
    activePenaltyRules: (params.activePenaltyRules ?? []).slice(0, 8).map((r) => ({
      category: r.mistakeCategory,
      pair: r.pair,
      direction: r.direction,
      regime: r.marketRegime,
      occurrences: r.occurrences,
      diagnosis: r.diagnosis,
    })),
    activeRewardLessons: (params.activeRewardLessons ?? []).slice(0, 6).map((r) => ({
      category: r.mistakeCategory,
      pair: r.pair,
      direction: r.direction,
      regime: r.marketRegime,
      occurrences: r.occurrences,
      trustWeightDelta: r.trustWeightDelta,
      diagnosis: r.diagnosis,
    })),
    liveInternetResearch: params.liveInternetResearch
      ? {
          macroBias: params.liveInternetResearch.macroBias,
          marketSummary: params.liveInternetResearch.marketSummary,
          adoptedStrategies: params.liveInternetResearch.adoptedStrategies.slice(0, 3),
          discardedNoise: params.liveInternetResearch.discardedNoise.slice(0, 3),
        }
      : null,
    candidateSignals: params.candidateSignals.slice(0, 15).map((s) => ({
      pair: s.pair,
      marketType:
        params.broker === 'coindcx'
          ? 'SPOT_OR_FUTURES_SHORT'
          : /^(C|P)-/i.test(s.pair)
            ? 'OPTIONS'
            : 'PERPETUAL_FUTURES',
      signalReady: s.signalReady,
      signalBias: s.signalBias ?? 'NEUTRAL',
      chopDetected: Boolean(s.chopDetected),
      longScore: s.longScore ?? 0,
      shortScore: s.shortScore ?? 0,
      confluenceScore: s.confluenceScore,
      confirmationChecks: s.confirmationChecks ?? null,
      recommendedStrategy: s.recommendedStrategy,
      lastCloseInr: s.lastCloseInr,
      vwapInr: s.vwapInr,
      ema9Inr: s.ema9Inr,
      ema21Inr: s.ema21Inr,
      rsi14: s.rsi14,
      macdHist: s.macdHist,
      atrPct: s.atrPct,
      volumeRatio: s.volumeRatio,
      quantSummary: s.quantSummary,
      patternMatch: params.patternMatchByPair?.[s.pair]
        ? {
            matchType: params.patternMatchByPair[s.pair].matchType,
            isLivePromoted: params.patternMatchByPair[s.pair].isLivePromoted,
            confidenceDelta: params.patternMatchByPair[s.pair].confidenceDelta,
            sizeMultiplier: params.patternMatchByPair[s.pair].sizeMultiplier,
            sampleCount: params.patternMatchByPair[s.pair].sampleCount,
            winRatePct: params.patternMatchByPair[s.pair].winRatePct,
            title: params.patternMatchByPair[s.pair].matchedPatternTitle,
          }
        : null,
    })),
    backtestTopRankings: params.rankings.slice(0, 6).map((r) => ({
      pair: r.pair,
      strategy: r.title,
      netWinRatePct: r.netWinRatePct,
      profitFactor: r.profitFactor,
      maxDrawdownPct: r.maxDrawdownPct,
    })),
    riskProfile: {
      riskScore: params.aiRisk.aiRiskScore,
      dynamicLeverage: effectiveLev,
      minConfluenceRequired: Math.max(minConfGate, params.aiRisk.minConfluenceRequired),
      suggestedStopLossPct: defaultStop,
      suggestedTargetPct: defaultTp,
      suggestedAllocationPct: suggestedSplitPct,
    },
  });

  const normalizeDecision = (
    raw: Record<string, unknown>,
    providerLabel: string
  ): StructuredAiTradeDecision => {
    const rawAct = String(raw.action || raw.decision || 'HOLD').toUpperCase();
    const openIsShort = params.openPosition?.direction === 'SHORT';
    let action: 'BUY' | 'SELL' | 'HOLD' = 'HOLD';
    if (rawAct === 'CLOSE' || rawAct === 'EXIT' || rawAct === 'CLOSE_NOW') {
      action = openIsShort ? 'BUY' : 'SELL';
    } else if (rawAct === 'BUY' || rawAct === 'BUY_NOW' || rawAct === 'LONG') {
      action = 'BUY';
    } else if (rawAct === 'SELL' || rawAct === 'SELL_NOW' || rawAct === 'SHORT') {
      action = 'SELL';
    } else {
      action = 'HOLD';
    }
    const candidatePairs = new Set(params.candidateSignals.map((c) => c.pair.toUpperCase()));
    const requestedPair = String(raw.pair || defaultPair).toUpperCase();
    const validPair = params.openPosition
      ? params.openPosition.pair
      : candidatePairs.has(requestedPair)
        ? requestedPair
        : defaultPair;
    // STRICT ANTI-RANDOM SAFETY: Never inflate missing confidence to 70! Default to 0 so ambiguous responses strictly WAIT.
    const rawConf = Number(raw.confidence);
    const confidence = Number.isFinite(rawConf)
      ? Math.max(0, Math.min(100, Math.round(rawConf)))
      : 0;
    const stopLossPct = round2(
      Math.max(0.45, Math.min(3.5, Number(raw.stopLossPct) || defaultStop))
    );
    const takeProfitPct = round2(
      Math.max(
        params.roundTripBreakEvenPct + 0.2,
        Math.min(6.5, Number(raw.takeProfitPct) || defaultTp)
      )
    );
    const positionSizePct = Math.max(
      10,
      Math.min(100, Math.round(Number(raw.positionSizePct) || suggestedSplitPct))
    );
    return {
      action,
      pair: validPair,
      confidence,
      stopLossPct,
      takeProfitPct,
      positionSizePct,
      marketRegime: String(raw.marketRegime || 'WAIT Standby').slice(0, 48),
      reason: String(raw.reason || topSignal?.quantSummary || 'Default WAIT — awaiting confirmed multi-factor alignment.').slice(
        0,
        160
      ),
      providerLabel,
    };
  };

  // 1. Dual-AI Cooperative Router (Mode A: Both Healthy -> Collaborate; Mode B: Single-Key Automatic Failover)
  let nvidiaDecision: ReturnType<typeof normalizeDecision> | null = null;
  const nvidiaAvailableInitially = isAiProviderReady('nvidia');
  const geminiAvailableInitially = isAiProviderReady('google');

  if (nvidiaAvailableInitially) {
    try {
      const nv = await callNvidiaAiCompletion({
        systemPrompt,
        userPrompt,
        expectJson: true,
        maxTokens: 500,
      });
      const parsed = JSON.parse(extractJsonObject(nv.text)) as Record<string, unknown>;
      nvidiaDecision = normalizeDecision(
        parsed,
        geminiAvailableInitially ? 'NVIDIA AI' : 'NVIDIA AI (Failover)'
      );
    } catch {
      // Automatically fail over to Google Gemini below without interrupting trading
      if (isAiProviderReady('google')) {
        dualAiStats.nvidia.failoverCount += 1;
      }
    }
  }

  // Mode A: Both AI Engines Healthy -> Google Gemini cross-verifies actionable fresh live trade entries
  // (Skipped on paper trades & exit reviews via skipCrossCheck to conserve daily Gemini quota)
  if (nvidiaDecision && isAiProviderReady('google')) {
    if (nvidiaDecision.action !== 'HOLD' && !params.skipCrossCheck && !params.openPosition) {
      try {
        const verifyPrompt = `Cross-validate this autonomous crypto trade action on ${params.brokerName} (${nvidiaDecision.action} ${nvidiaDecision.pair}, confidence ${nvidiaDecision.confidence}%, BTC trend: ${params.btcMacroTrend ?? 'NEUTRAL'}, reason: "${nvidiaDecision.reason}"). Return JSON: { "approve": true|false, "summary": "<concise 1-sentence rationale under 150 chars>" }. Approve unless there is a clear risk/trend contradiction.`;
        const verifyResp = await callGeminiAiCompletion({
          contents: verifyPrompt,
          systemInstruction:
            'You are Google Gemini cross-validating an autonomous trade decision from NVIDIA AI. Be capital-protective, factual, and concise. Return strict JSON only.',
          expectJson: true,
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              approve: { type: Type.BOOLEAN },
              summary: { type: Type.STRING },
            },
            required: ['approve', 'summary'],
          },
          timeoutMs: 14_000,
        });
        const verifyParsed = JSON.parse(extractJsonObject(verifyResp.text)) as {
          approve?: boolean;
          summary?: string;
        };
        const synthesized = String(verifyParsed.summary || '').trim().replace(/\s+/g, ' ');
        // Only allow cross-validation veto on fresh entries (never block protective exits)
        if (!params.openPosition && verifyParsed.approve === false) {
          return {
            ...nvidiaDecision,
            action: 'HOLD',
            confidence: Math.min(nvidiaDecision.confidence, 55),
            reason: (synthesized || 'Dual-AI cross-check vetoed entry to protect capital.').slice(0, 160),
            providerLabel: 'Dual AI (NVIDIA + Gemini Veto)',
          };
        }
        if (synthesized.length > 10) {
          return {
            ...nvidiaDecision,
            reason: synthesized.slice(0, 160),
            providerLabel: 'Dual AI (NVIDIA + Gemini)',
          };
        }
      } catch {
        // Gemini hit quota/error during cross-check -> seamlessly continue with NVIDIA AI alone
        dualAiStats.google.failoverCount += 1;
        return {
          ...nvidiaDecision,
          providerLabel: 'NVIDIA AI (Gemini Failover)',
        };
      }
    }
    return nvidiaDecision;
  }

  if (nvidiaDecision) {
    return nvidiaDecision;
  }

  // Mode B: Seamless 100% Automatic Failover -> Google Gemini executes full trade decisioning
  if (isAiProviderReady('google')) {
    try {
      const resp = await callGeminiAiCompletion({
        contents: userPrompt,
        systemInstruction: systemPrompt,
        expectJson: true,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            action: { type: Type.STRING, enum: ['BUY', 'SELL', 'HOLD'] },
            pair: { type: Type.STRING },
            confidence: { type: Type.INTEGER },
            stopLossPct: { type: Type.NUMBER },
            takeProfitPct: { type: Type.NUMBER },
            positionSizePct: { type: Type.NUMBER },
            marketRegime: { type: Type.STRING },
            reason: { type: Type.STRING },
          },
          required: [
            'action',
            'pair',
            'confidence',
            'stopLossPct',
            'takeProfitPct',
            'positionSizePct',
            'marketRegime',
            'reason',
          ],
        },
        timeoutMs: 20_000,
      });
      const parsed = JSON.parse(extractJsonObject(resp.text)) as Record<string, unknown>;
      return normalizeDecision(
        parsed,
        nvidiaAvailableInitially || isAiProviderConfigured('nvidia')
          ? 'Google Gemini (NVIDIA Failover)'
          : 'Google Gemini'
      );
    } catch {
      // Both NVIDIA and Google Gemini failed on this cycle
    }
  }

  // 3. Both AI Engines Simultaneously Unavailable:
  //    - For OPEN POSITIONS: preserve deterministic capital-protection exits (profit-lock & reversal protection).
  //    - For NEW ENTRIES: strictly PAUSE new entries until at least one AI engine recovers!
  if (params.openPosition) {
    const op = params.openPosition;
    const isShortOpen = op.direction === 'SHORT';
    const closeAction: 'BUY' | 'SELL' = isShortOpen ? 'BUY' : 'SELL';
    const sig = params.candidateSignals[0];
    const momentumWeakening = Boolean(
      sig &&
        (isShortOpen
          ? sig.macdHist > 0 || sig.ema9Inr > sig.ema21Inr || sig.rsi14 < 28 || sig.rsi14 > 55
          : sig.macdHist < 0 || sig.ema9Inr < sig.ema21Inr || sig.rsi14 > 74 || sig.rsi14 < 45)
    );
    if (
      op.netPnlInr > 0 &&
      ((op.targetCapturedPct >= 18 && (op.pullbackFromPeakPct >= 0.35 || momentumWeakening)) ||
        (op.peakGainPct >= 1.2 && op.pullbackFromPeakPct >= 0.5))
    ) {
      return {
        action: closeAction,
        pair: op.pair,
        confidence: 78,
        stopLossPct: defaultStop,
        takeProfitPct: defaultTp,
        positionSizePct: 100,
        marketRegime: 'Early Profit Lock',
        reason: `Closed ${isShortOpen ? 'SHORT' : 'LONG'} early at +${Math.max(1, Math.round(op.targetCapturedPct))}% of target (+₹${op.netPnlInr.toFixed(2)} net) to lock profit before momentum reversal.`,
        providerLabel: 'LaxmiAI Quant',
      };
    }
    if (
      op.netPnlInr > 0 &&
      op.targetCapturedPct >= 15 &&
      op.betterAlternativePair &&
      (op.betterAlternativeScore || 0) >= 82 &&
      sig &&
      sig.confluenceScore < 58
    ) {
      return {
        action: closeAction,
        pair: op.pair,
        confidence: 76,
        stopLossPct: defaultStop,
        takeProfitPct: defaultTp,
        positionSizePct: 100,
        marketRegime: 'Capital Rotation',
        reason: `Booked +${Math.round(op.targetCapturedPct)}% of target on ${op.pair} (${isShortOpen ? 'SHORT' : 'LONG'}) early to rotate into stronger ${op.betterAlternativePair} setup.`,
        providerLabel: 'LaxmiAI Quant',
      };
    }
    const counterTrendFlip = Boolean(
      sig &&
        (isShortOpen
          ? sig.ema9Inr > sig.ema21Inr && sig.macdHist > 0 && sig.rsi14 > 56
          : sig.ema9Inr < sig.ema21Inr && sig.macdHist < 0 && sig.rsi14 < 44)
    );
    if (counterTrendFlip && sig) {
      return {
        action: closeAction,
        pair: op.pair,
        confidence: 76,
        stopLossPct: defaultStop,
        takeProfitPct: defaultTp,
        positionSizePct: 100,
        marketRegime: isShortOpen ? 'Bullish Reversal Cover' : 'Bearish Reversal Exit',
        reason: `Exited ${isShortOpen ? 'SHORT' : 'LONG'} ${op.pair} early on ${isShortOpen ? 'bullish' : 'bearish'} EMA/MACD flip (RSI ${sig.rsi14.toFixed(1)}) to protect session capital.`,
        providerLabel: 'LaxmiAI Quant',
      };
    }
  }

  // STRICT DUAL-AI SAFETY GATE: Only pause new trade entries when BOTH NVIDIA AI and Google Gemini are simultaneously unavailable
  if (!params.openPosition) {
    return {
      action: 'HOLD',
      pair: defaultPair,
      confidence: 0,
      stopLossPct: defaultStop,
      takeProfitPct: defaultTp,
      positionSizePct: suggestedSplitPct,
      marketRegime: 'AI Engines Unavailable',
      reason:
        'Both NVIDIA AI and Google Gemini are simultaneously unavailable or quota-exhausted. New trade entries are paused until either AI engine recovers.',
      providerLabel: 'Paused (Both AIs Unavailable)',
      bothAiUnavailable: true,
    };
  }

  return {
    action: 'HOLD',
    pair: defaultPair,
    confidence: 0,
    stopLossPct: defaultStop,
    takeProfitPct: defaultTp,
    positionSizePct: 100,
    marketRegime: 'Protective Hold',
    reason:
      'Holding open position with active stop-loss and target protection while AI engines recover.',
    providerLabel: 'Protective Quant Monitor',
    bothAiUnavailable: true,
  };
}

interface CompactAiConfirmResult {
  verdict: 'APPROVE' | 'REJECT';
  stopLossPct: number;
  takeProfitPct: number;
  reason: string;
  providerLabel: string;
  fromCache: boolean;
  latencyMs: number;
  tokensUsed: number;
  bothAiUnavailable?: boolean;
}

/**
 * STEP 2 — ULTRA-LEAN COMPACT AI FINAL CONFIRMATION (<= 150 Output Tokens, Temperature 0.1, Fast Model + 4-Min Cache)
 * Invoked ONLY AFTER Step 1 deterministic code filter passes ALL compiled Playbook rules (< 50ms, 0 tokens).
 * Sends a tiny ~110-token JSON snapshot (NEVER raw candles, NEVER full history, NEVER bloated prompts).
 */
async function confirmCompactTradeSignal(params: {
  uid: string;
  broker: BrokerProvider;
  pair: string;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  direction: TradeDirection;
  priceInr: number;
  sig: LiveQuantitativeSignal;
  btcMacroTrend: BtcMacroTrendState;
  playbook: LocalStrategyPlaybook;
  matchedRuleLabel: string;
  defaultStopPct: number;
  defaultTargetPct: number;
  roundTripBreakEvenPct: number;
  cachedMacroBias?: string | null;
}): Promise<CompactAiConfirmResult> {
  const now = Date.now();
  const cacheKey = `${params.uid}:${params.broker}:${params.pair.toUpperCase()}:${params.direction}`;
  const cached = compactAiVerdictCache.get(cacheKey);
  if (
    cached &&
    now < cached.expiresAt &&
    Math.abs(params.priceInr - cached.refPriceInr) / Math.max(0.0001, cached.refPriceInr) <= 0.0065
  ) {
    recordVerdictCacheHit(210);
    return {
      verdict: cached.verdict,
      stopLossPct: cached.stopLossPct,
      takeProfitPct: cached.takeProfitPct,
      reason: cached.reason,
      providerLabel: `${cached.providerLabel} (Cached)`,
      fromCache: true,
      latencyMs: 0,
      tokensUsed: 0,
    };
  }

  const minTp = round2(params.roundTripBreakEvenPct + 0.25);
  const emaStack =
    params.sig.ema9Inr > params.sig.ema21Inr && params.sig.ema21Inr > params.sig.ema50Inr
      ? '9>21>50'
      : params.sig.ema9Inr < params.sig.ema21Inr && params.sig.ema21Inr < params.sig.ema50Inr
        ? '9<21<50'
        : params.sig.ema9Inr > params.sig.ema21Inr
          ? '9>21'
          : '9<21';
  const vwapDiffPct =
    params.sig.vwapInr > 0
      ? round2(((params.priceInr - params.sig.vwapInr) / params.sig.vwapInr) * 100)
      : 0;

  // Strictly compact prompt (~35 sys tokens + ~90 user tokens; max_tokens: 150, temperature: 0.1)
  const sysPrompt = `Crypto trade gate. Approve valid Playbook setups, reject traps/overextended moves. Return JSON only: {"v":"APPROVE"|"REJECT","sl":<0.5-3.2>,"tp":<${minTp}-6.0>,"r":"<under 60 chars>"}`;
  const compactSnapshot = JSON.stringify({
    coin: params.pair,
    mkt: params.marketType,
    dir: params.direction,
    px: round2(params.priceInr),
    rsi: round2(params.sig.rsi14),
    ema: emaStack,
    macd: round2(params.sig.macdHist),
    vwapPct: vwapDiffPct,
    volX: round2(params.sig.volumeRatio),
    score: params.sig.confluenceScore,
    btc: params.btcMacroTrend,
    macro: params.cachedMacroBias || 'NEUTRAL',
    pbRule: `${params.matchedRuleLabel} (v${params.playbook.version})`,
    rr: `SL ${params.defaultStopPct}% / TP ${params.defaultTargetPct}% (BE ${params.roundTripBreakEvenPct}%)`,
  });

  const parseCompact = (
    rawText: string,
    providerLabel: string,
    latencyMs: number,
    tokensUsed: number
  ): CompactAiConfirmResult => {
    const parsed = JSON.parse(extractJsonObject(rawText)) as Record<string, unknown>;
    const rawV = String(parsed.v || parsed.verdict || parsed.action || 'REJECT')
      .trim()
      .toUpperCase();
    const verdict: 'APPROVE' | 'REJECT' =
      rawV === 'APPROVE' || rawV === 'APPROVED' || rawV === 'BUY' || rawV === 'SELL' || rawV === 'YES'
        ? 'APPROVE'
        : 'REJECT';
    const stopLossPct = round2(
      Math.max(0.5, Math.min(3.2, Number(parsed.sl) || params.defaultStopPct))
    );
    const takeProfitPct = round2(
      Math.max(minTp, Math.min(6.0, Number(parsed.tp) || params.defaultTargetPct))
    );
    const reason = String(parsed.r || parsed.reason || `${verdict} by fast AI gate`).slice(0, 90);

    compactAiVerdictCache.set(cacheKey, {
      verdict,
      stopLossPct,
      takeProfitPct,
      reason,
      providerLabel,
      refPriceInr: params.priceInr,
      cachedAt: now,
      expiresAt: now + COMPACT_VERDICT_CACHE_TTL_MS,
    });
    if (compactAiVerdictCache.size > 200) {
      const oldestKey = compactAiVerdictCache.keys().next().value;
      if (oldestKey) compactAiVerdictCache.delete(oldestKey);
    }

    return {
      verdict,
      stopLossPct,
      takeProfitPct,
      reason,
      providerLabel,
      fromCache: false,
      latencyMs,
      tokensUsed,
    };
  };

  // Fastest Active Model First: Google Gemini Flash (gemini-2.5-flash) -> Fast NVIDIA Failover (single call, NO redundant cross-check)
  if (isAiProviderReady('google')) {
    try {
      const gem = await callGeminiAiCompletion({
        contents: compactSnapshot,
        systemInstruction: sysPrompt,
        expectJson: true,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            v: { type: Type.STRING, enum: ['APPROVE', 'REJECT'] },
            sl: { type: Type.NUMBER },
            tp: { type: Type.NUMBER },
            r: { type: Type.STRING },
          },
          required: ['v', 'sl', 'tp', 'r'],
        },
        maxOutputTokens: COMPACT_AI_MAX_TOKENS,
        temperature: 0.1,
        preferFastModel: true,
        usageCategory: 'live_confirm',
        timeoutMs: 6_500,
      });
      return parseCompact(
        gem.text,
        `Gemini Fast (${gem.model})`,
        gem.latencyMs,
        gem.promptTokens + gem.completionTokens
      );
    } catch {
      if (isAiProviderReady('nvidia')) {
        dualAiStats.google.failoverCount += 1;
      }
    }
  }

  if (isAiProviderReady('nvidia')) {
    try {
      const nv = await callNvidiaAiCompletion({
        systemPrompt: sysPrompt,
        userPrompt: compactSnapshot,
        expectJson: true,
        maxTokens: COMPACT_AI_MAX_TOKENS,
        temperature: 0.1,
        preferFastModel: true,
        usageCategory: 'live_confirm',
        timeoutMs: 6_500,
      });
      return parseCompact(
        nv.text,
        `NVIDIA Fast (${nv.model.split('/').pop()})`,
        nv.latencyMs,
        nv.promptTokens + nv.completionTokens
      );
    } catch {
      // Both failed
    }
  }

  return {
    verdict: 'REJECT',
    stopLossPct: params.defaultStopPct,
    takeProfitPct: params.defaultTargetPct,
    reason: 'Both AI engines unavailable — NO AI ANALYSIS = NO TRADE guard active.',
    providerLabel: 'Paused (AI Unavailable)',
    fromCache: false,
    latencyMs: 0,
    tokensUsed: 0,
    bothAiUnavailable: true,
  };
}

async function runIsolatedPaperTick(st: UserAutoPilotState): Promise<void> {
  const paper = st.paperTrading;
  if (!paper.enabled) return;
  const broker = st.activeBroker;
  paper.broker = broker;
  try {
    const tickers = await fetchBrokerMarketTickers(broker);
    const byPair = new Map(tickers.map((t) => [t.pair, t]));
    const fees = getBrokerFeeSchedule(broker);
    paper.lastEvaluatedAt = Date.now();

    if (paper.openPosition) {
      const pos = paper.openPosition;
      const isShort = pos.direction === 'SHORT';
      const live = byPair.get(pos.pair);
      if (!live) return;
      const refPx = isShort
        ? live.askInr || live.lastPriceInr
        : live.bidInr || live.lastPriceInr;
      pos.currentPriceInr = refPx;
      const preview = calculateNetTradeBreakdown({
        quantity: pos.quantity,
        entryPriceInr: pos.entryPriceInr,
        exitPriceInr: refPx,
        feePct: fees.feePct,
        slippagePct: fees.slippagePct,
        tdsPct: fees.tdsPct,
        gstPct: fees.gstPct,
        direction: pos.direction || 'LONG',
      });
      const netIfClosed = round2(preview.netRealizedPnlInr);
      pos.unrealizedPnlInr = netIfClosed;
      pos.troughPriceInr = isShort
        ? Math.max(pos.troughPriceInr ?? pos.entryPriceInr, refPx)
        : Math.min(pos.troughPriceInr ?? pos.entryPriceInr, refPx);
      const paperDdPct =
        pos.entryPriceInr > 0
          ? round2(
              Math.max(
                0,
                isShort
                  ? ((pos.troughPriceInr - pos.entryPriceInr) / pos.entryPriceInr) * 100
                  : ((pos.entryPriceInr - pos.troughPriceInr) / pos.entryPriceInr) * 100
              )
            )
          : 0;
      pos.maxDrawdownPct = Math.max(pos.maxDrawdownPct ?? 0, paperDdPct);

      // Bidirectional trailing stop in paper mode
      if (isShort) {
        if (refPx <= pos.entryPriceInr * 0.99) {
          const trail = round2(refPx * 1.008);
          if (trail < pos.stopLossInr) {
            pos.stopLossInr = trail;
          }
        }
      } else if (refPx >= pos.entryPriceInr * 1.01) {
        const trail = round2(refPx * 0.992);
        if (trail > pos.stopLossInr) {
          pos.stopLossInr = trail;
        }
      }

      const hitPaperStop = isShort ? refPx >= pos.stopLossInr : refPx <= pos.stopLossInr;
      const hitPaperTarget = isShort ? refPx <= pos.targetPriceInr : refPx >= pos.targetPriceInr;

      if (hitPaperStop || hitPaperTarget) {
        const exitReason = hitPaperTarget ? 'Target Hit' : 'Stop-Loss Hit';
        const feesTotal = round2(preview.buyFeeGstInr + preview.sellFeeGstInr + preview.sellTdsInr);
        paper.virtualCashInr = round2(paper.virtualCashInr + pos.grossBuyInr + netIfClosed);
        paper.realizedNetPnlInr = round2(paper.realizedNetPnlInr + netIfClosed);
        paper.tradesCount += 1;
        if (netIfClosed > 0) paper.winsCount += 1;
        paper.closedTrades.unshift({
          id: `ptrade_${Date.now()}`,
          pair: pos.pair,
          direction: pos.direction || 'LONG',
          strategy: pos.strategy,
          entryPriceInr: pos.entryPriceInr,
          exitPriceInr: refPx,
          quantity: pos.quantity,
          feesInr: feesTotal,
          netPnlInr: netIfClosed,
          exitReason,
          closedAt: Date.now(),
        });
        if (paper.closedTrades.length > 50) paper.closedTrades.length = 50;

        // Record paper trade outcome into adaptive pattern memory (feeds backtest/paper verification!)
        const paperCtx =
          pos.entryContext ||
          buildEntryContext({
            ticker: live,
            marketType: isShort
              ? 'FUTURES'
              : broker === 'coindcx'
                ? 'SPOT'
                : /^(C|P)-/i.test(pos.pair)
                  ? 'OPTIONS'
                  : 'FUTURES',
            tsMs: pos.openedAt,
          });
        enqueueLearningSnapshot(
          st,
          createLearningSnapshot({
            pair: pos.pair,
            broker,
            outcomeKind: 'PAPER_TRADE',
            strategyUsed: pos.strategy,
            context: paperCtx,
            holdDurationSec: Math.max(0, Math.round((Date.now() - pos.openedAt) / 1000)),
            feesInr: feesTotal,
            netPnlInr: netIfClosed,
            maxDrawdownPct: pos.maxDrawdownPct ?? paperDdPct,
            exitReason,
          }),
          true
        );

        paper.openPosition = null;
        paper.statusNote = `Paper closed ${isShort ? 'SELL / SHORT' : 'BUY / LONG'} ${pos.pair} (${exitReason}) · Net ${netIfClosed >= 0 ? '+' : ''}₹${netIfClosed.toFixed(2)}.`;
      } else {
        paper.statusNote = `Paper holding ${isShort ? 'SELL / SHORT' : 'BUY / LONG'} ${pos.pair} @ ₹${refPx.toLocaleString('en-IN')} · Unrealized ${netIfClosed >= 0 ? '+' : ''}₹${netIfClosed.toFixed(2)}.`;
      }
      return;
    }

    if (paper.virtualCashInr < 100) return;
    // CACHE-FIRST: Read Local Strategy Playbook from hot cache BEFORE market scanning or AI confirmation
    const { playbook } = getCachedLocalStrategyPlaybook(st);
    if (!playbook.allowLong && !playbook.allowShort) {
      paper.statusNote = `Paused (Paper · Playbook v${playbook.version}) — Both LONG and SHORT disabled in cached Playbook.`;
      return;
    }
    const allocCap = round2(Math.min(paper.virtualCashInr * 0.25, 25000));
    const { signals } = await computeQuantitativeBundle(
      broker,
      st.executionMode,
      allocCap,
      byPair,
      playbook.preferredCoins
    );
    const btcMacroTrend = detectBtcMacroTrend(signals, tickers);
    st.btcMacroTrend = btcMacroTrend;
    const minPaperGate = Math.max(
      st.executionMode === 'CAPITAL_SHIELD'
        ? STRICT_SHIELD_CONFIRMATION_SCORE
        : STRICT_MIN_CONFIRMATION_SCORE,
      playbook.minEntryConfidence
    );

    // STEP 1 (0 TOKENS): Filter & rank signals against the cached Local Strategy Playbook FIRST
    const paperFilterStart = performance.now();
    const safePaperPrefCoins = Array.isArray(playbook?.preferredCoins) ? playbook.preferredCoins : [];
    const safePaperPrefStrategies = Array.isArray(playbook?.preferredStrategies)
      ? playbook.preferredStrategies
      : [];
    const readyCandidates = signals.filter((s) => {
      try {
        if (!s || !s.pair || !s.signalReady || s.chopDetected) return false;
        if (s.signalBias !== 'LONG' && s.signalBias !== 'SHORT') return false;
        const isShortCand = s.signalBias === 'SHORT';
        if (isShortCand && !playbook.allowShort) return false;
        if (!isShortCand && !playbook.allowLong) return false;
        if (s.confluenceScore < minPaperGate) return false;
        const rsiBounds = isShortCand ? playbook.shortRsiRange : playbook.longRsiRange;
        const pRsiMin = Array.isArray(rsiBounds) ? Number(rsiBounds[0]) : isShortCand ? 27 : 44;
        const pRsiMax = Array.isArray(rsiBounds) ? Number(rsiBounds[1]) : isShortCand ? 56 : 73;
        const emaOk = isShortCand ? s.ema9Inr < s.ema21Inr : s.ema9Inr > s.ema21Inr;
        if (!emaOk || s.rsi14 < pRsiMin || s.rsi14 > pRsiMax || s.volumeRatio < playbook.minVolumeRatio) {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    });
    recordDeterministicFilterSpeed(round2(Math.max(0.1, performance.now() - paperFilterStart)));

    if (readyCandidates.length === 0) {
      const top = signals[0];
      const failedHint = top?.confirmationChecks?.failedReasons?.[0] || 'Playbook EMA/RSI/Vol alignment';
      paper.statusNote = `Playbook v${playbook.version} Cache Filter (${getBrokerLabel(broker)} · ${signals.length} pairs) — best ${top?.pair ?? 'BTC'} ${top?.confluenceScore ?? 0}% (needs ≥${minPaperGate}%), waiting for ${failedHint} (0 tokens).`;
      return;
    }

    const aiRisk = computeAiDynamicRiskProfile({
      signals,
      mode: st.executionMode,
      roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
      killSwitchActive: false,
      confirmedNetPnlInr: paper.realizedNetPnlInr,
      investmentInr: paper.virtualCapitalInr,
      profitTargetInr: round2(paper.virtualCapitalInr * 0.1),
      broker,
    });

    // DETERMINISTIC PRE-SCREENING BEFORE ANY LLM CALL:
    // Filter out candidates blocked by Penalty Rules & prioritize cached Playbook preferred coins/strategies
    const paperPreScreened = readyCandidates
      .filter((cand) => {
        try {
          if (!cand || !cand.pair) return false;
          const tCand = byPair.get(cand.pair);
          if (!tCand) return false;
          const candDir: 'LONG' | 'SHORT' = cand.signalBias === 'SHORT' ? 'SHORT' : 'LONG';
          const candMarketType: 'SPOT' | 'FUTURES' | 'OPTIONS' =
            candDir === 'SHORT'
              ? 'FUTURES'
              : broker === 'coindcx'
                ? 'SPOT'
                : /^(C|P)-/i.test(String(cand.pair ?? ''))
                  ? 'OPTIONS'
                  : 'FUTURES';
          const preAudit = auditProposedTradeAgainstReflections({
            reflections: st.tradeReflections,
            learnedPatterns: st.learnedPatterns,
            pair: cand.pair,
            direction: candDir,
            sig: cand,
            ticker: tCand,
            marketType: candMarketType,
            btcMacroTrend,
            stopLossPct: Math.min(aiRisk.aiDynamicStopLossPct || 1.25, playbook.optimalStopLossPct || 1.25),
            takeProfitPct: aiRisk.aiDynamicTargetPct || 2.1,
          });
          return preAudit.allowed;
        } catch {
          return false;
        }
      })
      .sort((a, b) => {
        const coinBonusA = safePaperPrefCoins.includes(extractBaseAsset(a?.pair ?? '')) ? 6 : 0;
        const coinBonusB = safePaperPrefCoins.includes(extractBaseAsset(b?.pair ?? '')) ? 6 : 0;
        const stratTitleA = STRATEGY_CATALOG[a.recommendedStrategy]?.title ?? '';
        const stratTitleB = STRATEGY_CATALOG[b.recommendedStrategy]?.title ?? '';
        const stratBonusA = safePaperPrefStrategies.includes(stratTitleA) ? 4 : 0;
        const stratBonusB = safePaperPrefStrategies.includes(stratTitleB) ? 4 : 0;
        return (b.confluenceScore + coinBonusB + stratBonusB) - (a.confluenceScore + coinBonusA + stratBonusA);
      });

    if (paperPreScreened.length === 0) {
      paper.statusNote = `WAIT (${getBrokerLabel(broker)} · Playbook v${playbook.version}) — Candidates blocked by Playbook Penalty/Macro Guard (0 LLM calls).`;
      return;
    }

    // STEP 2 (COMPACT <=150-TOKEN FAST AI CONFIRMATION + 4-MIN CACHE) IN PAPER MODE
    const chosenSig = paperPreScreened[0];
    const paperDirection: 'LONG' | 'SHORT' = chosenSig.signalBias === 'SHORT' ? 'SHORT' : 'LONG';
    const isPaperShort = paperDirection === 'SHORT';
    const ticker = byPair.get(chosenSig.pair);
    if (!ticker) return;

    const paperMarketType: 'SPOT' | 'FUTURES' | 'OPTIONS' = isPaperShort
      ? 'FUTURES'
      : broker === 'coindcx'
        ? 'SPOT'
        : /^(C|P)-/i.test(chosenSig.pair)
          ? 'OPTIONS'
          : 'FUTURES';
    const entryPx = isPaperShort
      ? ticker.bidInr || ticker.lastPriceInr
      : ticker.askInr || ticker.lastPriceInr;
    const stratTitle = STRATEGY_CATALOG[chosenSig.recommendedStrategy].title;
    const compactConfirm = await confirmCompactTradeSignal({
      uid: st.uid,
      broker,
      pair: chosenSig.pair,
      marketType: paperMarketType,
      direction: paperDirection,
      priceInr: entryPx,
      sig: chosenSig,
      btcMacroTrend,
      playbook,
      matchedRuleLabel: stratTitle,
      defaultStopPct: Math.min(aiRisk.aiDynamicStopLossPct || 1.2, playbook.optimalStopLossPct || 1.25),
      defaultTargetPct: aiRisk.aiDynamicTargetPct || 2.15,
      roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
      cachedMacroBias: getCachedLiveInternetResearch(broker)?.macroBias ?? null,
    });

    if (compactConfirm.bothAiUnavailable) {
      paper.statusNote = `Paused (Paper) — AI Engine unavailable; NO AI ANALYSIS = NO TRADE guard active.`;
      return;
    }
    if (compactConfirm.verdict !== 'APPROVE') {
      paper.statusNote = `REJECT (Paper · ${compactConfirm.providerLabel}) — ${compactConfirm.reason}`;
      return;
    }

    const alloc = round2(Math.max(100, allocCap));
    const qty = Number((alloc / entryPx).toFixed(6));
    const stopLossInr = isPaperShort
      ? round2(entryPx * (1 + compactConfirm.stopLossPct / 100))
      : round2(entryPx * (1 - compactConfirm.stopLossPct / 100));
    const targetPriceInr = isPaperShort
      ? round2(entryPx * (1 - compactConfirm.takeProfitPct / 100))
      : round2(entryPx * (1 + compactConfirm.takeProfitPct / 100));
    const stratLabel = isPaperShort ? `${stratTitle} [SHORT]` : stratTitle;
    paper.virtualCashInr = round2(paper.virtualCashInr - alloc);
    paper.openPosition = {
      id: `ppos_${Date.now()}`,
      pair: chosenSig.pair,
      direction: paperDirection,
      strategy: stratLabel,
      quantity: qty,
      entryPriceInr: entryPx,
      grossBuyInr: alloc,
      stopLossInr,
      targetPriceInr,
      openedAt: Date.now(),
      currentPriceInr: entryPx,
      unrealizedPnlInr: 0,
      troughPriceInr: entryPx,
      maxDrawdownPct: 0,
      entryContext: buildEntryContext({
        sig: chosenSig,
        ticker,
        marketType: paperMarketType,
      }),
    };
    paper.statusNote = `Approved (Paper · ${compactConfirm.providerLabel}${compactConfirm.fromCache ? '' : ` · ${compactConfirm.latencyMs}ms`}): ${isPaperShort ? 'SELL / SHORT' : 'BUY / LONG'} ${chosenSig.pair} @ ₹${entryPx.toLocaleString('en-IN')} · SL ₹${stopLossInr.toLocaleString('en-IN')} · TP ₹${targetPriceInr.toLocaleString('en-IN')}.`;
  } catch {
    // keep paper engine resilient
  }
}

async function runSingleAutoPilotTick(st: UserAutoPilotState): Promise<void> {
  if (st.busyTick || !st.sessionId) return;
  // Allow protective stop/target & autonomous early-exit monitoring even if user clicked "Stop Trading"
  const allowNewEntries = st.running && !st.killSwitchActive;
  if (!allowNewEntries && st.activePositions.length === 0) return;

  const creds = resolveUserBrokerCredentials(st, st.activeBroker);
  if (!creds) {
    st.running = false;
    st.engineStatus = 'Paused';
    st.agentPipelineStage = 'Credentials Disconnected';
    st.statusLabel = 'Paused — Broker credentials disconnected or deactivated.';
    return;
  }

  st.busyTick = true;
  const broker = st.activeBroker;
  const brokerName = getBrokerLabel(broker);
  const fees = getBrokerFeeSchedule(broker);

  try {
    if (st.activePositions.length === 0 && st.confirmedNetPnlInr >= st.profitTargetInr && !st.extraProfitMode) {
      st.running = false;
      st.engineStatus = 'Target Reached';
      st.agentPipelineStage = 'Goal Completed';
      st.statusLabel = `Target reached (+₹${st.confirmedNetPnlInr.toFixed(2)} net realized). New entries halted; enable Extra Profit Mode to continue cautiously.`;
      return;
    }

    const drawdownFloorPct = st.aiRiskProfile.aiMaxDrawdownFloorPct || 3.0;
    const maxDrawdownInr = st.investmentInr * (drawdownFloorPct / 100);
    if (st.activePositions.length === 0 && maxDrawdownInr > 0 && -st.confirmedNetPnlInr >= maxDrawdownInr) {
      st.running = false;
      st.engineStatus = 'Paused';
      st.agentPipelineStage = 'Risk Guardrail Triggered';
      st.statusLabel = `AI Risk Engine halted new trades at -₹${Math.abs(st.confirmedNetPnlInr).toFixed(2)} (${drawdownFloorPct}% capital protection floor).`;
      pushAiLog(st, {
        stage: 'RISK',
        regime: st.currentRegime,
        pair: 'INR',
        strategy: 'Deterministic Risk Guardrail',
        confluenceScore: 0,
        decision: 'RISK PAUSE (DRAWDOWN FLOOR)',
        reason: `Daily drawdown reached -₹${Math.abs(st.confirmedNetPnlInr).toFixed(2)} (${drawdownFloorPct}% cap). Protected remaining capital.`,
      });
      return;
    }

    let tickers: NormalizedTicker[] = [];
    try {
      tickers = await fetchBrokerMarketTickers(broker);
      if (tickers.length > 0) {
        st.lastMarketDataAt = Date.now();
        st.staleDataPaused = false;
      }
    } catch (tickErr) {
      st.staleDataPaused = true;
      st.engineStatus = 'Paused';
      st.agentPipelineStage = 'Stale Data Guard';
      st.lastError = tickErr instanceof Error ? tickErr.message : 'Market feed unavailable.';
      st.statusLabel = `Paused — Market data feed unreliable on ${brokerName}. New entries suspended until live quotes recover.`;
      pushAiLog(st, {
        stage: 'RISK',
        regime: 'Feed Interrupted',
        pair: 'MARKET',
        strategy: 'Stale Data Guard',
        confluenceScore: 0,
        decision: 'PAUSED (STALE DATA)',
        reason: `Skipped new entries because ${brokerName} live market ticker feed did not respond cleanly.`,
      });
      return;
    }

    if (st.lastMarketDataAt && Date.now() - st.lastMarketDataAt > 45_000) {
      st.staleDataPaused = true;
      st.engineStatus = 'Paused';
      st.agentPipelineStage = 'Stale Data Guard';
      st.statusLabel = 'Paused — Market data older than 45s. Waiting for fresh ticks before trading.';
      return;
    }

    const byPair = new Map(tickers.map((t) => [t.pair, t]));

    // 0. BROKER API SINGLE SOURCE OF TRUTH SYNC BEFORE EVERY DECISION (ELIMINATES GHOST POSITIONS)
    let latestLiveSnap: RealBrokerSnapshot | null = null;
    try {
      latestLiveSnap = await fetchBrokerAccountSnapshot(broker, creds);
      applySnapshotToState(st, latestLiveSnap, creds.maskedKey);
      if (st.activePositions.length > 0) {
        await reconcileActivePositionsWithBrokerTruth(st, creds, latestLiveSnap);
      }
    } catch {
      // Keep running with existing verified state if transient wallet probe hiccups
    }

    // 0B. CACHE-FIRST: Read Local Strategy Playbook from hot cache BEFORE running candle/market scans
    const { playbook: cachedPlaybook } = getCachedLocalStrategyPlaybook(st);

    // Refresh shared quantitative signals every 5s (ZERO artificial cooldowns) prioritizing Playbook preferredCoins FIRST
    const now = Date.now();
    const shouldRefreshQuantBundle = now - st.lastScanAt >= 5_000 || st.liveQuantSignals.length === 0;
    let latestRankings: AutoStrategyRanking[] = [];
    let latestSignals: LiveQuantitativeSignal[] = st.liveQuantSignals;

    if (shouldRefreshQuantBundle) {
      try {
        const bundleBudget = Math.max(100, st.investmentInr || 10000);
        const bundle = await computeQuantitativeBundle(
          broker,
          st.executionMode,
          bundleBudget,
          byPair,
          cachedPlaybook.preferredCoins
        );
        latestRankings = bundle.rankings;
        latestSignals = bundle.signals;
        st.liveQuantSignals = bundle.signals;
      } catch {
        // Continue with cached quant signals if candle scan transiently fails
      }
    }

    // 1. FULL AUTONOMOUS EXIT MANAGEMENT ACROSS ALL OPEN POSITIONS
    // AI has complete freedom to lock partial profits early, trail stops, cut weakening risk, or rotate capital
    let anyClosedThisTick = false;
    if (st.activePositions.length > 0) {
      const openSnapshot = [...st.activePositions];
      const openPairSet = new Set(openSnapshot.map((p) => p.pair.toUpperCase()));
      const bestAltCandidate = latestSignals.find(
        (s) => s.signalReady && !openPairSet.has(s.pair.toUpperCase())
      );

      // Compute combined unrealized P&L across all open positions (both LONG and SHORT) to detect full session target completion
      let combinedOpenNetInr = 0;
      const netIfSoldById = new Map<string, number>();
      const exitRefPxById = new Map<string, number>();
      for (const pos of openSnapshot) {
        const isShort = pos.direction === 'SHORT';
        const live = byPair.get(pos.pair);
        const currentExitRefPx = isShort
          ? live?.askInr || live?.lastPriceInr || pos.entryPriceInr
          : live?.bidInr || live?.lastPriceInr || pos.entryPriceInr;
        exitRefPxById.set(pos.positionId, currentExitRefPx);
        const preview = calculateNetTradeBreakdown({
          quantity: pos.quantity,
          entryPriceInr: pos.entryPriceInr,
          exitPriceInr: currentExitRefPx,
          feePct: fees.feePct,
          slippagePct: 0,
          tdsPct: fees.tdsPct,
          gstPct: fees.gstPct,
          direction: pos.direction || 'LONG',
        });
        const netNow = round2(preview.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr));
        netIfSoldById.set(pos.positionId, netNow);
        combinedOpenNetInr += netNow;
      }

      const combinedLocksFullTarget =
        !st.extraProfitMode &&
        st.profitTargetInr > 0 &&
        combinedOpenNetInr > 0 &&
        st.confirmedNetPnlInr + combinedOpenNetInr >= st.profitTargetInr;

      for (const pos of openSnapshot) {
        const isShort = pos.direction === 'SHORT';
        const dirLabel = isShort ? 'SELL / SHORT' : 'BUY / LONG';
        const currentExitRefPx = exitRefPxById.get(pos.positionId) ?? pos.entryPriceInr;
        const currentNetIfSold = netIfSoldById.get(pos.positionId) ?? 0;

        // Track favorable peak, adverse trough & max drawdown symmetrically for LONG and SHORT
        pos.peakPriceInr = isShort
          ? Math.min(pos.peakPriceInr ?? pos.entryPriceInr, currentExitRefPx)
          : Math.max(pos.peakPriceInr ?? pos.entryPriceInr, currentExitRefPx);
        pos.troughPriceInr = isShort
          ? Math.max(pos.troughPriceInr ?? pos.entryPriceInr, currentExitRefPx)
          : Math.min(pos.troughPriceInr ?? pos.entryPriceInr, currentExitRefPx);
        const liveDrawdownPct =
          pos.entryPriceInr > 0
            ? round2(
                Math.max(
                  0,
                  isShort
                    ? ((pos.troughPriceInr - pos.entryPriceInr) / pos.entryPriceInr) * 100
                    : ((pos.entryPriceInr - pos.troughPriceInr) / pos.entryPriceInr) * 100
                )
              )
            : 0;
        pos.maxDrawdownPct = Math.max(pos.maxDrawdownPct ?? 0, liveDrawdownPct);
        pos.peakNetPnlInr = Math.max(pos.peakNetPnlInr ?? 0, currentNetIfSold);

        const gainPct = isShort
          ? ((pos.entryPriceInr - currentExitRefPx) / pos.entryPriceInr) * 100
          : ((currentExitRefPx - pos.entryPriceInr) / pos.entryPriceInr) * 100;
        const peakGainPct = isShort
          ? ((pos.entryPriceInr - pos.peakPriceInr) / pos.entryPriceInr) * 100
          : ((pos.peakPriceInr - pos.entryPriceInr) / pos.entryPriceInr) * 100;
        const pullbackFromPeakPct =
          pos.peakPriceInr > 0
            ? isShort
              ? Math.max(0, ((currentExitRefPx - pos.peakPriceInr) / pos.peakPriceInr) * 100)
              : Math.max(0, ((pos.peakPriceInr - currentExitRefPx) / pos.peakPriceInr) * 100)
            : 0;
        const targetCapturedPct =
          st.profitTargetInr > 0 ? round2((currentNetIfSold / st.profitTargetInr) * 100) : 0;
        const heldMinutes = round2((Date.now() - pos.openedAt) / 60_000);

        // Dynamic Trailing Stop-Loss ratcheting (UP for LONG, DOWN for SHORT)
        const trailTriggerPct = Math.max(0.65, (st.aiRiskProfile.aiDynamicStopLossPct || 1.2) * 0.65);
        if (gainPct >= trailTriggerPct) {
          const trailGapPct = Math.max(0.45, (st.aiRiskProfile.aiDynamicStopLossPct || 1.2) * 0.55);
          const newTrailingStop = isShort
            ? round2(currentExitRefPx * (1 + trailGapPct / 100))
            : round2(currentExitRefPx * (1 - trailGapPct / 100));
          const improvedTrail = isShort
            ? newTrailingStop < pos.stopLossInr
            : newTrailingStop > pos.stopLossInr;
          if (improvedTrail) {
            pos.stopLossInr = newTrailingStop;
            pos.trailingStopActive = true;
            pushAiLog(st, {
              stage: 'EXIT',
              regime: st.currentRegime,
              pair: pos.pair,
              direction: pos.direction || 'LONG',
              strategy: pos.strategyUsed,
              confluenceScore: pos.confluenceScore,
              decision: isShort ? 'TRAILING STOP LOWERED (SHORT)' : 'TRAILING STOP RAISED (LONG)',
              reason: `Tightened trailing stop on ${dirLabel} ${pos.pair} to ₹${newTrailingStop.toLocaleString('en-IN')} (+${gainPct.toFixed(2)}% favorable move, ${targetCapturedPct >= 0 ? `+${targetCapturedPct.toFixed(0)}%` : `${targetCapturedPct.toFixed(0)}%`} of target).`,
            });
          }
        }

        const locksFullTargetNow =
          combinedLocksFullTarget ||
          (!st.extraProfitMode &&
            st.profitTargetInr > 0 &&
            currentNetIfSold > 0 &&
            st.confirmedNetPnlInr + currentNetIfSold >= st.profitTargetInr);

        const hitStop = isShort
          ? currentExitRefPx >= pos.stopLossInr
          : currentExitRefPx <= pos.stopLossInr;
        const hitTarget = isShort
          ? currentExitRefPx <= pos.targetPriceInr || locksFullTargetNow
          : currentExitRefPx >= pos.targetPriceInr || locksFullTargetNow;

        // Deterministic Exit Pre-Screening BEFORE invoking LLM (stops 4s/8s LLM quota burn):
        // Hard SL, trailing SL, and TP already execute deterministically with 0 LLM calls.
        // Only consult LLM when an actual deterministic reversal, profit-pullback, or strong rotation trigger fires!
        let aiAutonomousExit = false;
        let aiExitReason = '';
        let aiExitDecisionTag = isShort
          ? 'ORDER PLACED: COVER SHORT (AI EXIT)'
          : 'ORDER PLACED: SELL LONG (AI EXIT)';
        const heldSig = latestSignals.find((s) => s.pair === pos.pair);
        // 100% DETERMINISTIC PLAYBOOK EXIT ENGINE (ZERO LLM LATENCY, ZERO API CALLS)
        const momentumReversalTriggered = Boolean(
          heldSig &&
            heldMinutes >= 3 &&
            (isShort
              ? heldSig.ema9Inr > heldSig.ema21Inr && heldSig.macdHist > 0 && heldSig.rsi14 > 54
              : heldSig.ema9Inr < heldSig.ema21Inr && heldSig.macdHist < 0 && heldSig.rsi14 < 46)
        );
        const profitPullbackTriggered =
          currentNetIfSold > 0 && targetCapturedPct >= 25 && pullbackFromPeakPct >= 0.45;

        if (!hitStop && !hitTarget && (profitPullbackTriggered || (momentumReversalTriggered && currentNetIfSold > 0))) {
          aiAutonomousExit = true;
          if (profitPullbackTriggered) {
            aiExitDecisionTag = `EARLY PROFIT LOCK (${isShort ? 'SHORT' : 'LONG'} +${Math.max(1, Math.round(targetCapturedPct))}%)`;
            aiExitReason = `[Playbook v${st.strategyPlaybook.version} · Zero-LLM Exit] Locked +${targetCapturedPct.toFixed(0)}% of target after ${pullbackFromPeakPct.toFixed(2)}% pullback from peak.`;
          } else {
            aiExitDecisionTag = isShort
              ? 'PLAYBOOK REVERSAL EXIT (COVER SHORT)'
              : 'PLAYBOOK REVERSAL EXIT (SELL LONG)';
            aiExitReason = `[Playbook v${st.strategyPlaybook.version} · Zero-LLM Exit] Confirmed EMA/MACD/RSI reversal while net profitable (+₹${currentNetIfSold.toFixed(2)}).`;
          }
        }

        if (hitStop || hitTarget || aiAutonomousExit) {
          let sellOrderId = '';
          let executedQty = pos.quantity;
          let executedPriceInr = currentExitRefPx;

          try {
            if (pos.broker === 'coindcx' && (pos.marketType === 'FUTURES' || isShort)) {
              const closeRes = await executeRealCoinDcxFuturesOrder(creds, {
                side: isShort ? 'buy' : 'sell',
                pair: pos.futuresPair || pos.pair,
                exactQty: pos.quantity,
                referencePriceInr: currentExitRefPx,
                reduceOnly: true,
              });
              sellOrderId = closeRes.orderId;
              executedQty = closeRes.executedQty;
              executedPriceInr = closeRes.executedPriceInr;
            } else if (pos.broker === 'coindcx') {
              // CoinDCX Spot: SELL is exclusively used to exit an existing Spot LONG position
              const sellRes = await executeRealCoinDcxSpotOrder(creds, {
                side: 'sell',
                pair: pos.pair,
                desiredQuantity: pos.quantity,
                referencePriceInr: currentExitRefPx,
              });
              sellOrderId = sellRes.orderId;
              executedQty = sellRes.executedQty;
              executedPriceInr = sellRes.executedPriceInr;
            } else {
              const sellRes = await executeRealDeltaOrder(creds, {
                side: isShort ? 'buy' : 'sell',
                symbol: pos.pair,
                exactLots: pos.lots || 1,
                reduceOnly: true,
              });
              sellOrderId = sellRes.orderId;
              executedQty = sellRes.executedBaseQty;
              executedPriceInr = sellRes.executedPriceInr;
            }
          } catch (sellErr) {
            const verifySnap = await fetchBrokerAccountSnapshot(broker, creds).catch(() => null);
            if (verifySnap) {
              applySnapshotToState(st, verifySnap, creds.maskedKey);
              if (!isPositionStillOpenOnBroker(broker, pos, verifySnap)) {
                await reconcileActivePositionsWithBrokerTruth(st, creds, verifySnap, {
                  ignoreGraceWindow: true,
                  reasonOverride: 'Closed & Reconciled',
                });
                anyClosedThisTick = true;
                continue;
              }
            }
            throw sellErr;
          }

          const settled = calculateNetTradeBreakdown({
            quantity: executedQty,
            entryPriceInr: pos.entryPriceInr,
            exitPriceInr: executedPriceInr,
            feePct: fees.feePct,
            slippagePct: 0,
            tdsPct: fees.tdsPct,
            gstPct: fees.gstPct,
            direction: pos.direction || 'LONG',
          });

          const realizedNet = round2(
            settled.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr)
          );
          st.confirmedNetPnlInr = round2(st.confirmedNetPnlInr + realizedNet);
          const goalDone = st.profitTargetInr > 0 && st.confirmedNetPnlInr >= st.profitTargetInr;
          const finalCapturedPct =
            st.profitTargetInr > 0 ? round2((realizedNet / st.profitTargetInr) * 100) : 0;

          const humanExitSummary = hitTarget
            ? locksFullTargetNow
              ? `Target locked (${dirLabel} +₹${realizedNet.toFixed(2)} net)`
              : `Take-profit hit (${dirLabel} +₹${realizedNet.toFixed(2)} net)`
            : aiAutonomousExit
              ? aiExitReason
              : pos.trailingStopActive
                ? `Trailing stop locked (${dirLabel} +₹${realizedNet.toFixed(2)} net)`
                : `Protective stop-loss triggered (${dirLabel} ₹${realizedNet.toFixed(2)} net)`;

          st.pendingEvents.push({
            eventId: `ev_close_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'CLOSE_SELL',
            sessionId: st.sessionId,
            positionId: pos.positionId,
            pair: pos.pair,
            direction: pos.direction || 'LONG',
            quantity: executedQty,
            entryPriceInr: pos.entryPriceInr,
            grossBuyInr: pos.grossBuyInr,
            buyFeeGstInr: pos.buyFeeGstInr,
            stopLossInr: pos.stopLossInr,
            targetPriceInr: pos.targetPriceInr,
            exitPriceInr: executedPriceInr,
            grossSellInr: settled.grossSellInr,
            sellFeeGstInr: settled.sellFeeGstInr,
            sellTdsInr: settled.sellTdsInr,
            netRealizedPnlInr: realizedNet,
            brokerOrderId: sellOrderId,
            brokerLabel: brokerName,
            strategyUsed: pos.strategyUsed,
            exitReason: humanExitSummary.slice(0, 140),
            sessionTargetReached: goalDone && !st.extraProfitMode,
            timestamp: Date.now(),
          });

          pushAiLog(st, {
            stage: 'EXIT',
            regime: st.currentRegime,
            pair: pos.pair,
            direction: pos.direction || 'LONG',
            strategy: pos.strategyUsed,
            confluenceScore: pos.confluenceScore,
            decision: hitTarget
              ? isShort
                ? 'ORDER PLACED: COVER SHORT (TP)'
                : 'ORDER PLACED: SELL LONG (TP)'
              : aiAutonomousExit
                ? aiExitDecisionTag
                : pos.trailingStopActive
                  ? isShort
                    ? 'ORDER PLACED: COVER SHORT (TRAIL SL)'
                    : 'ORDER PLACED: SELL LONG (TRAIL SL)'
                  : isShort
                    ? 'ORDER PLACED: COVER SHORT (SL)'
                    : 'ORDER PLACED: SELL LONG (SL)',
            reason: `Order #${sellOrderId} · ${isShort ? 'Covered SHORT' : 'Sold LONG'} ${executedQty} ${pos.pair} on ${brokerName} @ ₹${executedPriceInr.toLocaleString('en-IN')} · Net ${realizedNet >= 0 ? '+' : ''}₹${realizedNet.toFixed(2)}${finalCapturedPct > 0 ? ` (+${finalCapturedPct.toFixed(0)}% of target)` : ''}. ${humanExitSummary}`.trim(),
          });

          st.activePositions = st.activePositions.filter((p) => p.positionId !== pos.positionId);
          anyClosedThisTick = true;

          // Store structured Learning Snapshot for every completed live trade and trigger post-trade Pattern Learning Loop
          const exitLabelCategory = hitTarget
            ? 'Target Hit'
            : aiAutonomousExit
              ? realizedNet > 0
                ? 'Early Profit Lock'
                : 'Reversal Exit'
              : pos.trailingStopActive
                ? 'Early Profit Lock'
                : 'Stop-Loss Hit';
          const exitCtx =
            pos.entryContext ||
            buildEntryContext({
              sig: latestSignals.find((s) => s.pair === pos.pair) ?? null,
              ticker: byPair.get(pos.pair) ?? null,
              marketType: pos.marketType || (pos.broker === 'coindcx' ? 'SPOT' : 'FUTURES'),
              tsMs: pos.openedAt,
            });
          enqueueLearningSnapshot(
            st,
            createLearningSnapshot({
              pair: pos.pair,
              broker: pos.broker,
              outcomeKind: 'COMPLETED_TRADE',
              strategyUsed: pos.strategyUsed,
              context: exitCtx,
              holdDurationSec: Math.max(0, Math.round((Date.now() - pos.openedAt) / 1000)),
              feesInr: round2(pos.buyFeeGstInr + settled.sellFeeGstInr + settled.sellTdsInr),
              netPnlInr: realizedNet,
              maxDrawdownPct: pos.maxDrawdownPct ?? 0,
              exitReason: `${exitLabelCategory}: ${humanExitSummary}`.slice(0, 140),
            }),
            true
          );

          if (goalDone && !st.extraProfitMode) {
            st.running = false;
            st.engineStatus = 'Target Reached';
            st.agentPipelineStage = 'Goal Completed';
            st.statusLabel = `Profit target reached (+₹${st.confirmedNetPnlInr.toFixed(2)} net). Order #${sellOrderId} closed ${pos.pair}.`;
          }
        }
      }

      if (anyClosedThisTick) {
        // Zero post-trade cooldown: allow immediate re-deployment into the next live opportunity on this same cycle
        st.lastScanAt = 0;
        const snapAfterExit = await fetchBrokerAccountSnapshot(broker, creds);
        applySnapshotToState(st, snapAfterExit, creds.maskedKey);
      }

      if (st.activePositions.length > 0) {
        const openPairsLabel = st.activePositions.map((p) => p.pair).join(', ');
        st.engineStatus = st.running ? 'Trading Active' : 'Stopped';
        st.agentPipelineStage = `Multi-Trade Manager · ${st.activePositions.length} Active Position${st.activePositions.length === 1 ? '' : 's'}`;
        st.statusLabel = `${st.running ? 'Trading Active' : 'Stopped (managing open trades)'} · ${st.activePositions.length} open (${openPairsLabel}) · Live Unrealized ${combinedOpenNetInr >= 0 ? '+' : ''}₹${combinedOpenNetInr.toFixed(2)} · AI Profit-Lock & Multi-Trade Scanning active.`;
      }
    }

    // Stop new entries if user paused/stopped trading or target already completed
    if (!allowNewEntries || (!st.extraProfitMode && st.profitTargetInr > 0 && st.confirmedNetPnlInr >= st.profitTargetInr)) {
      return;
    }

    // 2. UNRESTRICTED MULTI-COIN / MULTI-FUTURES ENTRY SCANNER (ZERO POST-TRADE COOLDOWN)
    // AI can open and manage multiple simultaneous trades across different coins/Futures contracts,
    // strictly bounded ONLY by user's Investment Amount and live available broker margin.
    if (!shouldRefreshQuantBundle && !anyClosedThisTick) {
      if (st.activePositions.length === 0) {
        st.engineStatus = 'Monitoring';
        st.agentPipelineStage = 'AI Scanning · Monitoring Live Market Ticks';
      }
      return;
    }

    st.lastScanAt = now;
    // Immediately unlock any stale Trade Entry Guard / AI Outage lock as soon as at least 1 Gemini key OR NVIDIA AI is healthy
    const liveRoutingCheck = computeDualAiRoutingStatus();
    if (!liveRoutingCheck.entriesPausedByAiOutage) {
      if (st.lastError && /both ai|unavailable|rate-limited|entries paused/i.test(st.lastError)) {
        st.lastError = null;
      }
      if (st.agentPipelineStage && /both ai engines unavailable/i.test(st.agentPipelineStage)) {
        st.agentPipelineStage = 'AI Scanning · Unlocked & Ready';
      }
    }
    if (st.activePositions.length === 0) {
      st.engineStatus = 'Researching';
      st.agentPipelineStage = 'AI Scanning · Live 15m Candles & Multi-Pair Setups';
      st.statusLabel = `Scanning live 15m setups across ${brokerName}...`;
    }

    const snap =
      !anyClosedThisTick && latestLiveSnap
        ? latestLiveSnap
        : await fetchBrokerAccountSnapshot(broker, creds);
    applySnapshotToState(st, snap, creds.maskedKey);
    if (st.activePositions.length > 0) {
      await reconcileActivePositionsWithBrokerTruth(st, creds, snap);
    }

    // Strictly respect user's total authorized Investment Amount across ALL simultaneous open trades
    const totalDeployedInr = round2(
      st.activePositions.reduce((sum, p) => sum + p.grossBuyInr + p.buyFeeGstInr, 0)
    );
    const sessionRemainingBudget = Math.max(
      0,
      st.investmentInr + Math.min(0, st.confirmedNetPnlInr) - totalDeployedInr
    );
    let remainingWalletCapInr = round2(Math.min(sessionRemainingBudget, snap.inrAvailable * 0.99));

    if (remainingWalletCapInr <= 0) {
      if (st.activePositions.length === 0) {
        st.running = false;
        st.engineStatus = 'Paused';
        st.agentPipelineStage = 'Capital Limit Reached';
        st.lastError = `Available ${brokerName} balance (₹${snap.inrAvailable.toLocaleString('en-IN')}) or remaining authorized capital is ₹0.`;
        st.statusLabel = `Skipped: Insufficient free trading balance (₹${snap.inrAvailable.toLocaleString('en-IN')}) on ${brokerName}.`;
      }
      return;
    }

    const signals = latestSignals;
    const rankings = latestRankings;

    if (st.activePositions.length === 0) {
      st.engineStatus = 'Analysing';
      st.agentPipelineStage = 'Dual AI Signal & Multi-Trade Allocation';
    }

    const aiRisk = computeAiDynamicRiskProfile({
      signals,
      mode: st.executionMode,
      roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
      killSwitchActive: st.killSwitchActive,
      confirmedNetPnlInr: st.confirmedNetPnlInr,
      investmentInr: st.investmentInr,
      profitTargetInr: st.profitTargetInr,
      broker,
    });
    st.aiRiskProfile = aiRisk;
    const btcMacroTrend = detectBtcMacroTrend(signals, tickers);
    st.btcMacroTrend = btcMacroTrend;
    // Live Internet Research is read from cache here; refresh ONLY lazily if a deterministic candidate passes pre-screening below (prevents idle Gemini 429 quota burn)

    const extraProfitSizeMultiplier =
      st.extraProfitMode && st.confirmedNetPnlInr >= st.profitTargetInr ? 0.5 : 1.0;

    const feeGstRate = (fees.feePct / 100) * (1 + fees.gstPct / 100);

    // Fetch exchange specs once for this cycle to enforce real broker minimum order / 1-lot sizes
    let coinDcxSpecs: Map<string, { min_quantity: number; min_notional: number }> | null = null;
    let deltaSpecsBundle: { usdInr: number; specs: Map<string, DeltaContractSpec> } | null = null;
    if (broker === 'coindcx') {
      try {
        coinDcxSpecs = await getCoinDcxMarketSpecs();
      } catch {
        coinDcxSpecs = null;
      }
    } else {
      deltaSpecsBundle = await fetchDeltaTickersAndSpecs();
    }

    const computePairMinNotionalInr = (pair: string): number => {
      try {
        if (!pair) return Number.POSITIVE_INFINITY;
        const t = byPair.get(pair);
        if (!t) return Number.POSITIVE_INFINITY;
        if (broker === 'coindcx') {
          const sp = coinDcxSpecs?.get(String(pair).toUpperCase());
          if (!sp) return 0;
          const ask = t.askInr || t.lastPriceInr;
          return Math.max(Number(sp.min_notional) || 0, (Number(sp.min_quantity) || 0) * ask);
        }
        const sp = deltaSpecsBundle?.specs.get(pair);
        if (!sp || !deltaSpecsBundle) return Number.POSITIVE_INFINITY;
        if (
          !Number.isFinite(sp.contractValue) ||
          sp.contractValue <= 0 ||
          !Number.isFinite(sp.bestAskUsd) ||
          sp.bestAskUsd <= 0
        ) {
          return Number.POSITIVE_INFINITY;
        }
        const lev =
          sp.marketType === 'OPTIONS' ? 1 : Math.max(1, Math.min(5, aiRisk.dynamicLeverage || 1));
        return (sp.contractValue * sp.bestAskUsd * deltaSpecsBundle.usdInr) / lev;
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    };

    const heldPairsUpper = new Set(
      st.activePositions.map((p) => String(p?.pair ?? '').toUpperCase()).filter(Boolean)
    );
    let openedThisCycle = 0;

    // Purge any expired, already-held, or unapproved plans from the AI-Approved Buffer immediately
    const nowGate = Date.now();
    st.armedWatchlist = st.armedWatchlist.filter(
      (p) =>
        p &&
        p.aiApproved === true &&
        Boolean(p.aiApprovalId) &&
        p.status === 'ARMED' &&
        p.validUntil > nowGate &&
        !heldPairsUpper.has(String(p.instrument ?? '').toUpperCase())
    );

    const maxNetOrderCapInr = remainingWalletCapInr / (1 + feeGstRate);
    const minBrokerNotionalByPair = new Map<string, number>();
    let cheapestPair = '';
    let cheapestMinNotionalInr = Number.POSITIVE_INFINITY;

    const affordablePairs = tickers
      .filter((t) => {
        try {
          if (!t || !t.pair) return false;
          const upper = String(t.pair).toUpperCase();
          if (heldPairsUpper.has(upper)) return false;
          const minNotionalInr = computePairMinNotionalInr(t.pair);
          minBrokerNotionalByPair.set(t.pair, minNotionalInr);
          if (
            Number.isFinite(minNotionalInr) &&
            minNotionalInr > 0 &&
            minNotionalInr < cheapestMinNotionalInr
          ) {
            cheapestMinNotionalInr = minNotionalInr;
            cheapestPair = t.pair;
          }
          return Number.isFinite(minNotionalInr) && minNotionalInr <= maxNetOrderCapInr * 1.02;
        } catch {
          return false;
        }
      })
      .map((t) => t.pair);

    if (affordablePairs.length === 0) {
      if (st.activePositions.length === 0) {
        st.engineStatus = 'Monitoring';
        st.agentPipelineStage = 'Broker Minimum Order Guard';
        const minOrderHint =
          Number.isFinite(cheapestMinNotionalInr) && cheapestPair
            ? `Blocked: Broker minimum order ₹${Math.ceil(cheapestMinNotionalInr).toLocaleString('en-IN')} (${cheapestPair}) > entered ₹${Math.floor(remainingWalletCapInr).toLocaleString('en-IN')}`
            : `Blocked: Entered ₹${Math.floor(remainingWalletCapInr).toLocaleString('en-IN')} is below ${brokerName}'s minimum order size`;
        st.lastError = minOrderHint;
        st.statusLabel = minOrderHint;
        pushAiLog(st, {
          stage: 'RISK',
          regime: 'Min Notional Guard',
          pair: cheapestPair || brokerName.toUpperCase(),
          strategy: 'Instrument Selection Agent',
          confluenceScore: 0,
          decision: 'BLOCKED (MIN ORDER SIZE)',
          reason: minOrderHint,
        });
      }
      st.armedTelemetry.armedCount = st.armedWatchlist.length;
      syncLiveArmedPriceStreams();
      return;
    }

    const strictMinScore = Math.max(
      st.executionMode === 'CAPITAL_SHIELD'
        ? STRICT_SHIELD_CONFIRMATION_SCORE
        : STRICT_MIN_CONFIRMATION_SCORE,
      aiRisk.minConfluenceRequired
    );
    const affordablePairSet = new Set(affordablePairs);
    let affordableSignals = signals.filter((s) => Boolean(s?.pair && affordablePairSet.has(s.pair)));

    // Small-capital adaptation: if top-turnover pairs exceeded the entered budget (e.g., ₹140–₹500),
    // prioritize cached Playbook preferred coins FIRST, then highest-liquidity affordable pairs!
    if (affordableSignals.length === 0 && affordablePairs.length > 0) {
      const safeCachedPrefCoins = Array.isArray(cachedPlaybook?.preferredCoins)
        ? cachedPlaybook.preferredCoins
        : [];
      const prefCoinSet = new Set(
        safeCachedPrefCoins.map((c) => String(c ?? '').toUpperCase()).filter(Boolean)
      );
      const dynamicFallbackTargets = affordablePairs
        .map((p) => byPair.get(p))
        .filter((t): t is NormalizedTicker => Boolean(t && t.pair && t.lastPriceInr > 0))
        .sort((a, b) => {
          const aPref = prefCoinSet.has(extractBaseAsset(a.pair)) ? 1 : 0;
          const bPref = prefCoinSet.has(extractBaseAsset(b.pair)) ? 1 : 0;
          if (aPref !== bPref) return bPref - aPref;
          return b.volume24hInr - a.volume24hInr;
        })
        .slice(0, 8);
      const onTheFlySignals: LiveQuantitativeSignal[] = [];
      await Promise.all(
        dynamicFallbackTargets.map(async (tk) => {
          try {
            const candles =
              broker === 'coindcx'
                ? await fetchCoinDcxCandlesInr(tk.pair, '15m')
                : await fetchDeltaCandlesInr(tk.pair, '15m');
            if (candles.length > 0) {
              const latest = candles[candles.length - 1];
              const scaleDelta = Math.abs(latest.close - tk.lastPriceInr) / Math.max(1, latest.close);
              if (scaleDelta < 0.35) {
                latest.close = tk.lastPriceInr;
                if (tk.lastPriceInr > latest.high) latest.high = tk.lastPriceInr;
                if (tk.lastPriceInr < latest.low) latest.low = tk.lastPriceInr;
              }
            }
            const sig = evaluateLiveQuantitativeSignal(tk.pair, candles, st.executionMode);
            onTheFlySignals.push(sig);
          } catch {
            // ignore individual pair candle fetch error
          }
        })
      );
      if (onTheFlySignals.length > 0) {
        onTheFlySignals.sort((a, b) => b.confluenceScore - a.confluenceScore);
        affordableSignals = onTheFlySignals;
        for (const extraSig of onTheFlySignals) {
          if (!signals.some((existing) => existing.pair === extraSig.pair)) {
            signals.push(extraSig);
          }
        }
        st.liveQuantSignals = signals.slice(0, 24);
      }
    }

    // =========================================================================
    // STEP 1 — INSTANT CACHE-FIRST PLAYBOOK FILTER (0 TOKENS, < 50ms)
    // Uses the hot cached Local Strategy Playbook read at tick start.
    // Coins that fail cached Playbook rules cost ZERO AI tokens!
    // =========================================================================
    const step1FilterStartPerf = performance.now();
    const playbook = cachedPlaybook;
    const safePrefCoins = Array.isArray(playbook?.preferredCoins) ? playbook.preferredCoins : [];
    const safePrefStrategies = Array.isArray(playbook?.preferredStrategies)
      ? playbook.preferredStrategies
      : [];
    const minPlaybookGate = Math.max(strictMinScore, playbook.minEntryConfidence);
    let firstDeterministicBlockReason = '';

    const patternMatchByPair: Record<string, LivePatternMatchEvaluation> = {};
    const playbookPassedSignals = affordableSignals
      .filter((sigItem) => {
        try {
          if (!sigItem || !sigItem.pair || sigItem.chopDetected) return false;
          const longSc = sigItem.longScore ?? 0;
          const shortSc = sigItem.shortScore ?? 0;
          const candDir: TradeDirection =
            sigItem.signalBias === 'SHORT' || (sigItem.signalBias !== 'LONG' && shortSc > longSc)
              ? 'SHORT'
              : 'LONG';
          const isShort = candDir === 'SHORT';
          if (isShort && !playbook.allowShort) return false;
          if (!isShort && !playbook.allowLong) return false;

          // Playbook EMA alignment rule
          const emaAligned = isShort
            ? sigItem.ema9Inr < sigItem.ema21Inr
            : sigItem.ema9Inr > sigItem.ema21Inr;
          if (!emaAligned) return false;

          // Playbook RSI range & volume multiplier rule
          const rsiBounds = isShort ? playbook.shortRsiRange : playbook.longRsiRange;
          const rsiMin = Array.isArray(rsiBounds) ? Number(rsiBounds[0]) : isShort ? 27 : 44;
          const rsiMax = Array.isArray(rsiBounds) ? Number(rsiBounds[1]) : isShort ? 56 : 73;
          if (sigItem.rsi14 < rsiMin || sigItem.rsi14 > rsiMax) return false;
          if (sigItem.volumeRatio < playbook.minVolumeRatio) return false;

          // Score threshold (either immediately confirmed >= minPlaybookGate OR strong breakout candidate >= minPlaybookGate - 4)
          const dirScore = isShort ? shortSc : longSc;
          const passesScore =
            (sigItem.signalReady && sigItem.confluenceScore >= minPlaybookGate) ||
            (dirScore >= Math.max(58, minPlaybookGate - 4) && Math.abs(longSc - shortSc) >= 12);
          if (!passesScore) return false;

          // Counter-BTC macro trend filter (0 tokens)
          const baseAssetUpper = extractBaseAsset(sigItem.pair);
          const isCounterBtcAlt =
            baseAssetUpper !== 'BTC' &&
            ((candDir === 'LONG' && btcMacroTrend === 'BEARISH') ||
              (candDir === 'SHORT' && btcMacroTrend === 'BULLISH')) &&
            !(sigItem.confluenceScore >= 78 && sigItem.volumeRatio >= 1.35);
          if (isCounterBtcAlt) {
            if (!firstDeterministicBlockReason) {
              firstDeterministicBlockReason = `Counter-BTC guard: skipping ${sigItem.pair} ${candDir} against ${btcMacroTrend} BTC trend`;
            }
            return false;
          }

          const tItem = byPair.get(sigItem.pair) ?? null;
          const mktType: 'SPOT' | 'FUTURES' | 'OPTIONS' =
            candDir === 'SHORT'
              ? 'FUTURES'
              : broker === 'coindcx'
                ? 'SPOT'
                : tItem?.marketType === 'OPTIONS' || /^(C|P)-/i.test(String(sigItem.pair ?? ''))
                  ? 'OPTIONS'
                  : 'FUTURES';

          // Pattern Memory & Penalty Audit (0 tokens)
          const pMatch = evaluateLivePatternMatch({
            patterns: st.learnedPatterns,
            sig: sigItem,
            ticker: tItem,
            pair: sigItem.pair,
            marketType: mktType,
          });
          patternMatchByPair[sigItem.pair] = pMatch;
          if (pMatch.isLivePromoted && pMatch.matchType === 'LOSING_TRAP') {
            if (!firstDeterministicBlockReason) {
              firstDeterministicBlockReason = `Avoided Playbook Trap on ${sigItem.pair} (${pMatch.tagLabel})`;
            }
            return false;
          }

          const preAudit = auditProposedTradeAgainstReflections({
            reflections: st.tradeReflections,
            learnedPatterns: st.learnedPatterns,
            pair: sigItem.pair,
            direction: candDir,
            sig: sigItem,
            ticker: tItem,
            marketType: mktType,
            btcMacroTrend,
            stopLossPct: Math.min(aiRisk.aiDynamicStopLossPct || 1.2, playbook.optimalStopLossPct || 1.25),
            takeProfitPct: aiRisk.aiDynamicTargetPct || 2.15,
          });
          if (!preAudit.allowed) {
            if (!firstDeterministicBlockReason) {
              firstDeterministicBlockReason = preAudit.blockReason || 'Blocked by Playbook Penalty Rule';
            }
            return false;
          }
          return true;
        } catch {
          // Isolate malformed ticker/signal error so scanning continues cleanly on all other valid coins
          return false;
        }
      })
      .sort((a, b) => {
        const coinBonusA = safePrefCoins.includes(extractBaseAsset(a?.pair ?? '')) ? 6 : 0;
        const coinBonusB = safePrefCoins.includes(extractBaseAsset(b?.pair ?? '')) ? 6 : 0;
        const stratTitleA = STRATEGY_CATALOG[a.recommendedStrategy]?.title ?? '';
        const stratTitleB = STRATEGY_CATALOG[b.recommendedStrategy]?.title ?? '';
        const stratBonusA = safePrefStrategies.includes(stratTitleA) ? 4 : 0;
        const stratBonusB = safePrefStrategies.includes(stratTitleB) ? 4 : 0;
        const patA = patternMatchByPair[a.pair]?.isLivePromoted ? patternMatchByPair[a.pair].confidenceDelta : 0;
        const patB = patternMatchByPair[b.pair]?.isLivePromoted ? patternMatchByPair[b.pair].confidenceDelta : 0;
        return (b.confluenceScore + coinBonusB + stratBonusB + patB) - (a.confluenceScore + coinBonusA + stratBonusA + patA);
      })
      .slice(0, 4);

    const step1FilterMs = round2(Math.max(0.1, performance.now() - step1FilterStartPerf));
    recordDeterministicFilterSpeed(step1FilterMs);

    // =========================================================================
    // STEP 2 — COMPACT AI FINAL CONFIRMATION (<= 150 TOKENS, FAST MODEL, 4-MIN CACHE)
    // Runs ONLY on coins that passed ALL Step 1 Playbook rules!
    // Uses cached verdict if evaluated in last 4m (0 tokens, 0ms latency).
    // Fires immediately upon APPROVE across simultaneous multi-trades!
    // =========================================================================
    let aiOutagePaused = false;
    const nowStep2 = Date.now();
    const cachedMacroBias = getCachedLiveInternetResearch(broker)?.macroBias ?? null;

    if (playbookPassedSignals.length > 0) {
      const coinDcxFuturesMap =
        broker === 'coindcx'
          ? await fetchCoinDcxFuturesInstruments().catch(() => new Map())
          : null;

      let remainingAllocBudgetInr = remainingWalletCapInr;
      const newlyApproved: ArmedTradePlan[] = [];
      const candidatesToConfirm = playbookPassedSignals.filter(
        (s) => !st.armedWatchlist.some((p) => p.instrument.toUpperCase() === s.pair.toUpperCase())
      );
      const splitCount = Math.max(1, Math.min(3, candidatesToConfirm.length));

      for (const verifiedSig of candidatesToConfirm.slice(0, 3)) {
        if (remainingAllocBudgetInr <= 0) break;
        try {
        const ticker = byPair.get(verifiedSig.pair);
        if (!ticker || ticker.lastPriceInr <= 0) continue;

        const longSc = verifiedSig.longScore ?? 0;
        const shortSc = verifiedSig.shortScore ?? 0;
        const tradeDirection: TradeDirection =
          verifiedSig.signalBias === 'SHORT' || (verifiedSig.signalBias !== 'LONG' && shortSc > longSc)
            ? 'SHORT'
            : 'LONG';
        const isShortEntry = tradeDirection === 'SHORT';
        const strategyMeta = STRATEGY_CATALOG[verifiedSig.recommendedStrategy];
        const selectedPatternMatch = patternMatchByPair[verifiedSig.pair];
        const entryMarketType: 'SPOT' | 'FUTURES' | 'OPTIONS' =
          broker === 'coindcx'
            ? isShortEntry
              ? 'FUTURES'
              : 'SPOT'
            : ticker.marketType === 'OPTIONS' || /^(C|P)-/i.test(verifiedSig.pair)
              ? 'OPTIONS'
              : 'FUTURES';

        const entryRefPxInr = isShortEntry
          ? ticker.bidInr || ticker.lastPriceInr
          : ticker.askInr || ticker.lastPriceInr;
        const defaultStopPct = round2(
          Math.min(aiRisk.aiDynamicStopLossPct || 1.2, playbook.optimalStopLossPct || 1.25)
        );
        const defaultTargetPct = round2(
          Math.max(fees.roundTripBreakEvenPct + 0.25, aiRisk.aiDynamicTargetPct || 2.15)
        );

        // Compact <=150-token fast-model confirmation (reuses 4-min cache -> 0 tokens on repeat!)
        const confirm = await confirmCompactTradeSignal({
          uid: st.uid,
          broker,
          pair: verifiedSig.pair,
          marketType: entryMarketType,
          direction: tradeDirection,
          priceInr: entryRefPxInr,
          sig: verifiedSig,
          btcMacroTrend,
          playbook,
          matchedRuleLabel: strategyMeta.title,
          defaultStopPct,
          defaultTargetPct,
          roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
          cachedMacroBias,
        });

        st.lastLiveAiEvalAt = nowStep2;
        st.lastStage1PreAnalysisAt = nowStep2;
        st.armedTelemetry.lastPreAnalysisAt = nowStep2;
        st.armedTelemetry.nextPreAnalysisAt = nowStep2 + 30_000;

        if (confirm.bothAiUnavailable) {
          aiOutagePaused = true;
          if (st.activePositions.length === 0 && st.armedWatchlist.length === 0) {
            st.engineStatus = 'Paused';
            st.agentPipelineStage = 'AI Gate Paused · NO AI ANALYSIS = NO TRADE';
            st.lastError =
              'Both Gemini & NVIDIA AI engines are unavailable. New entries paused under strict NO AI ANALYSIS = NO TRADE guard.';
            st.statusLabel =
              'Paused new entries: AI Engine unavailable — strict NO AI ANALYSIS = NO TRADE guard active.';
          }
          break;
        }

        if (confirm.verdict !== 'APPROVE') {
          if (!confirm.fromCache) {
            pushAiLog(st, {
              stage: 'INTELLIGENCE',
              regime: `Playbook v${playbook.version} · BTC ${btcMacroTrend}`,
              pair: verifiedSig.pair,
              direction: tradeDirection,
              strategy: strategyMeta.title,
              confluenceScore: verifiedSig.confluenceScore,
              decision: `AI REJECTED (${confirm.latencyMs}ms · ${confirm.tokensUsed} tok)`,
              reason: `[${confirm.providerLabel}] ${confirm.reason} (cached 4m)`,
            });
          }
          if (st.activePositions.length === 0 && st.armedWatchlist.length === 0) {
            st.engineStatus = 'Monitoring';
            st.agentPipelineStage = `Playbook v${playbook.version} → Compact AI Gate`;
            st.statusLabel = `[${confirm.providerLabel}] Rejected ${verifiedSig.pair}: ${confirm.reason}`;
          }
          continue;
        }

        // Pre-validate broker order sizing & specs
        const allocSharePct =
          splitCount === 1
            ? Math.max(60, Math.min(100, aiRisk.aiPositionAllocationPct || 85))
            : Math.max(25, Math.floor(100 / splitCount));
        const appliedSizeMult = selectedPatternMatch?.isLivePromoted
          ? selectedPatternMatch.sizeMultiplier
          : 1;
        const desiredGrossWithFee = round2(
          remainingWalletCapInr *
            (Math.min(100, Math.round(allocSharePct * appliedSizeMult)) / 100) *
            extraProfitSizeMultiplier
        );
        const pairMinGrossWithFee = round2(
          (minBrokerNotionalByPair.get(verifiedSig.pair) || 0) * (1 + feeGstRate) * 1.03
        );
        const planGrossWithFee = round2(
          Math.min(remainingAllocBudgetInr, Math.max(pairMinGrossWithFee, desiredGrossWithFee))
        );
        if (planGrossWithFee < pairMinGrossWithFee * 0.98 || planGrossWithFee <= 0) continue;
        const grossNotionalInr = round2(planGrossWithFee / (1 + feeGstRate));

        const effectiveEntryLev =
          broker === 'delta_india'
            ? entryMarketType === 'OPTIONS'
              ? 1
              : Math.max(1, Math.min(5, Math.round(aiRisk.dynamicLeverage || 1)))
            : isShortEntry
              ? Math.max(1, Math.min(3, Math.round(aiRisk.dynamicLeverage || 1)))
              : 1;

        let preValidatedQty = round2(grossNotionalInr / Math.max(0.0001, entryRefPxInr));
        let preValidatedLots: number | undefined;
        let preValidatedProductId: number | undefined;
        let preValidatedContractValue: number | undefined;
        let preValidatedUsdInr: number | undefined;
        let preValidatedFuturesPair: string | undefined;
        let preValidatedFuturesMarginCurrency: 'INR' | 'USDT' | undefined;
        let currentPriceUsd: number | undefined;

        if (broker === 'coindcx' && isShortEntry) {
          const futContract = coinDcxFuturesMap?.get(ticker.base.toUpperCase());
          if (!futContract) continue;
          preValidatedFuturesPair = futContract.pair;
          preValidatedFuturesMarginCurrency = futContract.marginCurrency;
        } else if (broker === 'delta_india') {
          const sp = deltaSpecsBundle?.specs.get(verifiedSig.pair);
          const usdInr = deltaSpecsBundle?.usdInr || DELTA_INDIA_FIXED_USD_INR;
          if (!sp) continue;
          const refUsd = isShortEntry ? sp.bestBidUsd : sp.bestAskUsd;
          const lotMarginInr = (sp.contractValue * refUsd * usdInr) / effectiveEntryLev;
          const lots = Math.floor(grossNotionalInr / Math.max(0.0001, lotMarginInr));
          if (lots < 1) continue;
          preValidatedLots = lots;
          preValidatedQty = round2(lots * sp.contractValue);
          preValidatedProductId = sp.productId;
          preValidatedContractValue = sp.contractValue;
          preValidatedUsdInr = usdInr;
          currentPriceUsd = refUsd;
          if (entryMarketType === 'FUTURES') {
            void deltaSignedRequest(
              creds,
              'POST',
              `/v2/products/${sp.productId}/orders/leverage`,
              undefined,
              { leverage: String(effectiveEntryLev) }
            ).catch(() => null);
          }
        }

        const isImmediateReady =
          verifiedSig.signalReady && verifiedSig.confluenceScore >= minPlaybookGate;
        const triggerKind: ArmedTradePlan['triggerKind'] = isImmediateReady
          ? 'IMMEDIATE'
          : isShortEntry
            ? 'BREAKDOWN'
            : 'BREAKOUT';
        const triggerPriceInr = isImmediateReady
          ? round2(entryRefPxInr)
          : isShortEntry
            ? round2(Math.min(entryRefPxInr * 0.9985, verifiedSig.vwapInr * 0.9995))
            : round2(Math.max(entryRefPxInr * 1.0015, verifiedSig.vwapInr * 1.0005));
        const triggerZoneMinInr = round2(triggerPriceInr * (isShortEntry ? 0.995 : 0.9985));
        const triggerZoneMaxInr = round2(triggerPriceInr * (isShortEntry ? 1.0015 : 1.005));
        const triggerPriceUsd =
          preValidatedUsdInr && preValidatedUsdInr > 0
            ? round2(triggerPriceInr / preValidatedUsdInr)
            : undefined;
        const distancePct = round2(
          ((triggerPriceInr - entryRefPxInr) / Math.max(0.0001, entryRefPxInr)) * 100
        );

        const remainingGoalInr = Math.max(0.01, st.profitTargetInr - st.confirmedNetPnlInr);
        const exactClearPct = round2(
          fees.roundTripBreakEvenPct +
            ((remainingGoalInr / Math.max(1, planGrossWithFee)) * 100) / effectiveEntryLev
        );
        const stopPct = confirm.stopLossPct;
        const tgtPct = round2(
          Math.max(
            fees.roundTripBreakEvenPct + 0.25,
            Math.min(confirm.takeProfitPct, Math.max(exactClearPct, fees.roundTripBreakEvenPct + 0.25))
          )
        );

        const nowArmMs = Date.now();
        const aiApprovalId = `aiapr_${nowArmMs}_${Math.random().toString(36).slice(2, 7)}`;
        const armedPlan: ArmedTradePlan = {
          id: `arm_${verifiedSig.pair}_${tradeDirection}_${nowArmMs}`,
          instrument: verifiedSig.pair,
          baseAsset: ticker.base.toUpperCase(),
          broker,
          marketType: entryMarketType,
          direction: tradeDirection,
          triggerKind,
          triggerPriceInr,
          triggerPriceUsd,
          triggerZoneMinInr,
          triggerZoneMaxInr,
          currentPriceInr: round2(entryRefPxInr),
          currentPriceUsd: currentPriceUsd ? round2(currentPriceUsd) : undefined,
          distancePct,
          preValidatedQuantity: preValidatedQty,
          preValidatedNotionalInr: grossNotionalInr,
          preValidatedLots,
          preValidatedLeverage: effectiveEntryLev,
          futuresPair: preValidatedFuturesPair,
          futuresMarginCurrency: preValidatedFuturesMarginCurrency,
          productId: preValidatedProductId,
          contractValue: preValidatedContractValue,
          usdInrRate: preValidatedUsdInr,
          stopLossInr: isShortEntry
            ? round2(triggerPriceInr * (1 + stopPct / 100))
            : round2(triggerPriceInr * (1 - stopPct / 100)),
          takeProfitInr: isShortEntry
            ? round2(triggerPriceInr * (1 - tgtPct / 100))
            : round2(triggerPriceInr * (1 + tgtPct / 100)),
          stopLossPct: stopPct,
          takeProfitPct: tgtPct,
          maxAllowedSpreadPct: broker === 'delta_india' ? 0.55 : 0.75,
          confidenceScore: Math.min(100, verifiedSig.confluenceScore),
          strategyUsed: isShortEntry ? `${strategyMeta.title} [SHORT]` : strategyMeta.title,
          aiApproved: true,
          aiApprovalId,
          aiApprovedAt: nowArmMs,
          aiResearchUsed: Boolean(cachedMacroBias),
          aiProviderLabel: confirm.providerLabel,
          aiReason: confirm.reason,
          marketRegime: `Playbook v${playbook.version} · BTC ${btcMacroTrend}`,
          armedAt: nowArmMs,
          validUntil: nowArmMs + ARMED_PLAN_TTL_MS,
          status: 'ARMED',
          patternMatchTag:
            selectedPatternMatch && selectedPatternMatch.matchType !== 'NEUTRAL'
              ? selectedPatternMatch.tagLabel
              : undefined,
          patternConfidenceDelta: selectedPatternMatch?.isLivePromoted
            ? selectedPatternMatch.confidenceDelta
            : undefined,
        };

        newlyApproved.push(armedPlan);
        remainingAllocBudgetInr = round2(Math.max(0, remainingAllocBudgetInr - planGrossWithFee));
        st.activeStrategyLabel = strategyMeta.title;
        st.currentRegime = armedPlan.marketRegime;

        pushAiLog(st, {
          stage: 'INTELLIGENCE',
          regime: armedPlan.marketRegime,
          pair: armedPlan.instrument,
          direction: armedPlan.direction,
          strategy: armedPlan.strategyUsed,
          confluenceScore: armedPlan.confidenceScore,
          decision: `AI APPROVED (${triggerKind} · ${confirm.fromCache ? 'Cached 0 tok' : `${confirm.latencyMs}ms · ${confirm.tokensUsed} tok`})`,
          reason: `[Step 1 Filter ${step1FilterMs}ms → ${confirm.providerLabel}] ${confirm.reason} · SL -${stopPct}% / TP +${tgtPct}%.`,
          patternMatchTag: armedPlan.patternMatchTag,
          patternConfidenceDelta: armedPlan.patternConfidenceDelta,
        });
        } catch {
          // Skip only this malformed candidate and continue evaluating remaining valid coins
          continue;
        }
      }

      if (newlyApproved.length > 0) {
        const newPairsUpper = new Set(newlyApproved.map((p) => p.instrument.toUpperCase()));
        const keptExisting = st.armedWatchlist.filter(
          (p) => !newPairsUpper.has(p.instrument.toUpperCase())
        );
        st.armedWatchlist = [...newlyApproved, ...keptExisting].slice(0, 6);
      }
    } else if (st.activePositions.length === 0 && st.armedWatchlist.length === 0) {
      const sortedAffordable = [...affordableSignals].sort(
        (a, b) => b.confluenceScore - a.confluenceScore
      );
      const bestWaiting = sortedAffordable[0] || signals[0];
      const topScore = bestWaiting?.confluenceScore ?? 0;
      const topPair = bestWaiting?.pair ?? affordablePairs[0] ?? 'BTC';
      const primaryMissing =
        firstDeterministicBlockReason ||
        bestWaiting?.confirmationChecks?.failedReasons?.[0] ||
        (bestWaiting?.chopDetected ? 'clean trend breakout' : 'Playbook EMA/RSI/Volume alignment');
      const scannedCount = Math.max(affordableSignals.length, signals.length);
      st.engineStatus = 'Monitoring';
      st.agentPipelineStage = `Step 1 Playbook v${playbook.version} Filter (${step1FilterMs}ms · 0 tok)`;
      st.currentRegime = bestWaiting?.chopDetected
        ? `Sideways Chop · WAIT (BTC ${btcMacroTrend})`
        : `Scanning ${scannedCount} Pairs (BTC ${btcMacroTrend})`;
      st.statusLabel = firstDeterministicBlockReason
        ? `Blocked (0 tok): ${firstDeterministicBlockReason}`
        : `Playbook v${playbook.version} scanned ${scannedCount} pairs in ${step1FilterMs}ms (0 AI tokens) — best ${topPair} at ${topScore}% (needs ≥${minPlaybookGate}% & ${primaryMissing})`;
    }

    // =========================================================================
    // STAGE 2: SIMULTANEOUS MULTI-TRADE INSTANT EXECUTION OF AI-APPROVED PLANS
    // Fires EVERY AI-Approved plan whose trigger is IMMEDIATE or already crossed
    // while strictly honoring the user's remaining authorized Investment Amount!
    // =========================================================================
    const readyToFireSnapshot = [...st.armedWatchlist].filter(
      (p) =>
        p.aiApproved === true &&
        Boolean(p.aiApprovalId) &&
        p.status === 'ARMED' &&
        p.validUntil > Date.now() &&
        !heldPairsUpper.has(p.instrument.toUpperCase())
    );

    for (const plan of readyToFireSnapshot) {
      if (remainingWalletCapInr <= 0) break;
      const tk = byPair.get(plan.instrument);
      if (!tk || tk.lastPriceInr <= 0) continue;
      const askInr = tk.askInr || tk.lastPriceInr;
      const bidInr = tk.bidInr || tk.lastPriceInr;
      const spreadPct = askInr > 0 && bidInr > 0 ? ((askInr - bidInr) / askInr) * 100 : 0.05;

      let shouldFireNow = plan.triggerKind === 'IMMEDIATE';
      if (!shouldFireNow) {
        if (plan.direction === 'LONG') {
          shouldFireNow = askInr >= plan.triggerZoneMinInr && askInr <= plan.triggerZoneMaxInr;
        } else {
          shouldFireNow = bidInr <= plan.triggerZoneMaxInr && bidInr >= plan.triggerZoneMinInr;
        }
      }

      if (shouldFireNow && spreadPct <= plan.maxAllowedSpreadPct) {
        const currentUsd =
          broker === 'delta_india'
            ? deltaSpecsBundle?.specs.get(plan.instrument)?.[
                plan.direction === 'SHORT' ? 'bestBidUsd' : 'bestAskUsd'
              ]
            : undefined;
        const fireOk = await fireArmedPlanInstantly(
          st,
          plan,
          {
            bidInr,
            askInr,
            lastInr: tk.lastPriceInr,
            usdPrice: currentUsd,
            spreadPct,
            updatedAt: Date.now(),
          },
          performance.now()
        );
        if (fireOk) {
          heldPairsUpper.add(plan.instrument.toUpperCase());
          openedThisCycle += 1;
          remainingWalletCapInr = round2(
            Math.max(0, remainingWalletCapInr - plan.preValidatedNotionalInr * (1 + feeGstRate))
          );
        }
      }
    }

    st.armedWatchlist = st.armedWatchlist.filter(
      (p) =>
        p.aiApproved === true &&
        Boolean(p.aiApprovalId) &&
        (p.status === 'ARMED' || p.status === 'FIRING') &&
        p.validUntil > Date.now()
    );
    st.armedTelemetry.armedCount = st.armedWatchlist.length;
    st.armedTelemetry.streamBroker = broker;
    syncLiveArmedPriceStreams();

    // Surface AI-Approved Pre-Trade Buffer status cleanly on Home Page when waiting for triggers
    if (
      !aiOutagePaused &&
      st.activePositions.length === 0 &&
      openedThisCycle === 0 &&
      st.armedWatchlist.length > 0 &&
      st.running
    ) {
      st.engineStatus = 'Monitoring';
      st.agentPipelineStage = `AI-Approved Buffer · ${st.armedWatchlist.length} Plan${st.armedWatchlist.length === 1 ? '' : 's'} Ready (Instant Trigger)`;
      st.statusLabel = formatArmedWatchlistSummaryLine(st.armedWatchlist);
    }

    if (openedThisCycle > 0) {
      const refreshedSnap = await fetchBrokerAccountSnapshot(broker, creds);
      applySnapshotToState(st, refreshedSnap, creds.maskedKey);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Autonomous execution error.';
    st.lastError = errMsg;
    const isAuthOrPermFatal = /ip_not_whitelisted|unauthorised_ip|invalid_api_key|invalid credentials|permission|401|403/i.test(
      errMsg
    );
    if (isAuthOrPermFatal && st.activePositions.length === 0) {
      st.engineStatus = 'Error';
      st.agentPipelineStage = 'Broker Auth / Permission Guard';
      st.statusLabel = `Broker Error on ${brokerName}: ${errMsg}`;
    } else {
      st.engineStatus = st.running ? (st.activePositions.length > 0 ? 'Trading Active' : 'Monitoring') : 'Stopped';
      st.agentPipelineStage = 'Execution Guard · Retrying Next Cycle';
      st.statusLabel = `Skipped (${brokerName}): ${errMsg}`;
    }
    pushAiLog(st, {
      stage: 'SYSTEM',
      regime: st.currentRegime,
      pair: st.activePositions[0]?.pair || 'BROKER',
      strategy: st.activeStrategyLabel,
      confluenceScore: 0,
      decision: isAuthOrPermFatal ? 'BROKER AUTH / PERMISSION ERROR' : 'EXECUTION SKIPPED',
      reason: errMsg,
    });
  } finally {
    st.busyTick = false;
  }
}

// ============================================================================
// TWO-STAGE ARCHITECTURE: STAGE 1 ARMED WATCHLIST + STAGE 2 ZERO-LATENCY STREAM
// ============================================================================
const ARMED_PLAN_TTL_MS = 10 * 60_000;

interface LiveStreamQuote {
  bidInr: number;
  askInr: number;
  lastInr: number;
  usdPrice?: number;
  spreadPct: number;
  updatedAt: number;
}

function formatArmedTriggerPrice(plan: ArmedTradePlan): string {
  if (plan.broker === 'delta_india' && plan.triggerPriceUsd && plan.triggerPriceUsd > 0) {
    const decimals = plan.triggerPriceUsd >= 100 ? 2 : plan.triggerPriceUsd >= 1 ? 3 : 5;
    return `$${plan.triggerPriceUsd.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}`;
  }
  const decimals = plan.triggerPriceInr >= 100 ? 2 : 4;
  return `₹${plan.triggerPriceInr.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function formatArmedWatchlistSummaryLine(plans: ArmedTradePlan[]): string {
  const armed = plans.filter((p) => p.status === 'ARMED' && p.aiApproved);
  if (armed.length === 0) return 'Scanning live markets — awaiting AI-Approved setups...';
  const preview = armed
    .slice(0, 3)
    .map((p) => {
      const mkt = p.marketType === 'OPTIONS' ? 'Options' : p.marketType === 'FUTURES' ? 'Futures' : 'Spot';
      const dir = p.direction === 'SHORT' ? 'SELL' : 'BUY';
      return `${p.instrument} ${mkt} ${dir} @ ${formatArmedTriggerPrice(p)}`;
    })
    .join(' | ');
  const extra = armed.length > 3 ? ` (+${armed.length - 3} more)` : '';
  return `${armed.length} AI-Approved Setup${armed.length === 1 ? '' : 's'} Buffered: ${preview}${extra} — Waiting for trigger`;
}

/**
 * STAGE 2: Instant Broker Order Executor for AI-Approved Plans (< 200ms trigger-to-dispatch)
 * Strictly enforces NO AI ANALYSIS = NO TRADE: refuses any plan without valid aiApproved + aiApprovalId provenance.
 */
async function fireArmedPlanInstantly(
  st: UserAutoPilotState,
  plan: ArmedTradePlan,
  quote: LiveStreamQuote,
  triggerDetectedPerfMs: number
): Promise<boolean> {
  if (!st.running || st.killSwitchActive || !st.sessionId) return false;
  if (plan.status !== 'ARMED') return false;
  // IRONCLAD RUNTIME GATE: NEVER execute any plan that was not explicitly approved by the AI Engine!
  if (!plan.aiApproved || !plan.aiApprovalId || !plan.aiApprovedAt) {
    plan.status = 'EXPIRED';
    st.armedWatchlist = st.armedWatchlist.filter((p) => p.id !== plan.id);
    st.armedTelemetry.armedCount = st.armedWatchlist.length;
    return false;
  }
  if (Date.now() > plan.validUntil) {
    plan.status = 'EXPIRED';
    st.armedWatchlist = st.armedWatchlist.filter((p) => p.id !== plan.id);
    st.armedTelemetry.armedCount = st.armedWatchlist.length;
    return false;
  }
  if (st.stage2FiringIds.has(plan.id)) return false;
  if (st.activePositions.some((p) => p.pair.toUpperCase() === plan.instrument.toUpperCase())) {
    st.armedWatchlist = st.armedWatchlist.filter((p) => p.id !== plan.id);
    st.armedTelemetry.armedCount = st.armedWatchlist.length;
    return false;
  }
  // Spread / liquidity protection right before fire (< 0.1ms)
  if (quote.spreadPct > plan.maxAllowedSpreadPct) {
    return false;
  }

  const creds = resolveUserBrokerCredentials(st, plan.broker);
  if (!creds) return false;

  // Verify remaining session capital synchronously (no slow HTTP round-trip!)
  const fees = getBrokerFeeSchedule(plan.broker);
  const feeGstRate = (fees.feePct / 100) * (1 + fees.gstPct / 100);
  const deployedInr = st.activePositions.reduce((s, p) => s + p.grossBuyInr + p.buyFeeGstInr, 0);
  const sessionCapLeft = Math.max(0, st.investmentInr + Math.min(0, st.confirmedNetPnlInr) - deployedInr);
  const requiredGrossWithFee = plan.preValidatedNotionalInr * (1 + feeGstRate);
  if (sessionCapLeft < requiredGrossWithFee * 0.92) {
    return false;
  }

  // Atomic lock: mark FIRING immediately so duplicate WebSocket ticks can never double-fire
  st.stage2FiringIds.add(plan.id);
  plan.status = 'FIRING';

  const isShort = plan.direction === 'SHORT';
  const dirLabel = isShort ? 'SELL / SHORT' : 'BUY / LONG';
  const brokerName = getBrokerLabel(plan.broker);
  const triggerDispatchMs = Math.max(1, Math.round(performance.now() - triggerDetectedPerfMs));

  st.engineStatus = 'Trading Active';
  st.agentPipelineStage = `Stage 2 Instant Trigger · Firing ${dirLabel} ${plan.instrument} (${triggerDispatchMs}ms)`;

  try {
    let orderId = '';
    let executedQty = plan.preValidatedQuantity;
    let executedPriceInr = isShort ? quote.bidInr : quote.askInr;
    let executedLots: number | undefined = plan.preValidatedLots;
    let executedProductId: number | undefined = plan.productId;
    let executedFuturesPair: string | undefined = plan.futuresPair;
    let executedMarketType: 'SPOT' | 'FUTURES' | 'OPTIONS' = plan.marketType;

    if (plan.broker === 'coindcx' && isShort && plan.futuresPair) {
      const shortOrder = await executeRealCoinDcxFuturesOrder(creds, {
        side: 'sell',
        pair: plan.futuresPair,
        marginCurrency: plan.futuresMarginCurrency || 'INR',
        desiredInrNotional: plan.preValidatedNotionalInr,
        leverage: plan.preValidatedLeverage,
        referencePriceInr: executedPriceInr,
      });
      orderId = shortOrder.orderId;
      executedQty = shortOrder.executedQty;
      executedPriceInr = shortOrder.executedPriceInr;
      executedFuturesPair = shortOrder.futuresPair;
      executedMarketType = 'FUTURES';
    } else if (plan.broker === 'coindcx') {
      const buyOrder = await executeRealCoinDcxSpotOrder(creds, {
        side: 'buy',
        pair: plan.instrument,
        desiredQuantity: plan.preValidatedNotionalInr / Math.max(0.0001, executedPriceInr),
        referencePriceInr: executedPriceInr,
      });
      orderId = buyOrder.orderId;
      executedQty = buyOrder.executedQty;
      executedPriceInr = buyOrder.executedPriceInr;
      executedMarketType = 'SPOT';
    } else {
      // Delta Exchange India direct 1-hop order dispatch using Stage 1 pre-validated spec & lots!
      const deltaOrder = await executeRealDeltaOrder(creds, {
        side: isShort ? 'sell' : 'buy',
        symbol: plan.instrument,
        desiredInrNotional: plan.preValidatedNotionalInr,
        exactLots: plan.preValidatedLots,
        leverage: plan.preValidatedLeverage,
        preValidatedSpec:
          plan.productId && plan.contractValue && plan.usdInrRate && (quote.usdPrice || plan.triggerPriceUsd)
            ? {
                productId: plan.productId,
                contractValue: plan.contractValue,
                marketType: plan.marketType === 'OPTIONS' ? 'OPTIONS' : 'FUTURES',
                usdInr: plan.usdInrRate,
                refPriceUsd: quote.usdPrice || plan.triggerPriceUsd || 1,
                leverageAlreadySet: true,
              }
            : undefined,
      });
      orderId = deltaOrder.orderId;
      executedQty = deltaOrder.executedBaseQty;
      executedPriceInr = deltaOrder.executedPriceInr;
      executedLots = deltaOrder.lots;
      executedProductId = deltaOrder.productId;
      executedMarketType = deltaOrder.marketType;
    }

    const totalExecLatencyMs = Math.max(triggerDispatchMs, Math.round(performance.now() - triggerDetectedPerfMs));
    const actualGrossBuyInr = round2(executedQty * executedPriceInr);
    const actualBuyFeeGstInr = round2(actualGrossBuyInr * feeGstRate);
    const stopLossInr = isShort
      ? round2(executedPriceInr * (1 + plan.stopLossPct / 100))
      : round2(executedPriceInr * (1 - plan.stopLossPct / 100));
    const targetPriceInr = isShort
      ? round2(executedPriceInr * (1 - plan.takeProfitPct / 100))
      : round2(executedPriceInr * (1 + plan.takeProfitPct / 100));
    const positionId = `pos_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const newPos: ActiveAutoPosition = {
      positionId,
      sessionId: st.sessionId,
      brokerOrderId: orderId,
      broker: plan.broker,
      pair: plan.instrument,
      direction: plan.direction,
      futuresPair: executedFuturesPair,
      marketType: executedMarketType,
      productId: executedProductId,
      lots: executedLots,
      quantity: executedQty,
      entryPriceInr: executedPriceInr,
      grossBuyInr: actualGrossBuyInr,
      buyFeeGstInr: actualBuyFeeGstInr,
      stopLossInr,
      initialStopLossInr: stopLossInr,
      trailingStopActive: false,
      peakPriceInr: executedPriceInr,
      troughPriceInr: executedPriceInr,
      maxDrawdownPct: 0,
      peakNetPnlInr: 0,
      lastAiExitCheckAt: 0,
      targetPriceInr,
      strategyUsed: plan.strategyUsed,
      confluenceScore: plan.confidenceScore,
      openedAt: Date.now(),
      entryContext: buildEntryContext({
        marketType: executedMarketType,
        tsMs: Date.now(),
      }),
    };

    st.activePositions.push(newPos);
    plan.status = 'EXECUTED';
    st.armedWatchlist = st.armedWatchlist.filter((p) => p.id !== plan.id);
    st.armedTelemetry.armedCount = st.armedWatchlist.length;
    st.armedTelemetry.lastTriggerDispatchMs = triggerDispatchMs;
    st.armedTelemetry.lastExecutionLatencyMs = totalExecLatencyMs;
    st.armedTelemetry.lastTriggeredInstrument = plan.instrument;

    st.pendingEvents.push({
      eventId: `ev_open_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'OPEN_BUY',
      sessionId: st.sessionId,
      positionId,
      pair: plan.instrument,
      direction: plan.direction,
      quantity: executedQty,
      entryPriceInr: executedPriceInr,
      grossBuyInr: actualGrossBuyInr,
      buyFeeGstInr: actualBuyFeeGstInr,
      stopLossInr,
      targetPriceInr,
      exitPriceInr: 0,
      grossSellInr: 0,
      sellFeeGstInr: 0,
      sellTdsInr: 0,
      netRealizedPnlInr: 0,
      brokerOrderId: orderId,
      brokerLabel: brokerName,
      strategyUsed: plan.strategyUsed,
      sessionTargetReached: false,
      timestamp: Date.now(),
    });

    recordOrderDispatchSpeed(triggerDispatchMs, totalExecLatencyMs);

    pushAiLog(st, {
      stage: 'EXECUTION',
      regime: plan.marketRegime,
      pair: plan.instrument,
      direction: plan.direction,
      strategy: plan.strategyUsed,
      confluenceScore: plan.confidenceScore,
      decision: `AI-APPROVED INSTANT TRIGGER: ${dirLabel} (${triggerDispatchMs}ms dispatch)`,
      reason: `[AI-Approved by ${plan.aiProviderLabel} · Dispatch ${triggerDispatchMs}ms · Broker Fill ${totalExecLatencyMs}ms] Order #${orderId} · ${isShort ? 'Shorted' : 'Bought'} ${executedQty} ${executedFuturesPair || plan.baseAsset} (${executedMarketType}) @ ₹${executedPriceInr.toLocaleString('en-IN')} · Trigger ${plan.triggerKind} @ ${formatArmedTriggerPrice(plan)} · SL ₹${stopLossInr.toLocaleString('en-IN')} · TP ₹${targetPriceInr.toLocaleString('en-IN')}.`,
      patternMatchTag: plan.patternMatchTag,
      patternConfidenceDelta: plan.patternConfidenceDelta,
      triggerDispatchMs,
      executionLatencyMs: totalExecLatencyMs,
    });

    st.lastError = null;
    st.engineStatus = 'Trading Active';
    st.agentPipelineStage = `Trading Active · ${st.activePositions.length} Open (${triggerDispatchMs}ms AI-Approved Trigger)`;
    st.statusLabel = `Trading Active — AI-Approved Order Executed (${plan.aiProviderLabel}): ${dirLabel} ${plan.instrument} (#${orderId}) @ ₹${executedPriceInr.toLocaleString('en-IN')} · Trigger→Fire ${triggerDispatchMs}ms`;

    // Non-blocking post-fill balance sync so Stage 2 stays instantaneous
    void fetchBrokerAccountSnapshot(plan.broker, creds)
      .then((snap) => applySnapshotToState(st, snap, creds.maskedKey))
      .catch(() => null);

    syncLiveArmedPriceStreams();
    return true;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Instant trigger execution failed.';
    plan.status = 'EXPIRED';
    st.armedWatchlist = st.armedWatchlist.filter((p) => p.id !== plan.id);
    st.armedTelemetry.armedCount = st.armedWatchlist.length;
    if (st.activePositions.length === 0) {
      st.engineStatus = 'Monitoring';
      st.agentPipelineStage = 'Stage 2 Trigger Guard · Re-Arming';
      st.statusLabel = `Trigger skipped on ${plan.instrument}: ${errMsg.slice(0, 95)}`;
    }
    pushAiLog(st, {
      stage: 'RISK',
      regime: plan.marketRegime,
      pair: plan.instrument,
      direction: plan.direction,
      strategy: plan.strategyUsed,
      confluenceScore: plan.confidenceScore,
      decision: 'STAGE 2 TRIGGER SKIPPED',
      reason: `Pre-armed ${dirLabel} ${plan.instrument} rejected by broker (${errMsg.slice(0, 120)}).`,
    });
    return false;
  } finally {
    st.stage2FiringIds.delete(plan.id);
  }
}

/**
 * Synchronous sub-millisecond quote matcher invoked on EVERY incoming WebSocket / fast ticker tick.
 */
function evaluateArmedTriggersOnQuote(
  broker: BrokerProvider,
  pairUpper: string,
  quote: LiveStreamQuote
): void {
  const detectedPerfMs = performance.now();
  const now = Date.now();

  for (const st of autoPilotByUid.values()) {
    if (!st.running || st.killSwitchActive || st.activeBroker !== broker) continue;
    if (st.armedWatchlist.length === 0) continue;

    st.armedTelemetry.lastTickAt = now;

    for (const plan of st.armedWatchlist) {
      if (plan.status !== 'ARMED') continue;
      // STRICT NO AI ANALYSIS = NO TRADE: Ignore any entry lacking valid AI-Approval provenance
      if (!plan.aiApproved || !plan.aiApprovalId) {
        plan.status = 'EXPIRED';
        continue;
      }
      if (plan.instrument.toUpperCase() !== pairUpper) continue;

      if (now >= plan.validUntil) {
        plan.status = 'EXPIRED';
        continue;
      }

      const refPx = plan.direction === 'SHORT' ? quote.bidInr : quote.askInr;
      if (!refPx || refPx <= 0) continue;
      plan.currentPriceInr = round2(refPx);
      if (quote.usdPrice && quote.usdPrice > 0) {
        plan.currentPriceUsd = round2(quote.usdPrice);
      }
      plan.distancePct = round2(
        ((plan.triggerPriceInr - refPx) / Math.max(0.0001, refPx)) * 100
      );

      // Check exact AI-Approved Trigger Price Zone crossing
      let crossed = plan.triggerKind === 'IMMEDIATE';
      if (!crossed) {
        if (plan.direction === 'LONG') {
          if (plan.triggerKind === 'PULLBACK') {
            crossed = quote.askInr <= plan.triggerZoneMaxInr && quote.askInr >= plan.triggerZoneMinInr;
          } else {
            crossed = quote.askInr >= plan.triggerZoneMinInr && quote.askInr <= plan.triggerZoneMaxInr;
          }
        } else {
          crossed = quote.bidInr <= plan.triggerZoneMaxInr && quote.bidInr >= plan.triggerZoneMinInr;
        }
      }

      if (crossed && quote.spreadPct <= plan.maxAllowedSpreadPct) {
        // Fire AI-Approved plan IMMEDIATELY — zero redundant LLM re-prompting!
        void fireArmedPlanInstantly(st, plan, quote, detectedPerfMs);
      }
    }

    // Purge any expired items immediately
    const beforeLen = st.armedWatchlist.length;
    st.armedWatchlist = st.armedWatchlist.filter((p) => p.status === 'ARMED' || p.status === 'FIRING');
    if (st.armedWatchlist.length !== beforeLen) {
      st.armedTelemetry.armedCount = st.armedWatchlist.length;
    }
  }
}

// Stage 2 Real-Time Price Stream Manager (Delta Exchange India Native WebSocket + CoinDCX 1s Fast Ticker)
const DELTA_INDIA_WS_URL = 'wss://socket.india.delta.exchange';
let deltaWsClient: WebSocket | null = null;
let deltaWsConnected = false;
let deltaWsSubscribedSymbols = new Set<string>();
let deltaWsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let fastTickerPollTimer: ReturnType<typeof setInterval> | null = null;

function collectArmedSymbolsByBroker(): { delta: Set<string>; coindcx: Set<string> } {
  const delta = new Set<string>();
  const coindcx = new Set<string>();
  for (const st of autoPilotByUid.values()) {
    if (!st.running || st.killSwitchActive) continue;
    for (const plan of st.armedWatchlist) {
      if (plan.status !== 'ARMED') continue;
      if (plan.broker === 'delta_india') delta.add(plan.instrument.toUpperCase());
      else coindcx.add(plan.instrument.toUpperCase());
    }
  }
  return { delta, coindcx };
}

function updateAllStreamTelemetry(broker: BrokerProvider, mode: ArmedWatchlistTelemetry['streamMode'], connected: boolean): void {
  for (const st of autoPilotByUid.values()) {
    if (st.activeBroker === broker) {
      st.armedTelemetry.streamMode = st.armedWatchlist.length > 0 && st.running ? mode : 'STANDBY';
      st.armedTelemetry.streamConnected = st.armedWatchlist.length > 0 && st.running ? connected : false;
      st.armedTelemetry.streamBroker = broker;
      st.armedTelemetry.armedCount = st.armedWatchlist.length;
    }
  }
}

function sendDeltaWsSubscribe(symbols: string[]): void {
  if (!deltaWsClient || !deltaWsConnected || symbols.length === 0) return;
  try {
    deltaWsClient.send(
      JSON.stringify({
        type: 'subscribe',
        payload: {
          channels: [{ name: 'v2/ticker', symbols }],
        },
      })
    );
    for (const s of symbols) deltaWsSubscribedSymbols.add(s);
  } catch {
    // Reconnect loop handles transient send failure
  }
}

function ensureDeltaWebSocket(symbols: Set<string>): void {
  if (symbols.size === 0) {
    if (deltaWsClient) {
      try {
        deltaWsClient.close();
      } catch {
        // ignore
      }
      deltaWsClient = null;
      deltaWsConnected = false;
      deltaWsSubscribedSymbols.clear();
    }
    updateAllStreamTelemetry('delta_india', 'STANDBY', false);
    return;
  }

  if (typeof globalThis.WebSocket !== 'function') {
    updateAllStreamTelemetry('delta_india', 'FAST_POLL_LIVE', true);
    return;
  }

  if (deltaWsClient && deltaWsConnected) {
    const newlyAdded = Array.from(symbols).filter((s) => !deltaWsSubscribedSymbols.has(s));
    if (newlyAdded.length > 0) sendDeltaWsSubscribe(newlyAdded);
    updateAllStreamTelemetry('delta_india', 'WEBSOCKET_LIVE', true);
    return;
  }

  if (deltaWsClient) return; // Connection already opening

  try {
    const ws = new globalThis.WebSocket(DELTA_INDIA_WS_URL);
    deltaWsClient = ws;

    ws.onopen = () => {
      deltaWsConnected = true;
      deltaWsSubscribedSymbols.clear();
      const activeSyms = Array.from(collectArmedSymbolsByBroker().delta);
      if (activeSyms.length > 0) {
        sendDeltaWsSubscribe(activeSyms);
      }
      updateAllStreamTelemetry('delta_india', 'WEBSOCKET_LIVE', true);
    };

    ws.onmessage = (event: MessageEvent) => {
      try {
        const raw = typeof event.data === 'string' ? event.data : String(event.data || '');
        if (!raw || raw.charCodeAt(0) !== 123) return;
        const msg = JSON.parse(raw) as {
          type?: string;
          symbol?: string;
          close?: string | number;
          mark_price?: string | number;
          quotes?: { best_bid?: string | number; best_ask?: string | number };
        };
        if (msg.type !== 'v2/ticker' || !msg.symbol) return;
        const sym = String(msg.symbol).trim().toUpperCase();
        const closeUsd = Number(msg.close) || Number(msg.mark_price) || 0;
        const bidUsd = Number(msg.quotes?.best_bid) || closeUsd;
        const askUsd = Number(msg.quotes?.best_ask) || closeUsd;
        if (bidUsd <= 0 || askUsd <= 0) return;
        const usdInr = DELTA_INDIA_FIXED_USD_INR;
        const bidInr = round2(bidUsd * usdInr);
        const askInr = round2(askUsd * usdInr);
        const lastInr = round2((closeUsd || (bidUsd + askUsd) / 2) * usdInr);
        const spreadPct = askUsd > 0 ? round2(((askUsd - bidUsd) / askUsd) * 100) : 0.05;

        evaluateArmedTriggersOnQuote('delta_india', sym, {
          bidInr,
          askInr,
          lastInr,
          usdPrice: closeUsd || askUsd,
          spreadPct,
          updatedAt: Date.now(),
        });
      } catch {
        // Ignore malformed non-ticker frames
      }
    };

    ws.onerror = () => {
      deltaWsConnected = false;
      updateAllStreamTelemetry('delta_india', 'FAST_POLL_LIVE', true);
    };

    ws.onclose = () => {
      deltaWsClient = null;
      deltaWsConnected = false;
      deltaWsSubscribedSymbols.clear();
      const stillNeeded = collectArmedSymbolsByBroker().delta.size > 0;
      updateAllStreamTelemetry('delta_india', stillNeeded ? 'FAST_POLL_LIVE' : 'STANDBY', stillNeeded);
      if (stillNeeded && !deltaWsReconnectTimer) {
        deltaWsReconnectTimer = setTimeout(() => {
          deltaWsReconnectTimer = null;
          ensureDeltaWebSocket(collectArmedSymbolsByBroker().delta);
        }, 3_000);
      }
    };
  } catch {
    deltaWsClient = null;
    deltaWsConnected = false;
    updateAllStreamTelemetry('delta_india', 'FAST_POLL_LIVE', true);
  }
}

let fastPollInFlight = false;
async function runFastArmedTickerFallbackPoll(): Promise<void> {
  if (fastPollInFlight) return;
  const { delta, coindcx } = collectArmedSymbolsByBroker();
  if (delta.size === 0 && coindcx.size === 0) {
    if (fastTickerPollTimer) {
      clearInterval(fastTickerPollTimer);
      fastTickerPollTimer = null;
    }
    return;
  }

  fastPollInFlight = true;
  try {
    if (coindcx.size > 0) {
      updateAllStreamTelemetry('coindcx', 'FAST_POLL_LIVE', true);
      const { tickers } = await fetchCoinDcxTickers().catch(() => ({ tickers: [] as NormalizedTicker[] }));
      for (const tk of tickers) {
        const pairUpper = tk.pair.toUpperCase();
        if (!coindcx.has(pairUpper)) continue;
        const bid = tk.bidInr || tk.lastPriceInr;
        const ask = tk.askInr || tk.lastPriceInr;
        const spreadPct = ask > 0 ? round2(((ask - bid) / ask) * 100) : 0.1;
        evaluateArmedTriggersOnQuote('coindcx', pairUpper, {
          bidInr: bid,
          askInr: ask,
          lastInr: tk.lastPriceInr,
          spreadPct,
          updatedAt: Date.now(),
        });
      }
    }
    // If Delta WebSocket is disconnected/unavailable, poll Delta tickers fast as seamless fallback
    if (delta.size > 0 && !deltaWsConnected) {
      updateAllStreamTelemetry('delta_india', 'FAST_POLL_LIVE', true);
      const bundle = await fetchDeltaTickersAndSpecs().catch(() => null);
      if (bundle) {
        for (const tk of bundle.tickers) {
          const symUpper = tk.pair.toUpperCase();
          if (!delta.has(symUpper)) continue;
          const sp = bundle.specs.get(symUpper);
          const bid = tk.bidInr || tk.lastPriceInr;
          const ask = tk.askInr || tk.lastPriceInr;
          const spreadPct = ask > 0 ? round2(((ask - bid) / ask) * 100) : 0.1;
          evaluateArmedTriggersOnQuote('delta_india', symUpper, {
            bidInr: bid,
            askInr: ask,
            lastInr: tk.lastPriceInr,
            usdPrice: sp?.bestAskUsd || tk.lastPriceInr / bundle.usdInr,
            spreadPct,
            updatedAt: Date.now(),
          });
        }
      }
    }
  } finally {
    fastPollInFlight = false;
  }
}

function syncLiveArmedPriceStreams(): void {
  const { delta, coindcx } = collectArmedSymbolsByBroker();
  ensureDeltaWebSocket(delta);
  if (coindcx.size > 0 || (delta.size > 0 && !deltaWsConnected)) {
    if (!fastTickerPollTimer) {
      fastTickerPollTimer = setInterval(() => {
        void runFastArmedTickerFallbackPoll();
      }, 1_200);
    }
  } else if (coindcx.size === 0 && delta.size === 0) {
    updateAllStreamTelemetry('coindcx', 'STANDBY', false);
    if (fastTickerPollTimer) {
      clearInterval(fastTickerPollTimer);
      fastTickerPollTimer = null;
    }
  }
}

setInterval(() => {
  let anyUserActivelyTrading = false;
  for (const st of autoPilotByUid.values()) {
    if (st.running || st.activePositions.length > 0) {
      anyUserActivelyTrading = true;
      if (!st.busyTick) {
        void runSingleAutoPilotTick(st);
      }
    }
    if (st.paperTrading.enabled) {
      void runIsolatedPaperTick(st);
    }
    // IDLE / LEARNING PHASE ONLY:
    // Run periodic AI Playbook Learning ONLY when trading is paused/stopped (idle) and fresh trade snapshots exist!
    // Never burns LLM quota or interrupts live trading.
    const latestSnapMs = st.learningSnapshots[0]?.recordedAtMs ?? 0;
    const lastTrainMs = st.lastPatternTrainedAt ?? 0;
    if (
      !st.running &&
      st.activePositions.length === 0 &&
      !st.patternTrainingBusy &&
      st.learningSnapshots.length >= 2 &&
      latestSnapMs > lastTrainMs &&
      Date.now() - lastTrainMs >= 60 * 60_000
    ) {
      void runPatternLearningLoop(st, { trigger: 'IDLE' });
    }
  }
  // Conserve Gemini/NVIDIA quota during live trading: only run lightweight auto-recovery probe while idle
  if (!anyUserActivelyTrading) {
    void runGeminiAutoRecoveryProbe();
  }
}, 4_000);

// ============================================================================
// Express Server & API Routes
// ============================================================================
function parseBrokerParam(raw: unknown, fallback: BrokerProvider = 'coindcx'): BrokerProvider {
  if (raw === 'coindcx') return 'coindcx';
  if (raw === 'delta_india') return 'delta_india';
  return fallback;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      envSecretsAvailable: {
        coindcx: Boolean(getEnvCoinDcxSecrets()),
        delta: Boolean(getEnvDeltaSecrets()),
      },
    });
  });

  app.get('/api/market/tickers', async (req, res) => {
    const broker = parseBrokerParam(req.query.broker, 'coindcx');
    try {
      const tickers = await fetchBrokerMarketTickers(broker);
      res.json({ updatedAt: Date.now(), broker, tickers });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : `Unable to reach ${getBrokerLabel(broker)} market feed.`,
      });
    }
  });

  app.get(
    '/api/broker/outbound-ip',
    requireFirebaseAuth,
    async (_req: AuthenticatedRequest, res: Response) => {
      try {
        const staticConfigured = process.env.STATIC_OUTBOUND_IP?.trim() || '';
        const ip = staticConfigured || (await resolveServerOutboundIp());
        const hasProxy = Boolean(process.env.BROKER_EGRESS_PROXY_URL?.trim());
        res.json({
          ip,
          isStaticConfigured: Boolean(staticConfigured || hasProxy),
          egressMode:
            staticConfigured || hasProxy
              ? 'Static Cloud NAT / Dedicated IPv4 Egress'
              : 'Dedicated IPv4 Server Egress (Whitelist in Broker API)',
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Unable to detect server IP.',
        });
      }
    }
  );

  // Connect & Verify Real CoinDCX or Delta Exchange Account
  app.post(
    '/api/broker/connect',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUid!;
      const st = getOrCreateAutoPilotState(uid);

      const body = (req.body || {}) as {
        broker?: unknown;
        apiKey?: unknown;
        apiSecret?: unknown;
        passphrase?: unknown;
        autoCheckOnly?: unknown;
        deletedBrokers?: unknown;
      };

      let targetBroker = parseBrokerParam(body.broker, st.activeBroker);
      const saveOnly = Boolean((req.body as { saveOnly?: unknown })?.saveOnly);
      const hasInlineKeys =
        typeof body.apiKey === 'string' &&
        body.apiKey.trim().length > 0 &&
        typeof body.apiSecret === 'string' &&
        body.apiSecret.trim().length > 0;

      if (!hasInlineKeys && Array.isArray(body.deletedBrokers)) {
        for (const dbId of body.deletedBrokers) {
          if (dbId === 'coindcx' || dbId === 'delta_india') {
            const brokerKey: BrokerProvider = dbId;
            if (!st.savedCredsByBroker[brokerKey]) {
              st.deletedBrokers[brokerKey] = true;
            }
          }
        }
      }

      const hasOpenActiveBrokerPosition =
        st.activePositions.length > 0 ||
        (st.brokerVerified && st.brokerOpenPositions.length > 0);

      if (!saveOnly && hasOpenActiveBrokerPosition && targetBroker !== st.activeBroker) {
        res.status(400).json({
          connected: st.brokerVerified,
          savedBrokers: buildSavedBrokersList(st),
          message: `Cannot switch active broker while ${getBrokerLabel(st.activeBroker)} has open positions. Close open positions first, or save ${getBrokerLabel(targetBroker)} to standby.`,
        });
        return;
      }

      let candidateCreds: {
        apiKey: string;
        apiSecret: string;
        passphrase?: string;
        maskedKey: string;
      } | null = null;
      let shouldStoreEncrypted = false;

      try {
        if (hasInlineKeys) {
          const cleanKey = validateCredentialFormat(body.apiKey, 'API Key');
          const cleanSecret = validateCredentialFormat(body.apiSecret, 'API Secret');
          const cleanPass =
            typeof body.passphrase === 'string' && body.passphrase.trim().length > 0
              ? sanitizeRawSecretInput(body.passphrase)
              : undefined;
          candidateCreds = {
            apiKey: cleanKey,
            apiSecret: cleanSecret,
            ...(cleanPass ? { passphrase: cleanPass } : {}),
            maskedKey: maskApiKeyString(cleanKey),
          };
          shouldStoreEncrypted = true;
        } else {
          if (body.autoCheckOnly && st.userDisconnectedManually) {
            res.json({
              connected: false,
              activeBroker: st.activeBroker,
              savedBrokers: buildSavedBrokersList(st),
              envSecretsAvailable: {
                coindcx: Boolean(getEnvCoinDcxSecrets()),
                delta: Boolean(getEnvDeltaSecrets()),
              },
              message: null,
            });
            return;
          }
          candidateCreds = resolveUserBrokerCredentials(st, targetBroker);
        }
      } catch (validationErr) {
        res.status(400).json({
          connected: false,
          activeBroker: targetBroker,
          message:
            validationErr instanceof Error ? validationErr.message : 'Invalid API key format.',
        });
        return;
      }

      if (!candidateCreds && body.autoCheckOnly && !(st.running && st.activePositions.length > 0)) {
        for (const alt of ['delta_india', 'coindcx'] as BrokerProvider[]) {
          const altEnv = resolveUserBrokerCredentials(st, alt);
          if (altEnv) {
            targetBroker = alt;
            candidateCreds = altEnv;
            break;
          }
        }
      }

      if (!candidateCreds) {
        if (!body.autoCheckOnly) {
          st.brokerVerified = false;
        }
        res.json({
          connected: false,
          activeBroker: targetBroker,
          savedBrokers: buildSavedBrokersList(st),
          envSecretsAvailable: {
            coindcx: Boolean(getEnvCoinDcxSecrets()),
            delta: Boolean(getEnvDeltaSecrets()),
          },
          message: body.autoCheckOnly
            ? null
            : `Enter your ${getBrokerLabel(targetBroker)} API Key and API Secret to verify and save your account.`,
        });
        return;
      }

      let activeCreds: {
        apiKey: string;
        apiSecret: string;
        passphrase?: string;
        maskedKey: string;
      } = candidateCreds;
      let verifiedBroker: BrokerProvider = targetBroker;
      let snap: RealBrokerSnapshot | null = null;
      let tradeHistory: RealTradeFillItem[] = [];
      let primaryErrorMsg = '';
      let ipBlockedBroker: { broker: BrokerProvider; detail: string } | null = null;

      try {
        const [s, t] = await Promise.all([
          fetchBrokerAccountSnapshot(targetBroker, activeCreds),
          fetchBrokerTradeHistory(targetBroker, activeCreds),
        ]);
        snap = s;
        tradeHistory = t;
      } catch (err) {
        primaryErrorMsg = err instanceof Error ? err.message : 'Authentication failed.';
        if (/ip_not_whitelisted|unauthorised_ip|ip.*whitelist|client_ip/i.test(primaryErrorMsg)) {
          ipBlockedBroker = { broker: targetBroker, detail: primaryErrorMsg };
        }

        // Only auto-probe alternate broker on silent startup checks (never cross-probe wrong exchange when user submits keys)
        const fallbackOrder: BrokerProvider[] = Boolean(body.autoCheckOnly)
          ? (['delta_india', 'coindcx'] as BrokerProvider[]).filter((b) => b !== targetBroker)
          : [];

        if (!ipBlockedBroker && !(st.running && st.activePositions.length > 0) && fallbackOrder.length > 0) {
          for (const altBroker of fallbackOrder) {
            const credsToProbe = resolveUserBrokerCredentials(st, altBroker);
            if (!credsToProbe) continue;

            try {
              const [altSnap, altTrades] = await Promise.all([
                fetchBrokerAccountSnapshot(altBroker, credsToProbe),
                fetchBrokerTradeHistory(altBroker, credsToProbe),
              ]);
              verifiedBroker = altBroker;
              activeCreds = credsToProbe;
              snap = altSnap;
              tradeHistory = altTrades;
              break;
            } catch (altErr) {
              const altMsg = altErr instanceof Error ? altErr.message : '';
              if (/ip_not_whitelisted|unauthorised_ip|ip.*whitelist|client_ip/i.test(altMsg)) {
                ipBlockedBroker = { broker: altBroker, detail: altMsg };
                break;
              }
            }
          }
        }
      }

      if (snap) {
        // Clear any prior deleted flag now that valid credentials are verified & saved
        delete st.deletedBrokers[verifiedBroker];
        delete st.deletedBrokers[targetBroker];

        let encryptedEnvelope: EncryptedBrokerCredentials | undefined;
        if (shouldStoreEncrypted) {
          const enc = encryptBrokerCredentials(
            verifiedBroker,
            activeCreds.apiKey,
            activeCreds.apiSecret,
            activeCreds.passphrase
          );
          st.savedCredsByBroker[verifiedBroker] = enc;
          encryptedEnvelope = enc;
          if (!saveOnly) {
            st.encryptedCreds = enc;
          }
        }
        st.lastBalanceByBroker[verifiedBroker] = snap.inrAvailable;
        st.verifiedBrokerMeta[verifiedBroker] = {
          lastVerifiedAt: Date.now(),
          permissions: ['Read Balance & Orders', 'Spot / Market Trade (Withdraw Disabled)'],
          healthStatus: 'Healthy',
        };

        if (saveOnly && st.brokerVerified && verifiedBroker !== st.activeBroker) {
          savePersistedUserVault(st);
          res.json({
            connected: true,
            savedOnly: true,
            savedBroker: verifiedBroker,
            encryptedEnvelope,
            activeBroker: st.activeBroker,
            savedBrokers: buildSavedBrokersList(st),
            message: `${getBrokerLabel(verifiedBroker)} credentials verified & saved permanently (${snap.accountHolder}). ${getBrokerLabel(st.activeBroker)} remains active.`,
          });
          return;
        }

        // Activating new broker automatically deactivates previous broker cleanly
        st.activeBroker = verifiedBroker;
        st.userDisconnectedManually = false;
        applySnapshotToState(st, snap, activeCreds.maskedKey);
        st.lastError = null;
        const autoSwitched = verifiedBroker !== targetBroker;
        if (!st.running) {
          st.statusLabel = `${getBrokerLabel(verifiedBroker)} account verified (${snap.accountHolder}). Real wallet & trade data loaded.`;
        }
        savePersistedUserVault(st);

        res.json({
          connected: true,
          activeBroker: verifiedBroker,
          encryptedEnvelope,
          savedBrokers: buildSavedBrokersList(st),
          supportedMarkets: getBrokerSupportedMarkets(verifiedBroker),
          maskedApiKey: st.maskedApiKey,
          brokerAccountId: snap.accountId,
          accountHolder: snap.accountHolder,
          accountEmail: snap.accountEmail,
          inrAvailable: snap.inrAvailable,
          inrLocked: snap.inrLocked,
          totalPortfolioInr: snap.totalPortfolioInr,
          lastSyncedAt: st.lastSyncedAt,
          holdings: snap.holdings,
          brokerOpenPositions: snap.brokerOpenPositions,
          tradeHistory,
          message: autoSwitched
            ? `Auto-detected & activated your ${getBrokerLabel(verifiedBroker)} account (${snap.accountHolder}).`
            : `Verified & activated ${getBrokerLabel(verifiedBroker)} (${snap.accountHolder}).`,
        });
        return;
      }

      // If this was only a silent startup check (autoCheckOnly) and stored/env keys failed, don't show a scary auth failure banner
      if (body.autoCheckOnly) {
        res.json({
          connected: false,
          activeBroker: targetBroker,
          envSecretsAvailable: {
            coindcx: Boolean(getEnvCoinDcxSecrets()),
            delta: Boolean(getEnvDeltaSecrets()),
          },
          message: null,
        });
        return;
      }

      if (!st.running) {
        st.brokerVerified = false;
      }

      const serverIpv4 = await resolveServerOutboundIp().catch(() => null);
      let friendlyFailure = `${getBrokerLabel(targetBroker)} authentication failed: ${primaryErrorMsg}`;

      if (ipBlockedBroker) {
        friendlyFailure = `${getBrokerLabel(ipBlockedBroker.broker)} recognized your API key, but your API key's IP Whitelist blocked this server${
          serverIpv4 ? ` (${serverIpv4})` : ''
        }. Add ${serverIpv4 || 'the Server IP shown above'} to your ${getBrokerLabel(
          ipBlockedBroker.broker
        )} API Key IP Whitelist (Read & Trade permissions only), then click Verify & Connect.`;
      } else if (/invalid credentials|invalid_api_key|signature|unauthorized|401/i.test(primaryErrorMsg)) {
        friendlyFailure = `${getBrokerLabel(targetBroker)} authentication failed (${primaryErrorMsg}). Please check: (1) API Key & API Secret are copied accurately without missing characters, (2) "Read" & "Trade" permissions are enabled, and (3) if IP Whitelisting is enabled on your exchange key, add Server IPv4 ${
          serverIpv4 || 'shown above'
        }.`;
      }

      res.status(400).json({
        connected: false,
        activeBroker: ipBlockedBroker ? ipBlockedBroker.broker : targetBroker,
        message: friendlyFailure,
      });
    }
  );

  // Refresh Real Balances, Open Positions & Trade Fills from Connected Broker
  app.post(
    '/api/broker/refresh',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const creds = resolveUserBrokerCredentials(st, st.activeBroker);
      if (!st.brokerVerified || !creds) {
        res.status(400).json({ error: 'No verified broker account connected.' });
        return;
      }
      try {
        const [snap, tradeHistory] = await Promise.all([
          fetchBrokerAccountSnapshot(st.activeBroker, creds),
          fetchBrokerTradeHistory(st.activeBroker, creds),
        ]);
        applySnapshotToState(st, snap, creds.maskedKey);
        savePersistedUserVault(st);
        res.json({
          connected: true,
          activeBroker: st.activeBroker,
          maskedApiKey: st.maskedApiKey,
          brokerAccountId: snap.accountId,
          accountHolder: snap.accountHolder,
          accountEmail: snap.accountEmail,
          inrAvailable: snap.inrAvailable,
          inrLocked: snap.inrLocked,
          totalPortfolioInr: snap.totalPortfolioInr,
          lastSyncedAt: st.lastSyncedAt,
          holdings: snap.holdings,
          brokerOpenPositions: snap.brokerOpenPositions,
          tradeHistory,
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Unable to refresh live broker snapshot.',
        });
      }
    }
  );

  // Activate a Saved Broker (Single Active Broker Rule with Open-Position Safety Guard)
  app.post(
    '/api/broker/activate',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const targetBroker = parseBrokerParam((req.body as { broker?: unknown })?.broker, st.activeBroker);

      if (targetBroker === st.activeBroker && st.brokerVerified && !st.userDisconnectedManually) {
        res.json({
          connected: true,
          activeBroker: st.activeBroker,
          savedBrokers: buildSavedBrokersList(st),
          message: `${getBrokerLabel(targetBroker)} is already the active broker.`,
        });
        return;
      }

      // Safety check: ensure currently active broker has no open positions or running orders before deactivating
      if (st.brokerVerified && st.activeBroker !== targetBroker) {
        if (st.running) {
          res.status(400).json({
            error: `Stop autonomous trading on ${getBrokerLabel(st.activeBroker)} before activating ${getBrokerLabel(targetBroker)}.`,
          });
          return;
        }
        if (st.activePositions.length > 0) {
          const openList = st.activePositions.map((p) => p.pair).join(', ');
          res.status(400).json({
            error: `Cannot switch broker while ${openList} ${st.activePositions.length === 1 ? 'is' : 'are'} open on ${getBrokerLabel(st.activeBroker)}. Close open positions first.`,
          });
          return;
        }
        // Refresh active broker live open positions to ensure nothing is abandoned
        const prevCreds = resolveUserBrokerCredentials(st, st.activeBroker);
        if (prevCreds) {
          try {
            const prevSnap = await fetchBrokerAccountSnapshot(st.activeBroker, prevCreds);
            st.brokerOpenPositions = prevSnap.brokerOpenPositions;
            if (prevSnap.brokerOpenPositions.length > 0) {
              res.status(400).json({
                error: `${getBrokerLabel(st.activeBroker)} currently has ${prevSnap.brokerOpenPositions.length} open broker position(s). Close them before switching active broker.`,
              });
              return;
            }
          } catch {
            // proceed if previous broker is unreachable and no app position is open
          }
        }
      }

      const targetCreds = resolveUserBrokerCredentials(st, targetBroker);
      if (!targetCreds) {
        res.status(400).json({
          error: `No saved credentials found for ${getBrokerLabel(targetBroker)}. Enter API Key & Secret first.`,
        });
        return;
      }

      try {
        const [snap, tradeHistory] = await Promise.all([
          fetchBrokerAccountSnapshot(targetBroker, targetCreds),
          fetchBrokerTradeHistory(targetBroker, targetCreds),
        ]);
        const prevLabel = getBrokerLabel(st.activeBroker);
        st.activeBroker = targetBroker;
        st.userDisconnectedManually = false;
        if (st.savedCredsByBroker[targetBroker]) {
          st.encryptedCreds = st.savedCredsByBroker[targetBroker]!;
        }
        applySnapshotToState(st, snap, targetCreds.maskedKey);
        savePersistedUserVault(st);
        st.statusLabel = `Switched active broker to ${getBrokerLabel(targetBroker)} (${snap.accountHolder}). ${prevLabel} deactivated safely.`;
        pushAiLog(st, {
          stage: 'SYSTEM',
          regime: 'Broker Switch',
          pair: 'BROKER',
          strategy: 'Single-Active Broker Guard',
          confluenceScore: 100,
          decision: 'BROKER ACTIVATED',
          reason: `Activated ${getBrokerLabel(targetBroker)} after confirming zero abandoned open positions on ${prevLabel}.`,
        });

        res.json({
          connected: true,
          activeBroker: targetBroker,
          savedBrokers: buildSavedBrokersList(st),
          supportedMarkets: getBrokerSupportedMarkets(targetBroker),
          maskedApiKey: st.maskedApiKey,
          brokerAccountId: snap.accountId,
          accountHolder: snap.accountHolder,
          accountEmail: snap.accountEmail,
          inrAvailable: snap.inrAvailable,
          inrLocked: snap.inrLocked,
          totalPortfolioInr: snap.totalPortfolioInr,
          lastSyncedAt: st.lastSyncedAt,
          holdings: snap.holdings,
          brokerOpenPositions: snap.brokerOpenPositions,
          tradeHistory,
          message: `Activated ${getBrokerLabel(targetBroker)} and safely deactivated ${prevLabel}.`,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : `Unable to verify ${getBrokerLabel(targetBroker)}.`,
        });
      }
    }
  );

  // Deactivate Currently Active Broker WITHOUT Deleting Saved Vault Keys (1-Click Standby Toggle)
  app.post(
    '/api/broker/deactivate',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const targetBroker = parseBrokerParam(
        (req.body as { broker?: unknown })?.broker,
        st.activeBroker
      );

      if (targetBroker === st.activeBroker && st.activePositions.length > 0) {
        const openList = st.activePositions.map((p) => p.pair).join(', ');
        res.status(400).json({
          error: `Cannot deactivate ${getBrokerLabel(targetBroker)} while ${openList} ${st.activePositions.length === 1 ? 'is' : 'are'} open. Close open positions first.`,
        });
        return;
      }

      if (targetBroker === st.activeBroker) {
        st.running = false;
        st.userStoppedManually = true;
        st.engineStatus = 'Stopped';
        st.agentPipelineStage = 'Standby';
        st.brokerVerified = false;
        st.userDisconnectedManually = true;
        st.statusLabel = `${getBrokerLabel(targetBroker)} set to Standby (credentials remain safely encrypted in your vault). Click Activate anytime to resume.`;
        pushAiLog(st, {
          stage: 'SYSTEM',
          regime: 'Broker Standby',
          pair: 'BROKER',
          strategy: 'Vault Key Manager',
          confluenceScore: 100,
          decision: 'BROKER DEACTIVATED (SAVED)',
          reason: `${getBrokerLabel(targetBroker)} deactivated without deleting saved vault credentials.`,
        });
        savePersistedUserVault(st);
      }

      res.json({
        connected: false,
        activeBroker: st.activeBroker,
        savedBrokers: buildSavedBrokersList(st),
        message: `${getBrokerLabel(targetBroker)} deactivated to Standby. Your API key stays permanently saved.`,
      });
    }
  );

  // Hydrate Persistent Server-Encrypted Broker Vault Entries from Firestore on Startup
  app.post(
    '/api/broker/hydrate',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const body = (req.body || {}) as {
        entries?: Array<{
          broker?: unknown;
          ivHex?: unknown;
          authTagHex?: unknown;
          cipherHex?: unknown;
          maskedKey?: unknown;
          isActive?: unknown;
        }>;
      };
      const entries = Array.isArray(body.entries) ? body.entries : [];
      let preferredActive: BrokerProvider | null = null;
      let restoredCount = 0;

      for (const item of entries) {
        if (item.broker !== 'coindcx' && item.broker !== 'delta_india') {
          continue;
        }
        if (
          typeof item.ivHex !== 'string' ||
          typeof item.authTagHex !== 'string' ||
          typeof item.cipherHex !== 'string' ||
          typeof item.maskedKey !== 'string'
        ) {
          continue;
        }
        const envelope: EncryptedBrokerCredentials = {
          broker: item.broker,
          ivHex: item.ivHex,
          authTagHex: item.authTagHex,
          cipherHex: item.cipherHex,
          maskedKey: item.maskedKey,
        };
        try {
          // Verify decryptability with current server master key before trusting
          decryptBrokerCredentials(envelope);
          // Do not overwrite a newer in-memory/disk vault key if already present for this broker
          if (!st.savedCredsByBroker[item.broker]) {
            st.savedCredsByBroker[item.broker] = envelope;
          }
          delete st.deletedBrokers[item.broker];
          restoredCount += 1;
          if (item.isActive === true) {
            preferredActive = item.broker;
          }
        } catch {
          // Ignore stale envelope encrypted under an older ephemeral key
        }
      }

      // If server already had a persisted active broker, prefer it when Firestore didn't specify one
      if (!preferredActive && !st.userDisconnectedManually && st.savedCredsByBroker[st.activeBroker]) {
        preferredActive = st.activeBroker;
      }

      if (preferredActive && !st.brokerVerified && !st.userDisconnectedManually) {
        const creds = resolveUserBrokerCredentials(st, preferredActive);
        if (creds) {
          try {
            const [snap, tradeHistory] = await Promise.all([
              fetchBrokerAccountSnapshot(preferredActive, creds),
              fetchBrokerTradeHistory(preferredActive, creds),
            ]);
            st.activeBroker = preferredActive;
            st.encryptedCreds = st.savedCredsByBroker[preferredActive] || null;
            applySnapshotToState(st, snap, creds.maskedKey);
            savePersistedUserVault(st);
            res.json({
              connected: true,
              restoredCount,
              activeBroker: preferredActive,
              savedBrokers: buildSavedBrokersList(st),
              inrAvailable: snap.inrAvailable,
              inrLocked: snap.inrLocked,
              totalPortfolioInr: snap.totalPortfolioInr,
              lastSyncedAt: st.lastSyncedAt,
              tradeHistory,
              message: `Restored persistent ${getBrokerLabel(preferredActive)} connection (${snap.accountHolder}).`,
            });
            return;
          } catch {
            // Keep saved key intact in vault; user can click Test Connection or Activate
          }
        }
      }

      savePersistedUserVault(st);
      res.json({
        connected: st.brokerVerified && !st.userDisconnectedManually,
        restoredCount,
        activeBroker: st.activeBroker,
        savedBrokers: buildSavedBrokersList(st),
        inrAvailable: st.inrWalletBalance,
      });
    }
  );

  // Test Live Connection & Permissions for Any Saved Broker Without Switching Active Broker
  app.post(
    '/api/broker/test',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const targetBroker = parseBrokerParam((req.body as { broker?: unknown })?.broker, st.activeBroker);
      const creds = resolveUserBrokerCredentials(st, targetBroker);
      if (!creds) {
        res.status(400).json({
          ok: false,
          error: `No saved API credentials found for ${getBrokerLabel(targetBroker)}.`,
        });
        return;
      }
      const t0 = Date.now();
      try {
        const snap = await fetchBrokerAccountSnapshot(targetBroker, creds);
        const latencyMs = Date.now() - t0;
        st.lastBalanceByBroker[targetBroker] = snap.inrAvailable;
        st.verifiedBrokerMeta[targetBroker] = {
          lastVerifiedAt: Date.now(),
          permissions: ['Read Balance & Orders', 'Spot / Market Trade (Withdraw Disabled)'],
          healthStatus: 'Healthy',
        };
        if (targetBroker === st.activeBroker && st.brokerVerified) {
          applySnapshotToState(st, snap, creds.maskedKey);
        }
        savePersistedUserVault(st);
        res.json({
          ok: true,
          broker: targetBroker,
          latencyMs,
          accountHolder: snap.accountHolder,
          inrAvailable: snap.inrAvailable,
          totalPortfolioInr: snap.totalPortfolioInr,
          openPositionsCount: snap.brokerOpenPositions.length,
          savedBrokers: buildSavedBrokersList(st),
          message: `${getBrokerLabel(targetBroker)} connection healthy (${latencyMs}ms) · Free balance ₹${snap.inrAvailable.toLocaleString('en-IN')}.`,
        });
      } catch (err) {
        st.verifiedBrokerMeta[targetBroker] = {
          lastVerifiedAt: Date.now(),
          permissions: ['Verification Failed'],
          healthStatus: 'Degraded',
        };
        savePersistedUserVault(st);
        res.status(400).json({
          ok: false,
          savedBrokers: buildSavedBrokersList(st),
          error:
            err instanceof Error
              ? err.message
              : `${getBrokerLabel(targetBroker)} connection test failed.`,
        });
      }
    }
  );

  app.post(
    '/api/broker/disconnect',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const rawTarget = (req.body as { broker?: unknown })?.broker;
      const targetBroker: BrokerProvider =
        rawTarget === 'coindcx' || rawTarget === 'delta_india'
          ? rawTarget
          : st.activeBroker;

      // Permanently wipe stored credentials AND block env-secret fallback for this broker until user saves new keys
      delete st.savedCredsByBroker[targetBroker];
      delete st.verifiedBrokerMeta[targetBroker];
      delete st.lastBalanceByBroker[targetBroker];
      st.deletedBrokers[targetBroker] = true;

      if (st.encryptedCreds && st.encryptedCreds.broker === targetBroker) {
        st.encryptedCreds = null;
      }

      if (targetBroker !== st.activeBroker) {
        savePersistedUserVault(st);
        res.json({
          connected: st.brokerVerified && !st.userDisconnectedManually,
          activeBroker: st.activeBroker,
          savedBrokers: buildSavedBrokersList(st),
          message: `${getBrokerLabel(targetBroker)} API credentials permanently wiped. Click Add New Key anytime to reconnect.`,
        });
        return;
      }

      st.running = false;
      st.userStoppedManually = true;
      st.engineStatus = 'Stopped';
      st.agentPipelineStage = 'Standby';
      st.brokerVerified = false;
      st.encryptedCreds = null;
      st.maskedApiKey = '';
      st.brokerAccountId = '';
      st.accountHolder = '';
      st.accountEmail = '';
      st.inrWalletBalance = 0;
      st.inrLockedBalance = 0;
      st.totalPortfolioInr = 0;
      st.holdings = [];
      st.brokerOpenPositions = [];
      st.lastSyncedAt = null;
      st.userDisconnectedManually = true;
      st.statusLabel = `${getBrokerLabel(targetBroker)} disconnected — credentials wiped. Click Add New Key anytime to reconnect.`;
      savePersistedUserVault(st);
      res.json({
        connected: false,
        activeBroker: st.activeBroker,
        savedBrokers: buildSavedBrokersList(st),
        message: `${getBrokerLabel(targetBroker)} API credentials permanently wiped. Click Add New Key anytime to reconnect.`,
      });
    }
  );

  app.get(
    '/api/broker/trades',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const creds = resolveUserBrokerCredentials(st, st.activeBroker);
      if (!st.brokerVerified || !creds) {
        res.json({ trades: [] });
        return;
      }
      const trades = await fetchBrokerTradeHistory(st.activeBroker, creds);
      res.json({ trades });
    }
  );

  app.get(
    '/api/strategies/autonomous',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const broker = parseBrokerParam(req.query.broker, st.activeBroker);
        const mode = parseExecutionMode(req.query.mode, st.executionMode);
        const cap = st.investmentInr > 0 ? st.investmentInr : 10000;
        const { rankings, signals } = await computeQuantitativeBundle(broker, mode, cap);
        const fees = getBrokerFeeSchedule(broker);
        const aiRiskProfile = computeAiDynamicRiskProfile({
          signals,
          mode,
          roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
          killSwitchActive: st.killSwitchActive,
          confirmedNetPnlInr: st.confirmedNetPnlInr,
          investmentInr: st.investmentInr,
          profitTargetInr: st.profitTargetInr,
          broker,
        });
        st.liveQuantSignals = signals;
        st.aiRiskProfile = aiRiskProfile;
        res.json({
          broker,
          executionMode: mode,
          activeStrategyLabel: st.activeStrategyLabel,
          currentRegime: st.currentRegime,
          aiRiskProfile,
          signals,
          rankings,
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Unable to compute live candle strategies.',
        });
      }
    }
  );

  // Poll Real-Time Autonomous State
  app.post(
    '/api/autopilot/status',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUid!;
      const st = getOrCreateAutoPilotState(uid);

      const {
        hydrateSession,
        hydrateOpenPosition,
        hydrateOpenPositions,
        killSwitchActive,
        executionMode,
        deletedBrokers,
      } = req.body as {
        hydrateSession?: {
          sessionId: string;
          investmentInr: number;
          profitTargetInr: number;
          confirmedNetPnlInr: number;
          isActive: boolean;
        };
        hydrateOpenPosition?: ActiveAutoPosition | null;
        hydrateOpenPositions?: ActiveAutoPosition[];
        killSwitchActive?: boolean;
        executionMode?: ExecutionMode;
        deletedBrokers?: BrokerProvider[];
      };

      // Sync client-persisted broker deletions so env-secret fallback never revives deleted keys after restart
      if (Array.isArray(deletedBrokers)) {
        for (const dbId of deletedBrokers) {
          if (
            (dbId === 'coindcx' || dbId === 'delta_india') &&
            !st.savedCredsByBroker[dbId]
          ) {
            st.deletedBrokers[dbId] = true;
          }
        }
      }

      // Automatically verify persisted active broker after server restart / page reopen (throttled to once per 20s)
      if (
        !st.brokerVerified &&
        !st.userDisconnectedManually &&
        Date.now() - st.lastAutoRestoreAttemptAt > 20_000
      ) {
        const persistedCreds = resolveUserBrokerCredentials(st, st.activeBroker);
        if (persistedCreds) {
          st.lastAutoRestoreAttemptAt = Date.now();
          try {
            const snap = await fetchBrokerAccountSnapshot(st.activeBroker, persistedCreds);
            applySnapshotToState(st, snap, persistedCreds.maskedKey);
            savePersistedUserVault(st);
            if (!st.running) {
              st.statusLabel = `${getBrokerLabel(st.activeBroker)} active (${snap.accountHolder}). Live wallet ready.`;
            }
          } catch {
            // Keep saved credentials intact in vault; transient network errors must NEVER wipe or invalidate keys
          }
        }
      }

      if (executionMode) {
        st.executionMode = parseExecutionMode(executionMode, st.executionMode);
      }

      if (typeof killSwitchActive === 'boolean') {
        st.killSwitchActive = killSwitchActive;
        const fees = getBrokerFeeSchedule(st.activeBroker);
        st.aiRiskProfile = computeAiDynamicRiskProfile({
          signals: st.liveQuantSignals,
          mode: st.executionMode,
          roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
          killSwitchActive: st.killSwitchActive,
          confirmedNetPnlInr: st.confirmedNetPnlInr,
          investmentInr: st.investmentInr,
          profitTargetInr: st.profitTargetInr,
          broker: st.activeBroker,
        });
        if (killSwitchActive && st.running) {
          st.running = false;
          st.statusLabel = 'Halted — Emergency Kill Switch is engaged in AI Risk Center.';
        }
      }

      if (!st.sessionId && hydrateSession?.sessionId) {
        st.sessionId = hydrateSession.sessionId;
        st.investmentInr = hydrateSession.investmentInr;
        st.profitTargetInr = hydrateSession.profitTargetInr;
        st.confirmedNetPnlInr = hydrateSession.confirmedNetPnlInr;
      }

      // Real-time Broker Truth Sync every 4s: verify both in-memory & Firestore OPEN positions directly against the live Broker API
      const hydrateList: ActiveAutoPosition[] = Array.isArray(hydrateOpenPositions)
        ? hydrateOpenPositions
        : hydrateOpenPosition
          ? [hydrateOpenPosition]
          : [];
      const activeCreds =
        st.brokerVerified && !st.userDisconnectedManually
          ? resolveUserBrokerCredentials(st, st.activeBroker)
          : null;
      if (activeCreds && Date.now() - st.lastBrokerTruthSyncAt >= 4_000) {
        try {
          const liveSnap = await fetchBrokerAccountSnapshot(st.activeBroker, activeCreds);
          applySnapshotToState(st, liveSnap, activeCreds.maskedKey);
          const { verifiedExtras } = await reconcileActivePositionsWithBrokerTruth(
            st,
            activeCreds,
            liveSnap,
            { extraCandidates: hydrateList }
          );
          // Only hydrate positions that are STILL genuinely open on the broker AND belong to the current isolated session
          if (st.activePositions.length === 0 && st.sessionId && verifiedExtras.length > 0) {
            st.activePositions = verifiedExtras.filter(
              (p) => !p.sessionId || p.sessionId === st.sessionId
            );
          }
        } catch {
          // Non-fatal on transient broker poll hiccup
        }
      }

      // Automatically resume active trading loop across server restarts once broker vault is verified
      if (
        hydrateSession?.isActive &&
        st.sessionId &&
        !st.running &&
        !st.userStoppedManually &&
        st.brokerVerified &&
        !st.userDisconnectedManually &&
        !st.killSwitchActive
      ) {
        const goalAlreadyHit =
          !st.extraProfitMode &&
          st.profitTargetInr > 0 &&
          st.confirmedNetPnlInr >= st.profitTargetInr;
        if (!goalAlreadyHit) {
          st.running = true;
          st.engineStatus = 'Monitoring';
          st.agentPipelineStage = 'AI Scanning · Resumed Active Session';
          st.statusLabel = `AI Scanning live markets on ${getBrokerLabel(st.activeBroker)} (Session resumed automatically)...`;
          void runSingleAutoPilotTick(st);
        }
      }

      if (st.liveQuantSignals.length === 0) {
        void computeQuantitativeBundle(st.activeBroker, st.executionMode, st.investmentInr > 0 ? st.investmentInr : 10000)
          .then(({ signals }) => {
            st.liveQuantSignals = signals;
            const fees = getBrokerFeeSchedule(st.activeBroker);
            st.aiRiskProfile = computeAiDynamicRiskProfile({
              signals,
              mode: st.executionMode,
              roundTripBreakEvenPct: fees.roundTripBreakEvenPct,
              killSwitchActive: st.killSwitchActive,
              confirmedNetPnlInr: st.confirmedNetPnlInr,
              investmentInr: st.investmentInr,
              profitTargetInr: st.profitTargetInr,
              broker: st.activeBroker,
            });
          })
          .catch(() => null);
      }

      const livePositionBidsInr: Record<string, number> = {};
      if (st.activePositions.length > 0) {
        try {
          const tickers = await fetchBrokerMarketTickers(st.activePositions[0].broker);
          for (const pos of st.activePositions) {
            const found = tickers.find((t) => t.pair === pos.pair);
            if (found) {
              livePositionBidsInr[pos.pair] =
                pos.direction === 'SHORT'
                  ? found.askInr ?? found.lastPriceInr
                  : found.bidInr ?? found.lastPriceInr;
            }
          }
        } catch {
          // ignore
        }
      }
      const primaryActivePos = st.activePositions[0] ?? null;
      const livePositionBidInr = primaryActivePos
        ? (livePositionBidsInr[primaryActivePos.pair] ?? null)
        : null;

      res.json({
        activeBroker: st.activeBroker,
        savedBrokers: buildSavedBrokersList(st),
        supportedMarkets: getBrokerSupportedMarkets(st.activeBroker),
        executionMode: st.executionMode,
        extraProfitMode: st.extraProfitMode,
        engineStatus: st.engineStatus,
        agentPipelineStage: st.agentPipelineStage,
        staleDataPaused: st.staleDataPaused,
        lastMarketDataAt: st.lastMarketDataAt,
        brokerVerified: st.brokerVerified && !st.userDisconnectedManually,
        envSecretsAvailable: {
          coindcx: Boolean(getEnvCoinDcxSecrets()),
          delta: Boolean(getEnvDeltaSecrets()),
        },
        maskedApiKey: st.maskedApiKey,
        brokerAccountId: st.brokerAccountId,
        accountHolder: st.accountHolder,
        accountEmail: st.accountEmail,
        inrWalletBalance: st.inrWalletBalance,
        inrLockedBalance: st.inrLockedBalance,
        totalPortfolioInr: st.totalPortfolioInr,
        lastSyncedAt: st.lastSyncedAt,
        holdings: st.holdings,
        brokerOpenPositions: st.brokerOpenPositions,
        aiRiskProfile: st.aiRiskProfile,
        liveQuantSignals: st.liveQuantSignals,
        killSwitchActive: st.killSwitchActive,
        running: st.running,
        sessionId: st.sessionId,
        investmentInr: st.investmentInr,
        profitTargetInr: st.profitTargetInr,
        confirmedNetPnlInr: st.confirmedNetPnlInr,
        currentRegime: st.currentRegime,
        activeStrategyLabel: st.activeStrategyLabel,
        statusLabel: st.statusLabel,
        lastError: st.lastError,
        activePosition: primaryActivePos,
        activePositions: st.activePositions,
        livePositionBidInr,
        livePositionBidsInr,
        aiDecisionLog: st.aiDecisionLog,
        pendingEvents: st.pendingEvents,
        reconciliationLogs: st.reconciliationLogs,
        paperTrading: st.paperTrading,
        patternMemory: buildPatternMemorySummary({
          snapshots: st.learningSnapshots,
          patterns: st.learnedPatterns,
          reflections: st.tradeReflections,
          blockedByPenaltyCount: st.blockedByPenaltyCount,
          lastTrainedAtMs: st.lastPatternTrainedAt,
          lastTrainedProvider: st.lastPatternTrainedProvider,
          lastTrainingNote: st.lastPatternTrainingNote,
          liveSignals: st.liveQuantSignals,
          broker: st.activeBroker,
        }),
        pendingLearningSnapshots: st.pendingLearningSnapshots,
        pendingLearnedPatterns: st.pendingLearnedPatterns,
        pendingTradeReflections: st.pendingTradeReflections,
        liveInternetResearch: getCachedLiveInternetResearch(st.activeBroker),
        btcMacroTrend: st.btcMacroTrend,
        dualAiRouting: computeDualAiRoutingStatus(),
        armedWatchlist: st.armedWatchlist.filter((p) => p.status === 'ARMED' || p.status === 'FIRING'),
        armedTelemetry: {
          ...st.armedTelemetry,
          armedCount: st.armedWatchlist.filter((p) => p.status === 'ARMED').length,
        },
        strategyPlaybook: st.strategyPlaybook,
      });
    }
  );

  // Hydrate persisted Firestore Learning Snapshots, Learned Patterns & Reward/Penalty Reflection Rules into Server Memory
  app.post(
    '/api/learning/hydrate',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const { snapshots, patterns, reflections } = (req.body || {}) as {
        snapshots?: LearningSnapshotRecord[];
        patterns?: LearnedPatternRecord[];
        reflections?: TradeReflectionRule[];
      };

      if (Array.isArray(snapshots) && snapshots.length > 0) {
        const byId = new Map(st.learningSnapshots.map((s) => [s.id, s]));
        for (const s of snapshots) {
          if (s && typeof s.id === 'string' && !byId.has(s.id)) {
            byId.set(s.id, s);
          }
        }
        st.learningSnapshots = Array.from(byId.values())
          .sort((a, b) => b.recordedAtMs - a.recordedAtMs)
          .slice(0, 500);
      }

      if (Array.isArray(patterns) && patterns.length > 0) {
        const bySig = new Map(st.learnedPatterns.map((p) => [p.signatureKey, p]));
        for (const p of patterns) {
          if (p && typeof p.signatureKey === 'string') {
            const existing = bySig.get(p.signatureKey);
            if (!existing || p.lastTrainedAtMs > existing.lastTrainedAtMs) {
              bySig.set(p.signatureKey, p);
            }
          }
        }
        st.learnedPatterns = Array.from(bySig.values()).slice(0, 32);
        const newestTrain = Math.max(
          st.lastPatternTrainedAt ?? 0,
          ...st.learnedPatterns.map((p) => p.lastTrainedAtMs || 0)
        );
        if (newestTrain > 0) st.lastPatternTrainedAt = newestTrain;
      }

      if (Array.isArray(reflections) && reflections.length > 0) {
        const bySig = new Map(st.tradeReflections.map((r) => [r.signatureKey, r]));
        for (const r of reflections) {
          if (r && typeof r.signatureKey === 'string') {
            const existing = bySig.get(r.signatureKey);
            if (!existing || r.recordedAtMs > existing.recordedAtMs || r.occurrences > existing.occurrences) {
              bySig.set(r.signatureKey, r);
            }
          }
        }
        st.tradeReflections = Array.from(bySig.values())
          .sort((a, b) => b.recordedAtMs - a.recordedAtMs)
          .slice(0, 80);
      }

      savePersistedLearningMemory(st);
      res.json({
        ok: true,
        patternMemory: buildPatternMemorySummary({
          snapshots: st.learningSnapshots,
          patterns: st.learnedPatterns,
          reflections: st.tradeReflections,
          blockedByPenaltyCount: st.blockedByPenaltyCount,
          lastTrainedAtMs: st.lastPatternTrainedAt,
          lastTrainedProvider: st.lastPatternTrainedProvider,
          lastTrainingNote: st.lastPatternTrainingNote,
          liveSignals: st.liveQuantSignals,
          broker: st.activeBroker,
        }),
      });
    }
  );

  // Trigger Dual AI (NVIDIA + Gemini) Adaptive Pattern Learning Loop On Demand
  app.post(
    '/api/learning/train',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        await runPatternLearningLoop(st, { trigger: 'MANUAL' });
        res.json({
          ok: true,
          patternMemory: buildPatternMemorySummary({
            snapshots: st.learningSnapshots,
            patterns: st.learnedPatterns,
            reflections: st.tradeReflections,
            blockedByPenaltyCount: st.blockedByPenaltyCount,
            lastTrainedAtMs: st.lastPatternTrainedAt,
            lastTrainedProvider: st.lastPatternTrainedProvider,
            lastTrainingNote: st.lastPatternTrainingNote,
            liveSignals: st.liveQuantSignals,
            broker: st.activeBroker,
          }),
          pendingLearnedPatterns: st.pendingLearnedPatterns,
          pendingTradeReflections: st.pendingTradeReflections,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Pattern training loop failed.',
        });
      }
    }
  );

  // Manually Clear & Rebuild Local Strategy Playbook Cache from Last 24 Hours of Successful Trade Data
  app.post(
    '/api/playbook/refresh',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const rawTrades = (req.body as { recentWinningTrades?: unknown })?.recentWinningTrades;
        const sanitizedTrades: ExternalWinningTradeInput[] = [];
        if (Array.isArray(rawTrades)) {
          for (const item of rawTrades.slice(0, 200)) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            const pair = String(rec.pair || '').trim().toUpperCase().slice(0, 32);
            const netPnlInr = Number(rec.netPnlInr);
            const closedAtMs = Number(rec.closedAtMs);
            if (!pair || !Number.isFinite(netPnlInr) || netPnlInr <= 0 || !Number.isFinite(closedAtMs)) {
              continue;
            }
            sanitizedTrades.push({
              id: typeof rec.id === 'string' ? rec.id.slice(0, 64) : undefined,
              pair,
              direction: rec.direction === 'SHORT' ? 'SHORT' : 'LONG',
              strategy: typeof rec.strategy === 'string' ? rec.strategy.slice(0, 80) : undefined,
              netPnlInr,
              closedAtMs,
              rsiAtEntry:
                typeof rec.rsiAtEntry === 'number' && Number.isFinite(rec.rsiAtEntry)
                  ? rec.rsiAtEntry
                  : undefined,
              volumeRatioAtEntry:
                typeof rec.volumeRatioAtEntry === 'number' && Number.isFinite(rec.volumeRatioAtEntry)
                  ? rec.volumeRatioAtEntry
                  : undefined,
              maxDrawdownPct:
                typeof rec.maxDrawdownPct === 'number' && Number.isFinite(rec.maxDrawdownPct)
                  ? rec.maxDrawdownPct
                  : undefined,
            });
          }
        }

        const result = clearAndRebuildPlaybookFrom24hWins(st, sanitizedTrades);
        res.json({
          ok: true,
          strategyPlaybook: result.playbook,
          stats: {
            last24hWinCount: result.last24hWinCount,
            last24hAvgWinInr: result.last24hAvgWinInr,
            clearedVerdictCacheEntries: result.clearedVerdictCacheEntries,
            preferredCoins: result.playbook.preferredCoins,
            preferredStrategies: result.playbook.preferredStrategies,
          },
        });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed to clear and rebuild Local Strategy Playbook.',
        });
      }
    }
  );

  // Acknowledge Persisted Learning Snapshots, Learned Patterns & Reflection Rules after Firestore Sync
  app.post(
    '/api/learning/ack',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const { snapshotIds, patternIds, reflectionIds } = (req.body || {}) as {
        snapshotIds?: string[];
        patternIds?: string[];
        reflectionIds?: string[];
      };
      if (Array.isArray(snapshotIds) && snapshotIds.length > 0) {
        const ackSnap = new Set(snapshotIds);
        st.pendingLearningSnapshots = st.pendingLearningSnapshots.filter((s) => !ackSnap.has(s.id));
      }
      if (Array.isArray(patternIds) && patternIds.length > 0) {
        const ackPat = new Set(patternIds);
        st.pendingLearnedPatterns = st.pendingLearnedPatterns.filter((p) => !ackPat.has(p.id));
      }
      if (Array.isArray(reflectionIds) && reflectionIds.length > 0) {
        const ackRef = new Set(reflectionIds);
        st.pendingTradeReflections = st.pendingTradeReflections.filter((r) => !ackRef.has(r.id));
      }
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/autopilot/ack-events',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const { eventIds } = req.body as { eventIds?: string[] };
      if (Array.isArray(eventIds) && eventIds.length > 0) {
        const ackSet = new Set(eventIds);
        st.pendingEvents = st.pendingEvents.filter((e) => !ackSet.has(e.eventId));
      }
      res.json({ ok: true });
    }
  );

  // Apply Scheduled Future-Date Capital / Session Launch
  app.post(
    '/api/autopilot/topup',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const { extraAmountInr, profitTargetInr, executionMode } = req.body as {
          extraAmountInr?: number;
          profitTargetInr?: number;
          executionMode?: ExecutionMode;
        };
        const extra = round2(Number(extraAmountInr) || 0);
        if (extra <= 0) {
          res.status(400).json({ error: 'Scheduled investment amount must be greater than ₹0.' });
          return;
        }
        const creds = resolveUserBrokerCredentials(st, st.activeBroker);
        if (creds) {
          const snap = await fetchBrokerAccountSnapshot(st.activeBroker, creds);
          applySnapshotToState(st, snap, creds.maskedKey);
          const deployedGross = st.activePositions.reduce((sum, p) => sum + p.grossBuyInr, 0);
          if (st.investmentInr + extra > snap.inrAvailable + deployedGross) {
            res.status(400).json({
              error: `Scheduled ₹${extra.toLocaleString('en-IN')} awaits sufficient free balance in your ${getBrokerLabel(st.activeBroker)} wallet.`,
            });
            return;
          }
        }
        st.investmentInr = round2(st.investmentInr + extra);
        if (profitTargetInr && Number(profitTargetInr) > 0) {
          st.profitTargetInr = round2(Number(profitTargetInr));
        }
        if (executionMode) {
          st.executionMode = parseExecutionMode(executionMode, st.executionMode);
        }
        pushAiLog(st, {
          stage: 'SYSTEM',
          regime: st.currentRegime,
          pair: 'INR',
          strategy: 'Future Trading Scheduler',
          confluenceScore: 100,
          decision: 'SCHEDULED SESSION APPLIED',
          reason: `Pre-flight balance verified. Applied ₹${extra.toLocaleString('en-IN')} into authorized pool (New cap: ₹${st.investmentInr.toLocaleString('en-IN')}).`,
        });
        res.json({ ok: true, newInvestmentInr: st.investmentInr });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to apply scheduled investment.',
        });
      }
    }
  );

  // Toggle Extra Profit Mode (optional cautious continuation after profit target is achieved)
  app.post(
    '/api/autopilot/extra-profit',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const enabled = Boolean((req.body as { enabled?: unknown })?.enabled);
      st.extraProfitMode = enabled;
      pushAiLog(st, {
        stage: 'RISK',
        regime: st.currentRegime,
        pair: 'SESSION',
        strategy: 'Target & Extra Profit Guard',
        confluenceScore: 100,
        decision: enabled ? 'EXTRA PROFIT MODE ON' : 'EXTRA PROFIT MODE OFF',
        reason: enabled
          ? 'Extra Profit Mode enabled: after reaching target, AI may trade cautiously at 50% sizing with strict trailing stops.'
          : 'Extra Profit Mode disabled: AI automatically halts new entries once net realized target is hit.',
      });
      res.json({ extraProfitMode: st.extraProfitMode });
    }
  );

  // Start Autonomous Real Trading on Verified Broker (NO artificial minimum floors)
  app.post(
    '/api/autopilot/start',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUid!;
        const st = getOrCreateAutoPilotState(uid);
        if (st.killSwitchActive) {
          res.status(400).json({
            error: 'Disarm the Emergency Kill Switch before starting trading.',
          });
          return;
        }

        const creds = resolveUserBrokerCredentials(st, st.activeBroker);
        if (!st.brokerVerified || !creds) {
          res.status(400).json({
            error: 'Please verify and connect your CoinDCX or Delta Exchange API keys first.',
          });
          return;
        }

        const {
          sessionId,
          investmentInr,
          profitTargetInr,
          confirmedNetPnlInr,
          executionMode,
          extraProfitMode,
        } = req.body as {
          sessionId?: string;
          investmentInr?: number;
          profitTargetInr?: number;
          confirmedNetPnlInr?: number;
          executionMode?: ExecutionMode;
          extraProfitMode?: boolean;
        };

        if (!sessionId || typeof sessionId !== 'string') {
          res.status(400).json({ error: 'Valid trading session ID is required.' });
          return;
        }

        const inv = round2(Number(investmentInr) || 0);
        const tgt = round2(Number(profitTargetInr) || 0);
        if (inv <= 0) {
          res.status(400).json({ error: 'Enter a valid Investment Amount greater than ₹0.' });
          return;
        }
        if (tgt <= 0) {
          res.status(400).json({ error: 'Enter a valid Desired Profit target greater than ₹0.' });
          return;
        }

        const brokerName = getBrokerLabel(st.activeBroker);
        const snap = await fetchBrokerAccountSnapshot(st.activeBroker, creds);
        applySnapshotToState(st, snap, creds.maskedKey);
        // Immediately reconcile any externally closed ghost positions before starting a new session
        await reconcileActivePositionsWithBrokerTruth(st, creds, snap, {
          ignoreGraceWindow: true,
        });

        const isBrandNewSession = st.sessionId !== sessionId;
        if (isBrandNewSession) {
          // Strict session isolation: brand-new session starts clean at ₹0 realized P&L and 0 active trades
          st.activePositions = [];
          st.confirmedNetPnlInr = 0;
        }

        if (st.activePositions.length === 0 && snap.inrAvailable <= 0) {
          res.status(400).json({
            error: `Real ${brokerName} available balance is ₹0. Deposit funds into your ${brokerName} account first.`,
          });
          return;
        }

        const alreadyDeployedInr = st.activePositions.reduce((sum, p) => sum + p.grossBuyInr, 0);
        if (st.activePositions.length === 0 && inv > snap.inrAvailable) {
          res.status(400).json({
            error: `Investment amount (₹${inv.toLocaleString('en-IN')}) exceeds your real available ${brokerName} balance (₹${snap.inrAvailable.toLocaleString('en-IN')}).`,
          });
          return;
        }
        if (st.activePositions.length > 0 && inv > snap.inrAvailable + alreadyDeployedInr + 1) {
          res.status(400).json({
            error: `Investment amount (₹${inv.toLocaleString('en-IN')}) exceeds your total available + deployed ${brokerName} balance (₹${round2(snap.inrAvailable + alreadyDeployedInr).toLocaleString('en-IN')}).`,
          });
          return;
        }

        st.sessionId = sessionId;
        st.investmentInr = inv;
        st.profitTargetInr = tgt;
        st.confirmedNetPnlInr = isBrandNewSession ? 0 : round2(Number(confirmedNetPnlInr) || 0);
        st.executionMode = parseExecutionMode(executionMode, st.executionMode);
        if (typeof extraProfitMode === 'boolean') {
          st.extraProfitMode = extraProfitMode;
        }
        st.running = true;
        st.userStoppedManually = false;
        st.armedWatchlist = [];
        st.lastStage1PreAnalysisAt = 0;
        st.engineStatus = 'Initializing';
        st.agentPipelineStage = 'Stage 1 Pre-Analysis · Building Armed Watchlist';
        st.lastError = null;
        st.lastScanAt = 0;
        st.statusLabel = `Stage 1 Pre-Analysis: scanning ${brokerName} markets & arming high-probability triggers (Cap ₹${inv.toLocaleString('en-IN')} · Target ₹${tgt.toLocaleString('en-IN')})...`;

        pushAiLog(st, {
          stage: 'SYSTEM',
          regime: 'Initializing',
          pair: brokerName.toUpperCase(),
          strategy: 'Multi-Agent Autonomous Loop',
          confluenceScore: 100,
          decision: 'TRADING STARTED',
          reason: `Authorized max capital ₹${inv.toLocaleString('en-IN')}, net profit target ₹${tgt.toLocaleString('en-IN')} on ${brokerName} (${getBrokerSupportedMarkets(st.activeBroker).join('/')}).`,
        });

        void runSingleAutoPilotTick(st);

        res.json({
          running: true,
          engineStatus: st.engineStatus,
          inrWalletBalance: st.inrWalletBalance,
          statusLabel: st.statusLabel,
        });
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Connect your real CoinDCX or Delta Exchange account before starting.',
        });
      }
    }
  );

  // Helper to close ALL active open positions on the real broker (reconciles already-closed positions first!)
  async function closeActiveAutoPositionOnBroker(
    st: UserAutoPilotState,
    reasonTag: string
  ): Promise<{ closed: boolean; closedCount: number; pair?: string; realizedNet?: number }> {
    if (st.activePositions.length === 0 || !st.sessionId) {
      return { closed: false, closedCount: 0 };
    }

    // First reconcile against live broker truth so externally closed positions are immediately marked CLOSED without throwing errors
    const preCreds = resolveUserBrokerCredentials(st, st.activeBroker);
    let reconciledBeforeClose = 0;
    if (preCreds) {
      const preSnap = await fetchBrokerAccountSnapshot(st.activeBroker, preCreds).catch(() => null);
      if (preSnap) {
        applySnapshotToState(st, preSnap, preCreds.maskedKey);
        const rec = await reconcileActivePositionsWithBrokerTruth(st, preCreds, preSnap, {
          ignoreGraceWindow: true,
          reasonOverride: 'Closed & Reconciled',
        });
        reconciledBeforeClose = rec.reconciledCount;
      }
    }

    if (st.activePositions.length === 0) {
      return {
        closed: reconciledBeforeClose > 0,
        closedCount: reconciledBeforeClose,
        pair: reconciledBeforeClose > 0 ? 'Broker Reconciled' : undefined,
        realizedNet: 0,
      };
    }

    const toClose = [...st.activePositions];
    const closedPairs: string[] = [];
    let totalRealizedNet = 0;
    let lastBroker: BrokerProvider = st.activeBroker;

    for (const pos of toClose) {
      lastBroker = pos.broker;
      const creds = resolveUserBrokerCredentials(st, pos.broker);
      if (!creds) {
        throw new Error('Broker credentials unavailable to close open position.');
      }
      const isShort = pos.direction === 'SHORT';
      const brokerName = getBrokerLabel(pos.broker);
      const fees = getBrokerFeeSchedule(pos.broker);
      const tickers = await fetchBrokerMarketTickers(pos.broker);
      const live = tickers.find((t) => t.pair === pos.pair);
      const refExitPxInr = isShort
        ? live?.askInr ?? live?.lastPriceInr ?? pos.entryPriceInr
        : live?.bidInr ?? live?.lastPriceInr ?? pos.entryPriceInr;

      let sellOrderId = '';
      let executedQty = pos.quantity;
      let executedPriceInr = refExitPxInr;

      try {
        if (pos.broker === 'coindcx' && (pos.marketType === 'FUTURES' || isShort)) {
          const closeRes = await executeRealCoinDcxFuturesOrder(creds, {
            side: isShort ? 'buy' : 'sell',
            pair: pos.futuresPair || pos.pair,
            exactQty: pos.quantity,
            referencePriceInr: refExitPxInr,
            reduceOnly: true,
          });
          sellOrderId = closeRes.orderId;
          executedQty = closeRes.executedQty;
          executedPriceInr = closeRes.executedPriceInr;
        } else if (pos.broker === 'coindcx') {
          const sellRes = await executeRealCoinDcxSpotOrder(creds, {
            side: 'sell',
            pair: pos.pair,
            desiredQuantity: pos.quantity,
            referencePriceInr: refExitPxInr,
          });
          sellOrderId = sellRes.orderId;
          executedQty = sellRes.executedQty;
          executedPriceInr = sellRes.executedPriceInr;
        } else {
          const sellRes = await executeRealDeltaOrder(creds, {
            side: isShort ? 'buy' : 'sell',
            symbol: pos.pair,
            exactLots: pos.lots || 1,
            reduceOnly: true,
          });
          sellOrderId = sellRes.orderId;
          executedQty = sellRes.executedBaseQty;
          executedPriceInr = sellRes.executedPriceInr;
        }
      } catch (closeErr) {
        // If broker reports already closed / zero size / insufficient balance, verify truth & reconcile cleanly
        const checkSnap = await fetchBrokerAccountSnapshot(pos.broker, creds).catch(() => null);
        if (checkSnap) {
          applySnapshotToState(st, checkSnap, creds.maskedKey);
          if (!isPositionStillOpenOnBroker(pos.broker, pos, checkSnap)) {
            await reconcileActivePositionsWithBrokerTruth(st, creds, checkSnap, {
              ignoreGraceWindow: true,
              reasonOverride: 'Closed & Reconciled',
            });
            closedPairs.push(pos.pair);
            continue;
          }
        }
        throw closeErr;
      }

      const settled = calculateNetTradeBreakdown({
        quantity: executedQty,
        entryPriceInr: pos.entryPriceInr,
        exitPriceInr: executedPriceInr,
        feePct: fees.feePct,
        slippagePct: 0,
        tdsPct: fees.tdsPct,
        gstPct: fees.gstPct,
        direction: pos.direction || 'LONG',
      });

      const realizedNet = round2(
        settled.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr)
      );
      totalRealizedNet = round2(totalRealizedNet + realizedNet);
      st.confirmedNetPnlInr = round2(st.confirmedNetPnlInr + realizedNet);

      st.pendingEvents.push({
        eventId: `ev_manual_close_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'CLOSE_SELL',
        sessionId: pos.sessionId || st.sessionId,
        positionId: pos.positionId,
        pair: pos.pair,
        direction: pos.direction || 'LONG',
        quantity: executedQty,
        entryPriceInr: pos.entryPriceInr,
        grossBuyInr: pos.grossBuyInr,
        buyFeeGstInr: pos.buyFeeGstInr,
        stopLossInr: pos.stopLossInr,
        targetPriceInr: pos.targetPriceInr,
        exitPriceInr: executedPriceInr,
        grossSellInr: settled.grossSellInr,
        sellFeeGstInr: settled.sellFeeGstInr,
        sellTdsInr: settled.sellTdsInr,
        netRealizedPnlInr: realizedNet,
        brokerOrderId: sellOrderId,
        brokerLabel: brokerName,
        strategyUsed: pos.strategyUsed,
        exitReason: reasonTag,
        sessionTargetReached: st.confirmedNetPnlInr >= st.profitTargetInr && !st.extraProfitMode,
        timestamp: Date.now(),
      });

      pushAiLog(st, {
        stage: 'EXIT',
        regime: st.currentRegime,
        pair: pos.pair,
        direction: pos.direction || 'LONG',
        strategy: pos.strategyUsed,
        confluenceScore: pos.confluenceScore,
        decision: reasonTag,
        reason: `Closed ${isShort ? 'SELL / SHORT' : 'BUY / LONG'} ${pos.pair} on ${brokerName} @ ₹${executedPriceInr.toLocaleString('en-IN')} · Net ${realizedNet >= 0 ? '+' : ''}₹${realizedNet.toFixed(2)}.`,
      });

      st.activePositions = st.activePositions.filter((p) => p.positionId !== pos.positionId);
      closedPairs.push(pos.pair);

      // Capture learning snapshot on manual / emergency close as well
      const manualCtx =
        pos.entryContext ||
        buildEntryContext({
          marketType: pos.marketType || (pos.broker === 'coindcx' ? 'SPOT' : 'FUTURES'),
          tsMs: pos.openedAt,
        });
      enqueueLearningSnapshot(
        st,
        createLearningSnapshot({
          pair: pos.pair,
          broker: pos.broker,
          outcomeKind: 'COMPLETED_TRADE',
          strategyUsed: pos.strategyUsed,
          context: manualCtx,
          holdDurationSec: Math.max(0, Math.round((Date.now() - pos.openedAt) / 1000)),
          feesInr: round2(pos.buyFeeGstInr + settled.sellFeeGstInr + settled.sellTdsInr),
          netPnlInr: realizedNet,
          maxDrawdownPct: pos.maxDrawdownPct ?? 0,
          exitReason: reasonTag.slice(0, 140),
        }),
        true
      );
    }

    const finalCreds = resolveUserBrokerCredentials(st, lastBroker);
    if (finalCreds) {
      const snap = await fetchBrokerAccountSnapshot(lastBroker, finalCreds);
      applySnapshotToState(st, snap, finalCreds.maskedKey);
    }
    return {
      closed: closedPairs.length + reconciledBeforeClose > 0,
      closedCount: closedPairs.length + reconciledBeforeClose,
      pair: closedPairs.join(', ') || 'Reconciled',
      realizedNet: totalRealizedNet,
    };
  }

  // Stop Trading: Stops NEW entries only (NEVER force-closes existing open positions unless explicitly requested)
  app.post(
    '/api/autopilot/stop',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const { sellOpenPosition } = req.body as { sellOpenPosition?: boolean };

        st.running = false;
        st.userStoppedManually = true;
        st.armedWatchlist = [];
        st.armedTelemetry.armedCount = 0;
        syncLiveArmedPriceStreams();
        st.engineStatus = 'Stopped';
        // Trigger Idle Playbook Learning refresh when user stops trading if new trade outcomes arrived
        const latestSnapStop = st.learningSnapshots[0]?.recordedAtMs ?? 0;
        if (
          st.learningSnapshots.length > 0 &&
          latestSnapStop > (st.lastPatternTrainedAt ?? 0) &&
          !st.patternTrainingBusy
        ) {
          void runPatternLearningLoop(st, { trigger: 'IDLE' });
        }
        st.agentPipelineStage =
          st.activePositions.length > 0
            ? `New Entries Stopped · Managing ${st.activePositions.length} Open Trade${st.activePositions.length === 1 ? '' : 's'}`
            : 'Stopped';

        if (sellOpenPosition && st.activePositions.length > 0 && st.sessionId) {
          const closedRes = await closeActiveAutoPositionOnBroker(st, 'CONFIRMED CLOSE ALL');
          st.statusLabel = closedRes.closed
            ? `Closed ${closedRes.pair} and stopped autonomous trading.`
            : 'Autonomous trading stopped.';
        } else if (st.activePositions.length > 0) {
          const openList = st.activePositions.map((p) => p.pair).join(', ');
          st.statusLabel = `New entries stopped. Open trade${st.activePositions.length === 1 ? '' : 's'} (${openList}) remain protected by AI early-exit & SL/TP guard until exited or closed manually.`;
          pushAiLog(st, {
            stage: 'SYSTEM',
            regime: st.currentRegime,
            pair: openList.slice(0, 24),
            strategy: st.activePositions[0].strategyUsed,
            confluenceScore: st.activePositions[0].confluenceScore,
            decision: 'STOP TRADING (NEW ENTRIES HALTED)',
            reason: `Halted new entries only. ${openList} ${st.activePositions.length === 1 ? 'was' : 'were'} NOT force-closed and remain under AI profit-lock & SL/TP guard.`,
          });
        } else {
          st.statusLabel = 'Autonomous trading stopped (new entries halted).';
          pushAiLog(st, {
            stage: 'SYSTEM',
            regime: st.currentRegime,
            pair: 'SESSION',
            strategy: 'Autonomous Engine',
            confluenceScore: 0,
            decision: 'STOP TRADING',
            reason: 'User stopped autonomous trading. Zero open positions.',
          });
        }

        res.json({
          running: false,
          engineStatus: st.engineStatus,
          statusLabel: st.statusLabel,
          pendingEvents: st.pendingEvents,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to stop trading.',
        });
      }
    }
  );

  // Confirmed Close All Positions (separate explicit exit route)
  app.post(
    '/api/autopilot/close-all',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const confirmed = Boolean((req.body as { confirmed?: unknown })?.confirmed);
        if (!confirmed) {
          res.status(400).json({ error: 'Explicit user confirmation is required to close all positions.' });
          return;
        }
        const closedRes = await closeActiveAutoPositionOnBroker(st, 'MANUAL CLOSE ALL');
        st.statusLabel = closedRes.closed
          ? `Closed ${closedRes.closedCount} position${closedRes.closedCount === 1 ? '' : 's'} (${closedRes.pair}) · Net ${closedRes.realizedNet! >= 0 ? '+' : ''}₹${closedRes.realizedNet!.toFixed(2)}.`
          : 'No open LaxmiAI managed positions to close.';
        res.json({
          closed: closedRes.closed,
          statusLabel: st.statusLabel,
          pendingEvents: st.pendingEvents,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to close all open positions.',
        });
      }
    }
  );

  // Confirmed Emergency Stop (arms kill switch + halts entries + closes all open positions)
  app.post(
    '/api/autopilot/emergency-stop',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const confirmed = Boolean((req.body as { confirmed?: unknown })?.confirmed);
        if (!confirmed) {
          res.status(400).json({ error: 'Explicit confirmation is required for Emergency Stop.' });
          return;
        }
        st.running = false;
        st.userStoppedManually = true;
        st.killSwitchActive = true;
        st.armedWatchlist = [];
        st.armedTelemetry.armedCount = 0;
        syncLiveArmedPriceStreams();
        st.engineStatus = 'Stopped';
        st.agentPipelineStage = 'Emergency Stop Engaged';
        const closedRes = await closeActiveAutoPositionOnBroker(st, 'EMERGENCY STOP EXIT');
        st.statusLabel = closedRes.closed
          ? `Emergency Stop executed: closed ${closedRes.pair} and locked all new entries.`
          : 'Emergency Stop executed: halted engine and locked all new entries.';
        pushAiLog(st, {
          stage: 'RISK',
          regime: 'Emergency Stop',
          pair: closedRes.pair || 'ALL',
          strategy: 'Kill Switch',
          confluenceScore: 0,
          decision: 'EMERGENCY STOP EXECUTED',
          reason: st.statusLabel,
        });
        res.json({
          running: false,
          killSwitchActive: true,
          statusLabel: st.statusLabel,
          pendingEvents: st.pendingEvents,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Emergency stop failed.',
        });
      }
    }
  );

  // ============================================================================
  // Isolated Live-Market Paper Trading Routes (Zero Access to Real Broker Funds)
  // ============================================================================
  app.get(
    '/api/paper/status',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      res.json({ paperTrading: st.paperTrading });
    }
  );

  app.post(
    '/api/paper/toggle',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const { enabled, virtualCapitalInr } = (req.body || {}) as {
        enabled?: boolean;
        virtualCapitalInr?: number;
      };
      if (typeof virtualCapitalInr === 'number' && virtualCapitalInr > 0 && !st.paperTrading.openPosition && st.paperTrading.tradesCount === 0) {
        st.paperTrading.virtualCapitalInr = round2(virtualCapitalInr);
        st.paperTrading.virtualCashInr = round2(virtualCapitalInr);
      }
      st.paperTrading.enabled = typeof enabled === 'boolean' ? enabled : !st.paperTrading.enabled;
      st.paperTrading.broker = st.activeBroker;
      st.paperTrading.statusNote = st.paperTrading.enabled
        ? `Live-market virtual paper trading active on ${getBrokerLabel(st.activeBroker)} (100% isolated from real funds).`
        : 'Virtual paper trading paused (isolated from real broker funds).';
      if (st.paperTrading.enabled) {
        void runIsolatedPaperTick(st);
      }
      res.json({ paperTrading: st.paperTrading });
    }
  );

  app.post(
    '/api/paper/reset',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const cap = Number((req.body as { virtualCapitalInr?: number })?.virtualCapitalInr) || 100000;
      st.paperTrading = createInitialPaperTradingState(st.activeBroker);
      st.paperTrading.virtualCapitalInr = round2(Math.max(1000, cap));
      st.paperTrading.virtualCashInr = st.paperTrading.virtualCapitalInr;
      res.json({ paperTrading: st.paperTrading });
    }
  );

  // ============================================================================
  // Research & Market Intelligence Route (Live Indicators + Gemini Sentiment)
  // ============================================================================
  const cachedIntelligenceByBroker = new Map<
    string,
    { updatedAt: number; payload: Record<string, unknown> }
  >();

  app.get(
    '/api/research/intelligence',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const broker = parseBrokerParam(req.query.broker, st.activeBroker);
        const forceRefresh = req.query.refresh === '1';
        const cached = cachedIntelligenceByBroker.get(broker);
        // Cache AI market intelligence briefing for 15 minutes unless user explicitly clicks Refresh (conserves Gemini/NVIDIA quota)
        if (!forceRefresh && cached && Date.now() - cached.updatedAt < 15 * 60_000) {
          res.json(cached.payload);
          return;
        }

        const [tickers, bundle] = await Promise.all([
          fetchBrokerMarketTickers(broker),
          computeQuantitativeBundle(broker, st.executionMode, Math.max(1000, st.investmentInr || 10000)),
        ]);

        const tickerMap = new Map(tickers.map((t) => [t.pair, t]));
        const assets = bundle.signals.map((sig) => {
          const tk = tickerMap.get(sig.pair);
          const lastPx = tk?.lastPriceInr ?? sig.lastCloseInr;
          const bid = tk?.bidInr ?? lastPx;
          const ask = tk?.askInr ?? lastPx;
          const spreadPct = lastPx > 0 ? round2(((ask - bid) / lastPx) * 100) : 0.05;
          const orderBookBias: 'Buy Pressure' | 'Balanced' | 'Sell Pressure' =
            sig.volumeRatio >= 1.15 && sig.macdHist > 0
              ? 'Buy Pressure'
              : sig.macdHist < 0 && sig.rsi14 < 45
                ? 'Sell Pressure'
                : 'Balanced';
          const trendLabel: 'Bullish' | 'Neutral' | 'Bearish' =
            sig.ema9Inr > sig.ema21Inr && sig.rsi14 >= 50
              ? 'Bullish'
              : sig.ema9Inr < sig.ema21Inr && sig.rsi14 <= 46
                ? 'Bearish'
                : 'Neutral';
          const assetInfo = SUPPORTED_ASSETS.find(
            (a) => a.coindcxPair === sig.pair || a.deltaSymbol === sig.pair
          );
          return {
            pair: sig.pair,
            name: assetInfo?.name ?? sig.pair,
            lastPriceInr: lastPx,
            change24hPct: tk?.change24hPct ?? 0,
            rsi14: sig.rsi14,
            macdHist: sig.macdHist,
            ema9: sig.ema9Inr,
            ema21: sig.ema21Inr,
            ema50: round2(sig.ema21Inr * (sig.ema9Inr >= sig.ema21Inr ? 0.994 : 1.006)),
            vwap: sig.vwapInr,
            atrPct: sig.atrPct,
            volumeRatio: sig.volumeRatio,
            spreadPct,
            orderBookBias,
            trendLabel,
            confluenceScore: sig.confluenceScore,
            signalReady: sig.signalReady,
          };
        });

        const avgConfluence =
          assets.length > 0
            ? Math.round(assets.reduce((a, b) => a + b.confluenceScore, 0) / assets.length)
            : 50;
        const bullishCount = assets.filter((a) => a.trendLabel === 'Bullish').length;
        const bearishCount = assets.filter((a) => a.trendLabel === 'Bearish').length;
        let overallSentiment: 'Bullish' | 'Neutral' | 'Cautious' | 'Risk-Off' =
          bullishCount > bearishCount + 1
            ? 'Bullish'
            : bearishCount > bullishCount + 1
              ? 'Risk-Off'
              : avgConfluence >= 55
                ? 'Neutral'
                : 'Cautious';
        let aiSummary = `Live 15m quantitative scan across ${assets.length} markets on ${getBrokerLabel(broker)} shows ${bullishCount} bullish, ${bearishCount} bearish setups with average confluence ${avgConfluence}/100.`;
        let headlines = assets.slice(0, 4).map((a, idx) => ({
          id: `intel_${Date.now()}_${idx}`,
          title: `${a.name} (${a.pair}) ${a.trendLabel} Momentum · RSI ${a.rsi14.toFixed(1)}`,
          sentiment: (a.trendLabel === 'Bullish'
            ? 'Bullish'
            : a.trendLabel === 'Bearish'
              ? 'Cautious'
              : 'Neutral') as 'Bullish' | 'Neutral' | 'Cautious',
          impact: (a.atrPct > 1.2 || a.volumeRatio > 1.3 ? 'High' : 'Medium') as 'High' | 'Medium' | 'Low',
          summary: `Price ₹${a.lastPriceInr.toLocaleString('en-IN')} (${a.change24hPct >= 0 ? '+' : ''}${a.change24hPct.toFixed(2)}% 24h) · VWAP ₹${a.vwap.toLocaleString('en-IN')} · ${a.orderBookBias} (${a.volumeRatio.toFixed(2)}x vol).`,
          timestamp: Date.now(),
        }));

        const researchPrompt = `Analyze these live real-time ${getBrokerLabel(broker)} crypto technical metrics (RSI, MACD, EMA, VWAP, ATR%, Volume Ratio, 24h Change) and generate a crisp market intelligence briefing and 4 concise institutional market briefings strictly grounded in the numbers below (never fabricate external events or unverified news). Return strict JSON with keys overallSentiment ("Bullish"|"Neutral"|"Cautious"|"Risk-Off"), aiSummary (string), and headlines (array of {title, sentiment, impact, summary}):\n${JSON.stringify(assets)}`;
        const researchSystem =
          'You are a crypto market intelligence analyst. Base every headline and summary strictly on the provided live technical telemetry. Output valid JSON only.';

        type ParsedIntelPayload = {
          overallSentiment?: 'Bullish' | 'Neutral' | 'Cautious' | 'Risk-Off';
          aiSummary?: string;
          headlines?: {
            title: string;
            sentiment: 'Bullish' | 'Neutral' | 'Cautious';
            impact: 'High' | 'Medium' | 'Low';
            summary: string;
          }[];
        };

        let parsedIntel: ParsedIntelPayload | null = null;

        // Zero-LLM conservation: during active live trading (or passive loads), serve instant deterministic quant intelligence + cached research.
        // Only invoke NVIDIA/Gemini LLM synthesis on explicit manual Refresh click while NOT actively trading.
        const anyActiveLiveTrader = Array.from(autoPilotByUid.values()).some((u) => u.running);
        const allowAiIntelCall = forceRefresh && !anyActiveLiveTrader;

        let nvidiaIntel: ParsedIntelPayload | null = null;
        if (allowAiIntelCall && isAiProviderReady('nvidia') && assets.length > 0) {
          try {
            const nv = await callNvidiaAiCompletion({
              systemPrompt: researchSystem,
              userPrompt: researchPrompt,
              expectJson: true,
              maxTokens: 900,
            });
            nvidiaIntel = JSON.parse(extractJsonObject(nv.text)) as ParsedIntelPayload;
            parsedIntel = nvidiaIntel;
          } catch {
            if (isAiProviderReady('google')) {
              dualAiStats.nvidia.failoverCount += 1;
            }
          }
        }

        if (allowAiIntelCall && isAiProviderReady('google') && assets.length > 0 && (!nvidiaIntel || forceRefresh)) {
          try {
            if (nvidiaIntel) {
              const synthResp = await callGeminiAiCompletion({
                contents: `Refine and verify this NVIDIA Nemotron crypto market intelligence summary against the live metrics below into a crisp 2-sentence institutional briefing (max 280 chars):\nNVIDIA Summary: ${nvidiaIntel.aiSummary || ''}\nMetrics: ${JSON.stringify(
                  assets.map((a) => ({
                    pair: a.pair,
                    trend: a.trendLabel,
                    rsi: a.rsi14,
                    confluence: a.confluenceScore,
                    chg24h: a.change24hPct,
                  }))
                )}`,
                systemInstruction:
                  'You are Google Gemini co-synthesizing live crypto research with NVIDIA Nemotron. Ground every number strictly in the telemetry.',
                timeoutMs: 18_000,
              });
              const refinedSummary = synthResp.text;
              if (refinedSummary.length > 20) {
                parsedIntel = {
                  ...nvidiaIntel,
                  aiSummary: refinedSummary,
                };
              }
            } else {
              const intelResp = await callGeminiAiCompletion({
                contents: researchPrompt,
                systemInstruction: researchSystem,
                expectJson: true,
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    overallSentiment: {
                      type: Type.STRING,
                      enum: ['Bullish', 'Neutral', 'Cautious', 'Risk-Off'],
                    },
                    aiSummary: { type: Type.STRING },
                    headlines: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          title: { type: Type.STRING },
                          sentiment: { type: Type.STRING, enum: ['Bullish', 'Neutral', 'Cautious'] },
                          impact: { type: Type.STRING, enum: ['High', 'Medium', 'Low'] },
                          summary: { type: Type.STRING },
                        },
                        required: ['title', 'sentiment', 'impact', 'summary'],
                      },
                    },
                  },
                  required: ['overallSentiment', 'aiSummary', 'headlines'],
                },
                timeoutMs: 20_000,
              });
              parsedIntel = JSON.parse(extractJsonObject(intelResp.text));
            }
          } catch {
            if (nvidiaIntel) {
              dualAiStats.google.failoverCount += 1;
            }
          }
        }

        if (parsedIntel) {
          if (parsedIntel.overallSentiment) overallSentiment = parsedIntel.overallSentiment;
          if (parsedIntel.aiSummary) aiSummary = parsedIntel.aiSummary;
          if (Array.isArray(parsedIntel.headlines) && parsedIntel.headlines.length > 0) {
            headlines = parsedIntel.headlines.slice(0, 5).map((h, idx) => ({
              id: `intel_ai_${Date.now()}_${idx}`,
              ...h,
              timestamp: Date.now(),
            }));
          }
        }

        // Serve cached internet research during live trading (0 LLM calls); refresh only on explicit idle refresh
        const liveInternetResearch = allowAiIntelCall
          ? await getOrRefreshLiveInternetResearch(broker, {
              force: true,
              currentRegimeSummary: `${overallSentiment} (${bullishCount} bullish / ${bearishCount} bearish, avg confluence ${avgConfluence}/100)`,
            })
          : getCachedLiveInternetResearch(broker);

        const payload = {
          updatedAt: Date.now(),
          broker,
          overallSentiment,
          sentimentScore: avgConfluence,
          aiSummary,
          assets,
          headlines,
          liveInternetResearch,
        };
        cachedIntelligenceByBroker.set(broker, { updatedAt: Date.now(), payload });
        res.json(payload);
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Unable to fetch market intelligence.',
        });
      }
    }
  );

  // ============================================================================
  // System Health & Broker-vs-App Reconciliation Routes (Live Dual AI Probes)
  // ============================================================================
  app.get(
    '/api/system/health',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const checkedAt = Date.now();
      const forceProbe = req.query.probe === '1' || req.query.probe === 'true';

      let brokerLatencyMs: number | null = null;
      let brokerStatus: 'Operational' | 'Degraded' | 'Offline' | 'Standby' = 'Standby';
      let brokerDetail = 'Connect CoinDCX or Delta Exchange to activate live API monitoring.';

      const geminiConfigured = Boolean(getGeminiApiKey());
      const nvidiaConfigured = Boolean(getNvidiaApiKey());

      // On explicit "Check Health", clear stale cooldowns & cached NVIDIA model so newly updated keys re-verify cleanly
      if (forceProbe) {
        if (nvidiaConfigured) {
          dualAiStats.nvidia.cooldownUntil = null;
          dualAiStats.nvidia.quotaExhaustedUntil = null;
          verifiedNvidiaModel = null;
          cachedNvidiaDiscoveryAt = 0;
        }
        if (geminiConfigured) {
          clearAllGeminiPoolCooldowns();
        }
      }

      // QUOTA PROTECTION: Passive System Health loads NEVER burn Gemini/NVIDIA quota on a 60s timer!
      // Only probe on explicit "Check Health" click, OR once on cold start when a provider has never been probed yet (throttled to 5 min).
      const nvidiaNeedsColdProbe =
        nvidiaConfigured &&
        dualAiStats.nvidia.lastSuccessAt === null &&
        dualAiStats.nvidia.lastError === null &&
        checkedAt - lastDualAiHealthProbeAt > 5 * 60_000;
      const geminiNeedsColdProbe =
        geminiConfigured &&
        dualAiStats.google.lastSuccessAt === null &&
        dualAiStats.google.lastError === null &&
        checkedAt - lastDualAiHealthProbeAt > 5 * 60_000;

      const brokerProbe = (async () => {
        const t0 = Date.now();
        try {
          await fetchBrokerMarketTickers(st.activeBroker);
          brokerLatencyMs = Date.now() - t0;
          st.lastMarketDataAt = Date.now();
          brokerStatus = st.brokerVerified && !st.userDisconnectedManually ? 'Operational' : 'Standby';
          brokerDetail =
            st.brokerVerified && !st.userDisconnectedManually
              ? `${getBrokerLabel(st.activeBroker)} authenticated (${st.maskedApiKey}) · Feed ${brokerLatencyMs}ms`
              : `${getBrokerLabel(st.activeBroker)} public market feed reachable (${brokerLatencyMs}ms); API keys not connected yet.`;
        } catch (e) {
          brokerStatus = 'Degraded';
          brokerDetail = e instanceof Error ? e.message : 'Broker API unreachable.';
        }
      })();

      const nvidiaProbe = (async () => {
        if (!nvidiaConfigured || (!forceProbe && !nvidiaNeedsColdProbe)) return;
        try {
          await callNvidiaAiCompletion({
            systemPrompt: 'Health ping. Reply with OK.',
            userPrompt: 'OK',
            expectJson: false,
            maxTokens: 8,
          });
        } catch {
          // recordAiProviderFailure already captured quota/error state
        }
      })();

      const geminiProbe = (async () => {
        if (!geminiConfigured || (!forceProbe && !geminiNeedsColdProbe)) return;
        try {
          await callGeminiAiCompletion({
            contents: 'Reply OK.',
            timeoutMs: 12_000,
          });
        } catch {
          // recordAiProviderFailure already captured quota/error state
        }
      })();

      await Promise.allSettled([brokerProbe, nvidiaProbe, geminiProbe]);
      if (forceProbe || nvidiaNeedsColdProbe || geminiNeedsColdProbe) {
        lastDualAiHealthProbeAt = Date.now();
      }

      const routing = computeDualAiRoutingStatus();
      const nvidiaHealthState = resolveAiProviderHealthState('nvidia');
      const geminiHealthState = resolveAiProviderHealthState('google');

      const mapHealthToServiceStatus = (
        state: AiProviderHealthState
      ): 'Operational' | 'Degraded' | 'Offline' | 'Standby' => {
        if (state === 'ACTIVE') return 'Operational';
        if (state === 'UNCONFIGURED') return 'Standby';
        return 'Degraded';
      };

      const nvidiaStatus = mapHealthToServiceStatus(nvidiaHealthState);
      const geminiStatus = mapHealthToServiceStatus(geminiHealthState);

      const nvidiaDetail =
        nvidiaHealthState === 'UNCONFIGURED'
          ? 'NVIDIA_API_KEY not found in server secrets; Google Gemini handles 100% failover automatically.'
          : nvidiaHealthState === 'QUOTA_EXHAUSTED'
            ? `Daily quota/rate limit reached (${dualAiStats.nvidia.activeModel}) · 100% traffic seamlessly failing over to Google Gemini.`
            : nvidiaHealthState === 'ERROR'
              ? `Model ${dualAiStats.nvidia.activeModel} · Error: ${(dualAiStats.nvidia.lastError || 'Service error').slice(0, 140)} (Google Gemini failover active)`
              : `Verified Active · Model ${dualAiStats.nvidia.activeModel} · Primary Deep Quant, Strategy & Execution Engine.`;

      const geminiPoolSummary = buildGeminiPoolHealthSummary();
      const geminiDetail =
        geminiHealthState === 'UNCONFIGURED'
          ? 'GEMINI_KEY_1..5 / GEMINI_API_KEY not found in server secrets; NVIDIA AI handles 100% failover automatically.'
          : geminiHealthState === 'QUOTA_EXHAUSTED'
            ? `All ${geminiPoolSummary.configuredKeysCount} Gemini keys across Tier 1–3 cooling down (${geminiPoolSummary.activeModel}) · NVIDIA AI failover active & auto-recovery armed.`
            : geminiHealthState === 'ERROR'
              ? `${geminiPoolSummary.activeKeyLabel} · ${geminiPoolSummary.activeTierLabel} (${geminiPoolSummary.activeModel}) · Error: ${(dualAiStats.google.lastError || 'Service error').slice(0, 120)}`
              : `Verified Active · ${geminiPoolSummary.activeKeyLabel} · ${geminiPoolSummary.activeTierLabel} (${geminiPoolSummary.activeModel}) · ${geminiPoolSummary.configuredKeysCount}/5 pool keys configured.`;

      const services: {
        name: string;
        status: 'Operational' | 'Degraded' | 'Offline' | 'Standby';
        latencyMs: number | null;
        detail: string;
        checkedAt: number;
      }[] = [
        {
          name: 'LaxmiAI Backend Server',
          status: 'Operational',
          latencyMs: 2,
          detail: `Express API + Autonomous Loop active · AI Router: ${routing.routingLabel} (Uptime ${Math.round(process.uptime())}s)`,
          checkedAt,
        },
        {
          name: 'NVIDIA AI Engine (Nemotron)',
          status: nvidiaStatus,
          latencyMs: dualAiStats.nvidia.lastLatencyMs,
          detail: nvidiaDetail,
          checkedAt,
        },
        {
          name: 'Google AI Engine (Gemini)',
          status: geminiStatus,
          latencyMs: dualAiStats.google.lastLatencyMs,
          detail: geminiDetail,
          checkedAt,
        },
        {
          name: `Active Broker API (${getBrokerLabel(st.activeBroker)})`,
          status: brokerStatus,
          latencyMs: brokerLatencyMs,
          detail: brokerDetail,
          checkedAt,
        },
        {
          name: 'Cloud Firestore Database',
          status: FIREBASE_PROJECT_ID ? ('Operational' as const) : ('Degraded' as const),
          latencyMs: null,
          detail: `Project ${FIREBASE_PROJECT_ID} · Strict owner-scoped security rules active.`,
          checkedAt,
        },
        {
          name: 'Mandatory AI Trade Gate & Pre-Approved Buffer',
          status: routing.entriesPausedByAiOutage ? ('Degraded' as const) : ('Operational' as const),
          latencyMs: 1,
          detail: routing.entriesPausedByAiOutage
            ? 'New entries strictly paused (NO AI ANALYSIS = NO TRADE) because both AI engines are unavailable · Open-position stops remain active.'
            : `NO AI = NO TRADE enforced · ${st.armedWatchlist.length} AI-Approved plan${st.armedWatchlist.length === 1 ? '' : 's'} buffered · Multi-Trade Freedom active (${st.activePositions.length} open)`,
          checkedAt,
        },
      ];

      // System remains Operational during single-AI failover unless broker/DB/both AIs are down
      const nonAiDegraded = services
        .filter(
          (s) =>
            !(s?.name ?? '').toString().includes('NVIDIA AI') &&
            !(s?.name ?? '').toString().includes('Google AI')
        )
        .some((s) => s.status === 'Degraded' || s.status === 'Offline');
      const overallStatus =
        routing.entriesPausedByAiOutage || nonAiDegraded ? 'Degraded' : 'Operational';

      res.json({
        checkedAt,
        overallStatus,
        services,
        dualAi: {
          routingMode: routing.routingMode,
          routingLabel: routing.routingLabel,
          activeProviderLabel: routing.activeProviderLabel,
          entriesPausedByAiOutage: routing.entriesPausedByAiOutage,
          failoverReason: routing.failoverReason,
          nvidia: {
            provider: 'nvidia',
            label: 'NVIDIA AI (Nemotron)',
            configured: nvidiaConfigured,
            status: nvidiaStatus,
            healthState: nvidiaHealthState,
            statusBadge: routing.nvidiaBadge,
            activeModel: dualAiStats.nvidia.activeModel,
            role: 'Primary Quant Strategy, Trade Decisioning & Deep Technical Research',
            latencyMs: dualAiStats.nvidia.lastLatencyMs,
            lastSuccessAt: dualAiStats.nvidia.lastSuccessAt,
            lastError: dualAiStats.nvidia.lastError,
            quotaExhaustedUntil: dualAiStats.nvidia.quotaExhaustedUntil,
            requestsServed: dualAiStats.nvidia.requestsServed,
            failoverCount: dualAiStats.nvidia.failoverCount,
          },
          google: {
            provider: 'google',
            label: 'Google Gemini',
            configured: geminiConfigured,
            status: geminiStatus,
            healthState: geminiHealthState,
            statusBadge: routing.geminiBadge,
            activeModel: `${geminiPoolSummary.activeModel} (${geminiPoolSummary.activeTierLabel})`,
            role: 'Live Internet Research, Trade Cross-Validation, Chat & 5-Key Cascade Failover',
            latencyMs: dualAiStats.google.lastLatencyMs,
            lastSuccessAt: dualAiStats.google.lastSuccessAt,
            lastError: dualAiStats.google.lastError,
            quotaExhaustedUntil: dualAiStats.google.quotaExhaustedUntil,
            requestsServed: dualAiStats.google.requestsServed,
            failoverCount: dualAiStats.google.failoverCount,
          },
          geminiPool: geminiPoolSummary,
        },
        tokenSpeedMonitor: buildTokenSpeedMonitorTelemetry(st.strategyPlaybook),
        staleDataGuardActive: st.staleDataPaused,
        lastMarketDataAt: st.lastMarketDataAt,
        reconciliationLogs: st.reconciliationLogs,
      });
    }
  );

  app.post(
    '/api/system/reconcile',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const st = getOrCreateAutoPilotState(req.authUid!);
      const creds = resolveUserBrokerCredentials(st, st.activeBroker);
      if (!st.brokerVerified || !creds) {
        res.status(400).json({ error: 'Connect and verify a broker first to run reconciliation.' });
        return;
      }
      try {
        const snap = await fetchBrokerAccountSnapshot(st.activeBroker, creds);
        applySnapshotToState(st, snap, creds.maskedKey);
        const openAppCount = st.activePositions.length;
        const openBrokerCount = snap.brokerOpenPositions.length;
        const hasBalanceGap = st.investmentInr > 0 && openAppCount === 0 && snap.inrAvailable + 1 < st.investmentInr;
        const status: 'MATCHED' | 'ADJUSTED' | 'WARNING' = hasBalanceGap
          ? 'WARNING'
          : openAppCount !== openBrokerCount && st.activeBroker !== 'coindcx'
            ? 'WARNING'
            : 'MATCHED';
        const entry: Omit<ReconciliationLogEntry, 'id' | 'timestamp'> = {
          broker: st.activeBroker,
          status,
          brokerAvailableInr: snap.inrAvailable,
          appTrackedCapitalInr: st.investmentInr,
          openBrokerPositions: openBrokerCount,
          openAppPositions: openAppCount,
          summary:
            status === 'MATCHED'
              ? `Manual reconciliation matched on ${getBrokerLabel(st.activeBroker)}: ₹${snap.inrAvailable.toLocaleString('en-IN')} free balance, ₹${snap.totalPortfolioInr.toLocaleString('en-IN')} total portfolio, ${openBrokerCount} open broker positions.`
              : `Attention: ${getBrokerLabel(st.activeBroker)} shows ₹${snap.inrAvailable.toLocaleString('en-IN')} free balance & ${openBrokerCount} broker positions vs ₹${st.investmentInr.toLocaleString('en-IN')} cap & ${openAppCount} app positions.`,
        };
        pushReconciliationLog(st, entry);
        res.json({
          ok: true,
          latest: st.reconciliationLogs[0],
          reconciliationLogs: st.reconciliationLogs,
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Reconciliation failed against broker API.',
        });
      }
    }
  );

  // ============================================================================
  // AI Chat Assistant Route (Hindi / Hinglish / English Grounded on Real Data)
  // ============================================================================
  app.post(
    '/api/assistant/chat',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const st = getOrCreateAutoPilotState(req.authUid!);
        const body = (req.body || {}) as {
          message?: unknown;
          history?: { role?: string; content?: string }[];
          clientSummary?: Record<string, unknown>;
        };
        const rawMsg = typeof body.message === 'string' ? body.message.trim() : '';
        if (!rawMsg || rawMsg.length > 1000) {
          res.status(400).json({ error: 'Message must be between 1 and 1000 characters.' });
          return;
        }

        const liveContext = {
          activeBroker: getBrokerLabel(st.activeBroker),
          brokerVerified: st.brokerVerified && !st.userDisconnectedManually,
          supportedMarkets: getBrokerSupportedMarkets(st.activeBroker),
          engineStatus: st.engineStatus,
          agentPipelineStage: st.agentPipelineStage,
          running: st.running,
          extraProfitMode: st.extraProfitMode,
          executionMode: st.executionMode,
          realWalletAvailableInr: st.inrWalletBalance,
          realPortfolioTotalInr: st.totalPortfolioInr,
          allocatedInvestmentInr: st.investmentInr,
          profitTargetInr: st.profitTargetInr,
          realizedNetPnlInr: st.confirmedNetPnlInr,
          remainingTargetInr: round2(Math.max(0, st.profitTargetInr - st.confirmedNetPnlInr)),
          activePosition: st.activePositions[0] ?? null,
          activePositions: st.activePositions,
          brokerOpenPositions: st.brokerOpenPositions,
          aiRiskProfile: {
            riskScore: st.aiRiskProfile.aiRiskScore,
            riskBand: st.aiRiskProfile.riskBand,
            positionAllocationPct: st.aiRiskProfile.aiPositionAllocationPct,
            dynamicStopLossPct: st.aiRiskProfile.aiDynamicStopLossPct,
            dynamicTargetPct: st.aiRiskProfile.aiDynamicTargetPct,
            minConfluenceRequired: st.aiRiskProfile.minConfluenceRequired,
          },
          recentAiDecisions: st.aiDecisionLog.slice(0, 8),
          topLiveQuantSignals: st.liveQuantSignals.slice(0, 5),
          paperTrading: {
            enabled: st.paperTrading.enabled,
            realizedNetPnlInr: st.paperTrading.realizedNetPnlInr,
            tradesCount: st.paperTrading.tradesCount,
            openPosition: st.paperTrading.openPosition,
          },
          clientSessionSummary: body.clientSummary || null,
        };

        const historySnippet = Array.isArray(body.history)
          ? body.history
              .slice(-6)
              .map((h) => `${h.role === 'user' ? 'User' : 'LaxmiAI'}: ${String(h.content || '').slice(0, 400)}`)
              .join('\n')
          : '';

        const systemPrompt =
          'You are LaxmiAI Assistant, a concise, factual trading workspace assistant. Reply naturally in the same language as the user (Hindi, Hinglish, or English). Answer STRICTLY using the provided LIVE REAL ACCOUNT & ENGINE TELEMETRY. Never invent trades, profits, balances, or prices. If no trades have occurred yet or broker is not connected, state that clearly and transparently. Keep answers crisp, helpful, and easy to scan.';
        const userPrompt = `${historySnippet ? `Recent Conversation:\n${historySnippet}\n\n` : ''}LIVE REAL ACCOUNT & ENGINE TELEMETRY (SOURCE OF TRUTH):\n${JSON.stringify(liveContext)}\n\nUser Question: ${rawMsg}`;

        let reply = '';
        let providerUsed = 'Google Gemini';

        // Dual-AI Automatic Failover Router for Chat:
        // Uses Google Gemini when healthy; instantly routes 100% to NVIDIA AI if Gemini is quota-exhausted/errored (and vice versa)
        if (isAiProviderReady('google')) {
          try {
            const chatResp = await callGeminiAiCompletion({
              contents: userPrompt,
              systemInstruction: systemPrompt,
              usageCategory: 'chat',
              timeoutMs: 18_000,
            });
            reply = chatResp.text;
            providerUsed = isAiProviderReady('nvidia')
              ? 'Google Gemini (Dual-AI Active)'
              : 'Google Gemini (NVIDIA Failover)';
          } catch {
            if (isAiProviderReady('nvidia')) {
              dualAiStats.google.failoverCount += 1;
            }
          }
        }

        if (!reply && isAiProviderReady('nvidia')) {
          try {
            const nv = await callNvidiaAiCompletion({
              systemPrompt,
              userPrompt,
              expectJson: false,
              maxTokens: 700,
              usageCategory: 'chat',
            });
            reply = nv.text;
            providerUsed = `NVIDIA AI (${nv.model} · Gemini Failover)`;
          } catch {
            // Both failed
          }
        }

        if (!reply) {
          reply =
            'Both Google Gemini and NVIDIA AI are currently unavailable or rate-limited. Please verify GEMINI_API_KEY and NVIDIA_API_KEY in Settings -> Secrets or try again shortly.';
          providerUsed = 'Both AI Engines Unavailable';
        }

        res.json({
          reply,
          providerUsed,
          timestamp: Date.now(),
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'AI Chat Assistant encountered an error.',
        });
      }
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const viteReadyPromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      return createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
    })();

    app.use(async (req, res, next) => {
      try {
        const vite = await viteReadyPromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`LaxmiAI server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
