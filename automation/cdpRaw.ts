import * as http from 'http';
import { fileLog } from './fileLog';

/**
 * Low-level Chrome DevTools helpers that talk to ONE tab (or the browser) at a
 * time over its own WebSocket, each with a hard time limit.
 *
 * Why this exists: Playwright's connectOverCDP waits for EVERY tab to finish
 * initialising, with no per-tab time limit. One frozen tab (renderer not
 * answering) makes Connect / Clean / Auto-Fill / Extraction hang forever.
 * These helpers let us find such tabs first and stop with a clear message.
 */

// playwright-core ships its own copy of `ws` (already packaged in the app) —
// Electron 28's Node has no built-in WebSocket.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ws: WebSocket } = require('playwright-core/lib/utilsBundle') as { ws: any };

export class TimeoutError extends Error {}

/** Rejects with TimeoutError if `p` hasn't settled within `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, what = 'operation'): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(`${what} did not finish within ${Math.round(ms / 1000)}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function httpText(port: number, path: string, timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout: timeoutMs }, (res) => {
      let data = '';
      res.on('data', (c: string) => (data += c));
      res.on('end', () => resolve(data));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error(`Cannot reach Chrome on port ${port}`)); });
    req.on('error', (err: Error) => reject(new Error(`Cannot reach Chrome on port ${port}: ${err.message}`)));
  });
}

export interface RawTarget {
  id: string;
  type: string;
  url: string;
  title: string;
  webSocketDebuggerUrl?: string;
}

export async function listTargets(port: number): Promise<RawTarget[]> {
  return JSON.parse(await httpText(port, '/json/list')) as RawTarget[];
}

/** Brings a tab to the front in Chrome (browser-side; works even if the tab is frozen). */
export async function activateTab(port: number, targetId: string): Promise<void> {
  await httpText(port, `/json/activate/${targetId}`);
}

/**
 * Sends one CDP command over a fresh WebSocket and returns its result.
 * Rejects on error or if no reply arrives within `timeoutMs`.
 */
export function cdpCall(wsUrl: string, method: string, params: object = {}, timeoutMs = 5000): Promise<any> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sock = new WebSocket(wsUrl, { perMessageDeflate: false });
    const finish = (err: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.terminate(); } catch { /* ignore */ }
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => finish(new TimeoutError(`${method}: no reply in ${timeoutMs}ms`)), timeoutMs);
    sock.on('error', (e: Error) => finish(e));
    sock.on('open', () => sock.send(JSON.stringify({ id: 1, method, params })));
    sock.on('message', (data: Buffer | string) => {
      let msg: any;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (msg.id !== 1) return;
      if (msg.error) finish(new Error(`${method}: ${msg.error.message}`));
      else finish(null, msg.result);
    });
  });
}

// ── Fix 1: find frozen tabs before Playwright connects ───────────────────────

export interface FrozenTab {
  id: string;
  url: string;
  title: string;
}

/**
 * Asks every page tab a trivial question (`1+1`). A tab that doesn't answer
 * within `timeoutMs` — even after one retry on its own — is frozen.
 * Checking also wakes up tabs Chrome had put to sleep in the background.
 */
export async function findFrozenTabs(
  port: number,
  timeoutMs = 5000,
  concurrency = 6
): Promise<{ checked: number; frozen: FrozenTab[]; slowest: number }> {
  const pages = (await listTargets(port)).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);

  const ping = async (t: RawTarget): Promise<number> => {
    const start = Date.now();
    await cdpCall(t.webSocketDebuggerUrl!, 'Runtime.evaluate', { expression: '1+1', returnByValue: true }, timeoutMs);
    return Date.now() - start;
  };

  // Pass 1 — a few tabs at a time (fast)
  const suspects: RawTarget[] = [];
  let slowest = 0;
  let next = 0;
  const worker = async () => {
    while (next < pages.length) {
      const t = pages[next++];
      try {
        const ms = await ping(t);
        slowest = Math.max(slowest, ms);
        if (ms > 2000) fileLog(`   [health] slow tab (${ms}ms): ${t.url}`);
      } catch (e) {
        suspects.push(t);
        fileLog(`   [health] no answer (pass 1): ${t.url} — ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pages.length) }, worker));

  // Pass 2 — retry suspects one at a time, so a busy machine doesn't cause false alarms
  const frozen: FrozenTab[] = [];
  for (const t of suspects) {
    try {
      const ms = await ping(t);
      fileLog(`   [health] answered on retry (${ms}ms): ${t.url}`);
    } catch (e) {
      fileLog(`   [health] FROZEN: ${t.id} ${t.url} — ${e instanceof Error ? e.message : String(e)}`);
      frozen.push({ id: t.id, url: t.url, title: t.title });
    }
  }
  return { checked: pages.length, frozen, slowest };
}

// ── Clear cookies & cache ────────────────────────────────────────────────────

export interface ClearDataResult {
  cookiesCleared: boolean;
  cacheCleared: boolean;
  originsCleared: string[];
  errors: string[];
}

/**
 * Clears ALL cookies in this Chrome profile, the HTTP cache, and site storage
 * (localStorage, IndexedDB, service workers, cache storage) for Saudia and
 * every site currently open. Tabs stay open; Chrome is not closed.
 * Browsing history cannot be cleared through the DevTools protocol.
 */
export async function clearCookiesAndCache(port: number, log: (m: string) => void): Promise<ClearDataResult> {
  const result: ClearDataResult = { cookiesCleared: false, cacheCleared: false, originsCleared: [], errors: [] };

  const version = JSON.parse(await httpText(port, '/json/version')) as { webSocketDebuggerUrl: string };
  const browserWs = version.webSocketDebuggerUrl;

  // 1. All cookies (browser-wide)
  try {
    await cdpCall(browserWs, 'Storage.clearCookies', {}, 15_000);
    result.cookiesCleared = true;
    log('   🍪 All cookies cleared');
  } catch (e) {
    result.errors.push(`cookies: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 2 + 3 need a page connection (the browser-level one rejects them) —
  // use the first tab that answers.
  const pages = (await listTargets(port)).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
  let pageWs: string | null = null;
  for (const p of pages) {
    try {
      await cdpCall(p.webSocketDebuggerUrl!, 'Network.clearBrowserCache', {}, 10_000);
      pageWs = p.webSocketDebuggerUrl!;
      result.cacheCleared = true;
      log('   🧹 Browser cache cleared');
      break;
    } catch { /* try the next tab */ }
  }
  if (!pageWs) {
    result.errors.push('cache/site data: no tab answered');
    return result;
  }

  // Site storage (localStorage, IndexedDB, service workers…) for Saudia + every open site
  const origins = new Set<string>(['https://www.saudia.com', 'https://saudia.com']);
  for (const p of pages) {
    try {
      const u = new URL(p.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') origins.add(u.origin);
    } catch { /* ignore non-URLs */ }
  }
  for (const origin of origins) {
    try {
      await cdpCall(pageWs, 'Storage.clearDataForOrigin', { origin, storageTypes: 'all' }, 15_000);
      result.originsCleared.push(origin);
    } catch (e) {
      result.errors.push(`${origin}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (result.originsCleared.length) log(`   🗄 Site data cleared for: ${result.originsCleared.join(', ')}`);

  return result;
}
