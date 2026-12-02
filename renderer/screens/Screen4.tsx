import React, { useState } from 'react';
import { AppState } from '../App';
import { AutomationSummary, FailedTabEntry, IncompletePassenger } from './Screen3';

type Props = {
  appState: AppState;
  onNewRun: () => void;
};

const Screen4: React.FC<Props> = ({ appState, onNewRun }) => {
  const summary = appState.automationSummary;

  const [closingAll, setClosingAll] = useState(false);
  const [closeMsg, setCloseMsg] = useState<string | null>(null);
  const [clearingData, setClearingData] = useState(false);

  const handleClearData = async () => {
    const ok = window.confirm(
      `Clear ALL cookies, site data and cache in Chrome on port ${appState.port}?

` +
      `• Tabs stay open and Chrome stays open.
` +
      `• Saudia will treat you as a new visitor (fresh session).
` +
      `• If you reload an already-loaded booking tab, you will need to enter the ticket again.

` +
      `Best used BEFORE opening the next batch of tabs.`
    );
    if (!ok) return;
    setClearingData(true);
    setCloseMsg(null);
    try {
      const res = await window.electronAPI.clearBrowserData(appState.port);
      const parts = [
        res.cookiesCleared ? 'cookies' : null,
        res.cacheCleared ? 'cache' : null,
        res.originsCleared.length ? 'site data' : null,
      ].filter(Boolean).join(', ');
      setCloseMsg(
        res.errors.length && !parts
          ? `❌ Could not clear: ${res.errors.join(' | ')}`
          : `✅ Cleared ${parts} on port ${appState.port} — fresh Saudia session.${res.errors.length ? ` (Some items skipped: ${res.errors.join(' | ')})` : ''}`
      );
    } catch (err) {
      setCloseMsg(`❌ Clear cookies failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearingData(false);
    }
  };

  const handleCloseAll = async () => {
    const ok = window.confirm(
      `Close ALL tabs in Chrome on port ${appState.port} and open one blank new tab?\n\n` +
      `Make sure the output Excel is saved. Closed tabs cannot be recovered.`
    );
    if (!ok) return;
    setClosingAll(true);
    setCloseMsg(null);
    try {
      const res = await window.electronAPI.closeAllTabs(appState.port);
      setCloseMsg(`✅ Closed ${res.closed} tab(s) on port ${appState.port}${res.failed ? ` (${res.failed} could not be closed)` : ''} — 1 blank tab open, ready for a new run.`);
    } catch (err) {
      setCloseMsg(`❌ Close All Tabs failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClosingAll(false);
    }
  };

  const handleCopyLog = () =>
    navigator.clipboard.writeText(appState.logs.join('\n')).catch(() => {});

  if (!summary) {
    return (
      <div className="screen">
        <div className="screen-header">
          <div className="logo">✈</div>
          <h1>Doraemon Automation</h1>
          <p className="step-label">Step 4 of 4 — Summary</p>
          <span className="port-badge">Port {appState.port}</span>
        </div>
        <div className="card">
          <div className="browser-empty">No summary available.</div>
        </div>
        <div className="screen-footer footer-split">
          <button className="btn btn-outline" onClick={handleCopyLog} disabled={appState.logs.length === 0}>
            📋 Copy Log
          </button>
          <button className="btn btn-primary" onClick={onNewRun}>Start New Run</button>
        </div>
      </div>
    );
  }

  const { totalProcessed, failedCount, failedTabEntries, outputPath } = summary;
  // Required fields only — passport is optional on many bookings, so it is never counted as a problem
  const missingStats = [
    { label: 'Ticket Missing',    value: summary.emptyTicketCount   ?? 0 },
    { label: 'Class Missing',     value: summary.emptyClassCount    ?? 0 },
    { label: 'Last Name Missing', value: summary.emptyLastNameCount ?? 0 },
    { label: 'PNR Missing',       value: summary.emptyPnrCount      ?? 0 },
  ];
  const incomplete: IncompletePassenger[] = [...(summary.incompletePassengers ?? [])]
    .filter(p => p.missing.length > 0)
    .sort((a, b) => a.sNo - b.sNo);
  const outputFolder = outputPath.replace(/[\\/][^\\/]+$/, '');

  const handleOpenFile = () => window.electronAPI.openPath(outputPath);
  const handleOpenFolder = () => window.electronAPI.openPath(outputFolder);

  return (
    <div className="screen screen-wide">
      <div className="screen-header">
        <div className="logo">✅</div>
        <h1>Automation Complete</h1>
        <p className="step-label">Step 4 of 4 — Summary</p>
        <span className="port-badge">Port {appState.port}</span>
      </div>

      {/* Stats */}
      <div className="card">
        <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(6, 1fr)' }}>
          <div className="summary-stat">
            <span className="summary-stat-value">{totalProcessed}</span>
            <span className="summary-stat-label">Passengers Written</span>
          </div>
          <div className="summary-stat">
            <span className={`summary-stat-value ${failedCount ? 'stat-error' : 'stat-success'}`}>{failedCount}</span>
            <span className="summary-stat-label">Failed Tabs</span>
          </div>
          {missingStats.map(m => (
            <div key={m.label} className="summary-stat">
              <span className={`summary-stat-value ${m.value ? 'stat-error' : 'stat-success'}`}>{m.value}</span>
              <span className="summary-stat-label">{m.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Output file */}
      <div className="card">
        <div className="file-row">
          <div className="file-info">
            <span className="file-label">Output File</span>
            <span className="file-path path-selected" title={outputPath}>
              {outputPath.split(/[\\/]/).pop()}
            </span>
            <span className="file-full-path">{outputPath}</span>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn btn-outline" onClick={handleOpenFile}>
              Open File
            </button>
            <button className="btn btn-outline" onClick={handleOpenFolder}>
              Open Folder
            </button>
          </div>
        </div>
      </div>

      {/* Failed tabs */}
      {failedTabEntries.length > 0 && (
        <div className="card">
          <div className="summary-failed-header">
            Failed Tabs ({failedTabEntries.length})
          </div>
          <div className="summary-failed-list">
            {failedTabEntries.map((entry: FailedTabEntry, i: number) => (
              <div key={i} className="summary-failed-item">
                <span style={{ color: '#f87171', fontWeight: 600 }}>Tab {entry.tabNum}</span>
                {entry.pnr && <span style={{ color: '#e8e8e8' }}> — PNR: {entry.pnr}</span>}
                <span style={{ color: '#9ca3af' }}> — {entry.reason}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Passengers written with empty cells */}
      {incomplete.length > 0 && (
        <div className="card">
          <div className="summary-failed-header" style={{ color: '#fbbf24' }}>
            Missing Ticket / Class / Name / PNR ({incomplete.length}) — check these rows in the Excel
          </div>
          <div className="summary-failed-list">
            {incomplete.map((p, i) => (
              <div key={i} className="summary-failed-item">
                <span style={{ color: '#fbbf24', fontWeight: 600 }}>S.No {p.sNo}</span>
                <span style={{ color: '#e8e8e8' }}> — {p.fullName || '(no name)'}</span>
                {p.pnr && <span style={{ color: '#9ca3af' }}> — PNR {p.pnr}</span>}
                <span style={{ color: '#9ca3af' }}> — Tab {p.tabNum}</span>
                <span style={{ color: '#f87171' }}> — Missing: {p.missing.join(', ')}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {closeMsg && (
        <div className="card" style={{ padding: '10px 16px', color: closeMsg.startsWith('❌') ? '#f87171' : '#4ade80', fontSize: '13px' }}>
          {closeMsg}
        </div>
      )}

      <div className="screen-footer footer-split">
        <button className="btn btn-outline" onClick={handleCopyLog} disabled={appState.logs.length === 0}>
          📋 Copy Log
        </button>
        <div className="control-group">
          <button
            className="btn btn-outline"
            onClick={handleCloseAll}
            disabled={closingAll || clearingData}
            title="Close every tab in Chrome on this port and open one blank new tab"
          >
            {closingAll ? '⏳ Closing…' : '🧽 Close All Tabs'}
          </button>
          <button
            className="btn btn-outline"
            onClick={handleClearData}
            disabled={clearingData || closingAll}
            title="Clear all cookies, site data and cache in the automation Chrome so Saudia sees a fresh visitor. Tabs stay open."
          >
            {clearingData ? '⏳ Clearing…' : '🍪 Clear Cookies & Cache'}
          </button>
          <button className="btn btn-primary" onClick={onNewRun}>
            ↺ Start New Run
          </button>
        </div>
      </div>
    </div>
  );
};

export default Screen4;
