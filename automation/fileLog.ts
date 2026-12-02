import * as fs from 'fs';
import * as path from 'path';

/**
 * Persistent, timestamped log file — one file per day in `<userData>/logs`.
 *
 * Every line shown in the app's log panel is written here too, plus extra
 * step-by-step diagnostics (connect timings, slow tabs) that only go to the
 * file. When a run hangs, the last line in the file shows where it stopped.
 */

let _dir: string | null = null;
const KEEP_DAYS = 14;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function dayStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function timeStamp(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function initFileLog(dir: string, appVersion: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    _dir = dir;

    // Prune old log files
    const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
    for (const f of fs.readdirSync(dir)) {
      if (!/^doraemon-\d{4}-\d{2}-\d{2}\.log$/.test(f)) continue;
      const full = path.join(dir, f);
      try { if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full); } catch { /* ignore */ }
    }

    fileLog(`════════ Doraemon Automation v${appVersion} started (pid ${process.pid}) ════════`);
  } catch {
    _dir = null;   // logging must never break the app
  }
}

export function getLogDir(): string | null {
  return _dir;
}

export function getLogFilePath(): string | null {
  return _dir ? path.join(_dir, `doraemon-${dayStamp(new Date())}.log`) : null;
}

/** Append one line (or a multi-line message) to today's log file. Never throws. */
export function fileLog(msg: string): void {
  if (!_dir) return;
  const now = new Date();
  // Strip ANSI colour codes that Playwright puts in its error call logs
  // eslint-disable-next-line no-control-regex
  const clean = String(msg).replace(/\u001b\[[0-9;]*m/g, '');
  const line = clean.split('\n').map(l => `[${timeStamp(now)}] ${l}`).join('\n') + '\n';
  try {
    fs.appendFileSync(path.join(_dir, `doraemon-${dayStamp(now)}.log`), line);
  } catch { /* ignore */ }
}
