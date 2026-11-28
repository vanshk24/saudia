import React, { useEffect, useState } from 'react';
import { AppState } from '../App';

type Props = {
  appState: AppState;
  setAppState: React.Dispatch<React.SetStateAction<AppState>>;
  onBack: () => void;
  onNext: () => void;
};

const PROFILE_BASE = 'C:\\chrome-automation-profile';
const DEFAULT_PORT = 9222;

// Each port gets its own profile folder so two Chrome instances never share a process.
// Port 9222 keeps the original folder name for backwards compatibility.
const profileDirForPort = (port: number) =>
  port === DEFAULT_PORT ? PROFILE_BASE : `${PROFILE_BASE}-${port}`;

const Screen2: React.FC<Props> = ({ appState, setAppState, onBack, onNext }) => {
  const [chromePath, setChromePath] = useState<string>('');
  const [port, setPort] = useState<number>(appState.port || DEFAULT_PORT);
  const [connecting, setConnecting] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [launchSuccess, setLaunchSuccess] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const connected = appState.browserConnected;
  const tabCount = appState.tabCount;

  // Detect Chrome path on mount to build the launch command
  useEffect(() => {
    window.electronAPI.detectBrowsers().then(browsers => {
      const chrome = browsers.find(b => b.name === 'Google Chrome');
      if (chrome) setChromePath(chrome.executablePath);
    });
  }, []);

  const profileDir = profileDirForPort(port);
  const exe = chromePath || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const chromeCommand = `"${exe}" --remote-debugging-port=${port} --user-data-dir=${profileDir}`;

  const handleCopy = () => {
    navigator.clipboard.writeText(chromeCommand).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleLaunch = async () => {
    setLaunching(true);
    setConnectError(null);
    setLaunchSuccess(null);

    const result = await window.electronAPI.launchBrowser(port);
    if (result.success) {
      setLaunchSuccess(`Chrome launched on port ${port}! Open your Saudia tabs, then click Connect to Browser below.`);
      setTimeout(() => setLaunchSuccess(null), 10000);
    } else {
      setConnectError(`Failed to launch Chrome automatically: ${result.error || 'Unknown error'}`);
    }
    setLaunching(false);
  };

  const handleConnect = async () => {
    setConnecting(true);
    setConnectError(null);

    const result = await window.electronAPI.connectBrowser(port);

    if (result.success) {
      setAppState(prev => ({
        ...prev,
        browserConnected: true,
        tabCount: result.tabCount,
        port,
      }));
      if (result.tabCount === 0) {
        setConnectError(
          `Connected to Chrome but found 0 tabs. ` +
          `Make sure your Saudia booking tabs are open in the Chrome window ` +
          `launched with --remote-debugging-port=${port} (not your regular Chrome).`
        );
      }
    } else {
      setConnectError(result.error ?? 'Failed to connect to browser.');
    }

    setConnecting(false);
  };

  return (
    <div className="screen">
      <div className="screen-header">
        <div className="logo">✈</div>
        <h1>Shin Chan Automation</h1>
        <p className="step-label">Step 2 of 4 — Connect Browser</p>
      </div>

      <div className="card">
        <div className="captcha-instructions">

          {/* Step 1 — Launch Chrome */}
          <div className="captcha-step">
            <span className="captcha-num">1</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <span>Click to automatically launch Chrome with debugging enabled, or copy and run the command:</span>
              <div className="port-row" style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '8px 0' }}>
                <label htmlFor="cdp-port">Debug port:</label>
                <input
                  id="cdp-port"
                  type="number"
                  className="port-input"
                  value={port}
                  min={1024}
                  max={65535}
                  disabled={connecting || launching}
                  onChange={e => setPort(Number(e.target.value) || DEFAULT_PORT)}
                  style={{ width: '90px' }}
                />
                <span className="port-hint" style={{ opacity: 0.7, fontSize: '0.85em' }}>
                  Use a different port (e.g. 9223) to run a second automation in parallel.
                </span>
              </div>
              <div className="command-box">
                <span className="captcha-url">{chromeCommand}</span>
                <div style={{ display: 'flex', gap: '8px', flexShrink: 0, alignItems: 'center' }}>
                  <button
                    className="btn btn-primary"
                    style={{ padding: '6px 14px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '5px' }}
                    onClick={handleLaunch}
                    disabled={launching}
                    title="Automatically launch Chrome on this debugging port"
                  >
                    {launching ? 'Launching…' : '🚀 Launch Chrome'}
                  </button>
                  <button className="btn btn-outline btn-copy" onClick={handleCopy}>
                    {copied ? '✓ Copied' : 'Copy'}
                  </button>
                </div>
              </div>
              {launchSuccess && (
                <div style={{
                  marginTop: '8px',
                  padding: '8px 12px',
                  background: 'rgba(74, 222, 128, 0.1)',
                  border: '1px solid rgba(74, 222, 128, 0.25)',
                  borderRadius: '6px',
                  color: '#4ade80',
                  fontSize: '12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  <span>✓</span> {launchSuccess}
                </div>
              )}
            </div>
          </div>

          {/* Step 2 — Open Manage-ready tabs */}
          <div className="captcha-step">
            <span className="captcha-num">2</span>
            <span>
              In that Chrome window, open one Saudia <strong>“Manage booking”</strong> tab
              for each PNR you want done (saudia.com → <em>Manage</em>). Search each booking
              (enter PNR + last name → Continue) and leave each tab sitting on the
              <strong> loaded booking-details page</strong>.
            </span>
          </div>

          {/* Step 3 — Connect */}
          <div className="captcha-step">
            <span className="captcha-num">3</span>
            <span>
              Once all tabs are open and loaded, click <strong>Connect to Browser</strong> below.
            </span>
          </div>

        </div>

        {/* Error message */}
        {connectError && (
          <div className="launch-error" style={{ margin: '0 24px 16px' }}>
            {connectError}
          </div>
        )}

        {/* Success message */}
        {connected && tabCount > 0 && (
          <div className="launch-success" style={{ margin: '0 24px 16px' }}>
            Connected! Found <strong>{tabCount}</strong> tab{tabCount !== 1 ? 's' : ''} ready to process.
          </div>
        )}
      </div>

      <div className="screen-footer footer-split">
        <button className="btn btn-outline" onClick={onBack} disabled={connecting}>
          ← Back
        </button>

        {!connected || tabCount === 0 ? (
          <button
            className={`btn btn-primary ${connecting ? 'btn-disabled' : ''}`}
            onClick={handleConnect}
            disabled={connecting}
          >
            {connecting ? 'Connecting…' : connected ? 'Reconnect' : 'Connect to Browser'}
          </button>
        ) : (
          <div style={{ display: 'flex', gap: '12px' }}>
            <button
              className="btn btn-outline"
              onClick={handleConnect}
              disabled={connecting}
            >
              Reconnect
            </button>
            <button className="btn btn-primary" onClick={onNext}>
              Start Automation →
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default Screen2;
