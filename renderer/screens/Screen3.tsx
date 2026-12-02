import React, { useEffect, useRef, useState } from 'react';
import { AppState } from '../App';

type Props = {
  appState: AppState;
  setAppState: React.Dispatch<React.SetStateAction<AppState>>;
  onBack: () => void;
  onDone: (summary: AutomationSummary, logs: string[]) => void;
};

export interface FailedTabEntry {
  tabNum: number;
  pnr:    string;
  reason: string;
}

export interface IncompletePassenger {
  sNo:      number;
  tabNum:   number;
  pnr:      string;
  fullName: string;
  missing:  string[];
}

export interface AutomationSummary {
  totalProcessed:   number;
  successCount:     number;
  noPassportCount:  number;
  failedCount:      number;
  failedPnrs:       string[];
  failedTabEntries: FailedTabEntry[];
  outputPath:       string;
  emptyTicketCount?:   number;
  emptyClassCount?:    number;
  emptyLastNameCount?: number;
  emptyPnrCount?:      number;
  emptyFullNameCount?: number;
  incompletePassengers?: IncompletePassenger[];
}

type RunState = 'idle' | 'filling' | 'running' | 'paused' | 'done' | 'stopped';

const Screen3: React.FC<Props> = ({ appState, setAppState, onBack, onDone }) => {
  const [runState, setRunState] = useState<RunState>('idle');
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(0);
  const [currentPnr, setCurrentPnr] = useState('');
  const [startSNo, setStartSNo] = useState<number>(appState.fillStartSNo || 1);
  const [fillBatchesDone, setFillBatchesDone] = useState(0);
  const [lastBatchMessage, setLastBatchMessage] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [deduping, setDeduping] = useState(false);
  const [clearingData, setClearingData] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const logsRef = useRef<string[]>([]);
  const logEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll log to bottom
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const addLog = (msg: string) =>
    setLogs(prev => {
      const next = [...prev, msg];
      logsRef.current = next;
      return next;
    });

  /** For messages created on this screen: show them AND write them to the log file. */
  const logUi = (msg: string) => {
    addLog(msg);
    window.electronAPI.writeLog(msg);
  };

  // Subscribe to Electron events when component mounts
  useEffect(() => {
    const unsubLog = window.electronAPI.onLog(addLog);

    const unsubProgress = window.electronAPI.onProgress(update => {
      setCurrent(update.current);
      setTotal(update.total);
      setCurrentPnr(update.currentPnr);
    });

    const unsubDone = window.electronAPI.onDone(summary => {
      setRunState('done');
      playCompletionChime();
      onDone(summary, logsRef.current);
    });

    return () => {
      unsubLog();
      unsubProgress();
      unsubDone();
    };
  }, [onDone]);

  const handleAutoFill = async () => {
    if (!appState.ticketListPath) return;

    setRunState('filling');
    setLastBatchMessage(null);
    setCurrent(0);
    setTotal(0);
    setCurrentPnr('');

    try {
      const res = await window.electronAPI.startTabFill({
        ticketListPath: appState.ticketListPath,
        startSNo: Math.max(1, startSNo || 1),
        port: appState.port,
      });

      if (res.filledCount > 0) {
        playCompletionChime();
        setFillBatchesDone(b => b + 1);
      }

      if (res.nextSNo !== null) {
        setStartSNo(res.nextSNo);
        setAppState(prev => ({ ...prev, fillStartSNo: res.nextSNo! }));
      }

      setLastBatchMessage(
        res.filledCount > 0
          ? `🔔 Filled ${res.filledCount} tab(s) (skipped ${res.skippedRedCount} red). Next S.No.: ${res.nextSNo ?? 'Done'}`
          : res.alreadyFilledTabs > 0
          ? `ℹ️ All ${res.alreadyFilledTabs} open tab(s) are already filled. Open new Saudia tabs to fill more.`
          : `⚠️ No empty Saudia homepage tabs found.`
      );
    } catch (err) {
      logUi(`❌ Auto-Fill failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunState('idle');
    }
  };

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      const res = await window.electronAPI.connectBrowser(appState.port);
      if (res.success) {
        setAppState(prev => ({
          ...prev,
          browserConnected: true,
          tabCount: res.tabCount,
        }));
        logUi(`🔄 Reconnected on port ${appState.port}: ${res.tabCount} tab(s) detected.`);
      } else {
        logUi(`❌ Reconnect failed: ${res.error || 'Could not reach Chrome'}`);
      }
    } catch (err) {
      logUi(`❌ Reconnect error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setReconnecting(false);
    }
  };

  const handleDedupe = async () => {
    setDeduping(true);
    try {
      const res = await window.electronAPI.dedupeTabs(appState.port, appState.ticketListPath);
      setAppState(prev => ({
        ...prev,
        tabCount: res.remainingTabs,
      }));
    } catch (err) {
      logUi(`❌ Dedupe error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeduping(false);
    }
  };

  const handleClearData = async () => {
    const ok = window.confirm(
      `Clear ALL cookies, site data and cache in Chrome on port ${appState.port}?

` +
      `• Tabs stay open and Chrome stays open.
` +
      `• Saudia will treat you as a new visitor (fresh session).
` +
      `• Booking pages that are already loaded keep showing their data, but if you reload one, ` +
      `you will need to enter the ticket again.

` +
      `Best used BEFORE opening a new batch of tabs.`
    );
    if (!ok) return;
    setClearingData(true);
    try {
      await window.electronAPI.clearBrowserData(appState.port);
    } catch (err) {
      logUi(`❌ Clear cookies error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearingData(false);
    }
  };

  const handleOpenLog = async () => {
    const file = await window.electronAPI.openLogFile().catch(() => null);
    if (!file) logUi('⚠️ Log file is not available yet.');
  };

  const handleStopFill = () => {
    window.electronAPI.stopTabFill();
    logUi('🛑 Stop requested for Auto-Fill — finishing current tab…');
  };

  const handleStartExtraction = async () => {
    if (!appState.excelTemplatePath || !appState.outputFolderPath) return;

    setCurrent(0);
    setTotal(appState.tabCount);
    setRunState('running');

    await window.electronAPI.startAutomation({
      excelTemplatePath: appState.excelTemplatePath,
      outputFolderPath: appState.outputFolderPath,
      fileCode: appState.fileCode,
      runMode: appState.runMode,
      ticketListPath: appState.ticketListPath,
      bookingListPath: appState.bookingListPath,
    });
  };

  const handlePause = () => {
    setRunState('paused');
    window.electronAPI.pauseAutomation();
  };

  const handleResume = () => {
    setRunState('running');
    window.electronAPI.resumeAutomation();
  };

  const handleStop = () => {
    setRunState('stopped');
    window.electronAPI.stopAutomation();
    logUi('🛑 Stop requested — finishing current tab…');
  };

  const percent = total > 0 ? Math.round((current / total) * 100) : 0;

  return (
    <div className="screen screen-wide">
      <div className="screen-header">
        <div className="logo">✈</div>
        <h1>Doraemon Automation</h1>
        <p className="step-label">Step 3 of 4 — Auto-Fill Tabs &amp; Extract Data</p>
        <span className="port-badge">Port {appState.port} • {appState.tabCount} tabs</span>
      </div>

      {/* Auto-Fill Control Card */}
      <div className="card" style={{ marginBottom: '12px', padding: '14px 18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '14px', color: '#f8fafc', marginBottom: '2px' }}>
              ⚡ Tab Auto-Filler (Manage Booking Forms)
            </div>
            <div style={{ fontSize: '12px', color: '#94a3b8' }}>
              {appState.ticketListPath
                ? `Reference list loaded: ${appState.ticketListActiveCount} active, ${appState.ticketListRedCount} red skipped`
                : 'No reference ticket list loaded (go back to Step 1 to add one)'}
            </div>
            {lastBatchMessage && (
              <div style={{ fontSize: '12px', color: '#4ade80', marginTop: '4px', fontWeight: 500 }}>
                {lastBatchMessage}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#cbd5e1' }}>
              <span>Start S.No.:</span>
              <input
                type="number"
                min={1}
                value={startSNo}
                disabled={runState === 'filling' || runState === 'running'}
                onChange={e => {
                  const v = Math.max(1, parseInt(e.target.value, 10) || 1);
                  setStartSNo(v);
                  setAppState(prev => ({ ...prev, fillStartSNo: v }));
                }}
                style={{
                  width: '70px',
                  padding: '6px 8px',
                  borderRadius: '6px',
                  border: '1px solid #475569',
                  background: '#0f172a',
                  color: '#f8fafc',
                  fontSize: '13px',
                  fontWeight: 600,
                  textAlign: 'center',
                }}
              />
            </label>

            {runState === 'filling' ? (
              <button className="btn btn-danger" onClick={handleStopFill}>
                ⏹ Stop Filling
              </button>
            ) : (
              <button
                className={`btn btn-primary ${!appState.ticketListPath || runState === 'running' ? 'btn-disabled' : ''}`}
                disabled={!appState.ticketListPath || runState === 'running'}
                onClick={handleAutoFill}
              >
                {fillBatchesDone > 0 ? `⚡ Fill Next Batch (S.No. ${startSNo})` : '⚡ Auto-Fill Open Tabs'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Progress area */}
      <div className="card progress-card">
        <div className="progress-meta">
          <span className="progress-label">
            {runState === 'idle'    && 'Ready — Auto-fill tabs or Start Extraction'}
            {runState === 'filling' && (currentPnr ? `Auto-Filling: ${currentPnr}` : 'Auto-Filling open tabs…')}
            {runState === 'running' && (currentPnr ? `Extracting: ${currentPnr.slice(0, 60)}…` : 'Extracting…')}
            {runState === 'paused'  && 'Paused'}
            {runState === 'done'    && 'Extraction complete'}
            {runState === 'stopped' && 'Stopped'}
          </span>
          <span className="progress-count">
            {current} / {total || appState.tabCount || 0} tabs
          </span>
        </div>

        <div className="progress-bar-track">
          <div
            className="progress-bar-fill"
            style={{ width: `${percent}%` }}
          />
        </div>

        <div className="progress-percent">{percent}%</div>
      </div>

      {/* Live log */}
      <div className="card log-card">
        <div className="log-header">
          Live Log (S.No. &amp; Tab Activity)
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              className="btn-copy-log"
              title="Clear log window"
              onClick={() => {
                setLogs([]);
                logsRef.current = [];
              }}
            >
              🗑 Clear
            </button>
            <button
              className="btn-copy-log"
              title="Copy all log lines to clipboard"
              onClick={() => {
                navigator.clipboard.writeText(logs.join('\n')).catch(() => {});
              }}
            >
              📋 Copy Log
            </button>
          </div>
        </div>
        <div className="log-body">
          {logs.length === 0 && (
            <span className="log-empty">Log output will appear here when Auto-Fill or Extraction starts…</span>
          )}
          {logs.map((line, i) => (
            <div key={i} className={`log-line ${getLogClass(line)}`}>
              {line}
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      </div>

      {/* Controls */}
      <div className="screen-footer footer-split">
        <button
          className="btn btn-outline"
          onClick={onBack}
          disabled={runState === 'running' || runState === 'filling'}
        >
          ← Back
        </button>
        <div className="control-group">
          <button
            className="btn btn-outline"
            onClick={handleReconnect}
            disabled={reconnecting || deduping || clearingData || runState === 'filling' || runState === 'running' || runState === 'paused'}
            title="Refresh tab list after opening new tabs in Chrome"
          >
            {reconnecting ? '⏳ Reconnecting…' : '🔄 Reconnect'}
          </button>
          <button
            className="btn btn-outline"
            onClick={handleDedupe}
            disabled={deduping || reconnecting || clearingData || runState === 'filling' || runState === 'running' || runState === 'paused'}
            title="Close duplicate booking tabs (1 per PNR) and stuck Manage tabs showing a Saudia error (saved to a 'Could not open' list first)"
          >
            {deduping ? '⏳ Cleaning…' : '🧹 Close Duplicate Tabs'}
          </button>
          <button
            className="btn btn-outline"
            onClick={handleClearData}
            disabled={clearingData || deduping || reconnecting || runState === 'filling' || runState === 'running' || runState === 'paused'}
            title="Clear all cookies, site data and cache in the automation Chrome so Saudia sees a fresh visitor. Tabs stay open."
          >
            {clearingData ? '⏳ Clearing…' : '🍪 Clear Cookies & Cache'}
          </button>
          <button
            className="btn btn-outline"
            onClick={handleOpenLog}
            title="Open today's Doraemon log file (shows exactly where a run stopped)"
          >
            📝 Log File
          </button>
          {runState === 'idle' && (
            <button className="btn btn-primary" onClick={handleStartExtraction}>
              ▶ Start Extraction Automation
            </button>
          )}
          {runState === 'running' && (
            <>
              <button className="btn btn-outline" onClick={handlePause}>
                ⏸ Pause
              </button>
              <button className="btn btn-danger" onClick={handleStop}>
                ⏹ Stop
              </button>
            </>
          )}
          {runState === 'paused' && (
            <>
              <button className="btn btn-primary" onClick={handleResume}>
                ▶ Resume
              </button>
              <button className="btn btn-danger" onClick={handleStop}>
                ⏹ Stop
              </button>
            </>
          )}
          {(runState === 'done' || runState === 'stopped') && (
            <>
              <span className="run-done-label">
                {runState === 'done' ? '✅ Complete — see summary on next screen' : '🛑 Stopped'}
              </span>
              <button
                className="btn btn-outline"
                onClick={() => navigator.clipboard.writeText(logs.join('\n')).catch(() => {})}
              >
                📋 Copy Log
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

function playCompletionChime(): void {
  try {
    const ctx = new AudioContext();
    // C5 → E5 → G5 → C6 ascending ding
    const notes = [523, 659, 784, 1047];
    notes.forEach((freq, i) => {
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = ctx.currentTime + i * 0.18;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.25, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
      osc.start(t);
      osc.stop(t + 0.7);
    });
  } catch {
    // AudioContext not available — silent fallback
  }
}

function getLogClass(line: string): string {
  if (line.includes('❌') || line.includes('FAIL') || line.includes('ERROR')) return 'log-error';
  if (line.includes('⚠️') || line.includes('WARNING') || line.includes('⏭️')) return 'log-warn';
  if (line.includes('✅') || line.includes('Done') || line.includes('🔔')) return 'log-success';
  if (line.startsWith('──') || line.startsWith('══')) return 'log-divider';
  return '';
}

export default Screen3;
