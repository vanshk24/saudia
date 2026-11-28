import React from 'react';
import { AppState } from '../App';

type Props = {
  appState: AppState;
  setAppState: React.Dispatch<React.SetStateAction<AppState>>;
  onNext: () => void;
};

const Screen1: React.FC<Props> = ({ appState, setAppState, onNext }) => {
  const handleSelectExcelTemplate = async () => {
    const filePath = await window.electronAPI.openFile([
      { name: 'Excel Files', extensions: ['xlsx'] },
    ]);
    if (filePath) {
      setAppState(prev => ({ ...prev, excelTemplatePath: filePath }));
    }
  };

  const handleSelectTicketList = async () => {
    const filePath = await window.electronAPI.openFile([
      { name: 'Excel Files', extensions: ['xlsx'] },
    ]);
    if (filePath) {
      try {
        const parsed = await window.electronAPI.parseTicketList(filePath);
        setAppState(prev => ({
          ...prev,
          ticketListPath: filePath,
          ticketListCount: parsed?.entries?.length || 0,
        }));
      } catch {
        setAppState(prev => ({
          ...prev,
          ticketListPath: filePath,
          ticketListCount: 0,
        }));
      }
    }
  };

  const handleSelectOutputFolder = async () => {
    const folderPath = await window.electronAPI.openFolder();
    if (folderPath) {
      setAppState(prev => ({ ...prev, outputFolderPath: folderPath }));
    }
  };

  const canProceed =
    appState.fileCode.trim().length > 0 &&
    appState.excelTemplatePath !== null &&
    appState.outputFolderPath !== null;

  const basename = (fullPath: string) =>
    fullPath.replace(/\\/g, '/').split('/').pop() ?? fullPath;

  return (
    <div className="screen">
      <div className="screen-header">
        <div className="logo">✈</div>
        <h1>Saudia Automation</h1>
        <p className="step-label">Step 1 of 4 — Select Files & Mode</p>
      </div>

      <div className="card">
        {/* Mode selection row */}
        <div className="file-row" style={{ alignItems: 'center' }}>
          <div className="file-info">
            <span className="file-label">Operation Mode</span>
            <span className="file-path" style={{ color: '#94a3b8', fontSize: '12px' }}>
              {appState.runMode === 'append'
                ? 'Appends rows into existing output file, continuing from the last S.No.'
                : 'Creates a fresh output file from template starting at S.No. 1'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
            <button
              type="button"
              className={`btn ${appState.runMode === 'fresh' ? 'btn-primary' : 'btn-outline'}`}
              style={{ padding: '6px 14px', fontSize: '12px', minWidth: '100px' }}
              onClick={() => setAppState(prev => ({ ...prev, runMode: 'fresh' }))}
            >
              Fresh Start
            </button>
            <button
              type="button"
              className={`btn ${appState.runMode === 'append' ? 'btn-primary' : 'btn-outline'}`}
              style={{ padding: '6px 14px', fontSize: '12px', minWidth: '120px' }}
              onClick={() => setAppState(prev => ({ ...prev, runMode: 'append' }))}
            >
              Continue / Append
            </button>
          </div>
        </div>

        <div className="divider" />

        {/* File code row */}
        <div className="file-row">
          <div className="file-info">
            <span className="file-label">File Code</span>
            <span className="file-path" style={{ color: '#888', fontSize: '12px' }}>
              This becomes the Excel title and filename (e.g. LPC-SV871-16MAY)
            </span>
          </div>
          <input
            className="code-input"
            type="text"
            placeholder="e.g. LPC-SV871-16MAY"
            value={appState.fileCode}
            onChange={e =>
              setAppState(prev => ({ ...prev, fileCode: e.target.value }))
            }
            spellCheck={false}
          />
        </div>

        <div className="divider" />

        {/* Excel template row */}
        <div className="file-row">
          <div className="file-info">
            <span className="file-label">Excel Template</span>
            <span className={`file-path ${appState.excelTemplatePath ? 'path-selected' : 'path-empty'}`}>
              {appState.excelTemplatePath ? basename(appState.excelTemplatePath) : 'No template selected'}
            </span>
            {appState.excelTemplatePath && (
              <span className="file-full-path" title={appState.excelTemplatePath}>
                {appState.excelTemplatePath}
              </span>
            )}
          </div>
          <button className="btn btn-outline" onClick={handleSelectExcelTemplate}>
            Select .xlsx
          </button>
        </div>

        <div className="divider" />

        {/* Reference Ticket List row (Optional) */}
        <div className="file-row">
          <div className="file-info">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="file-label">Reference Ticket List</span>
              <span style={{ fontSize: '11px', color: '#60a5fa', background: 'rgba(96,165,250,0.12)', padding: '2px 8px', borderRadius: '4px', fontWeight: 500 }}>
                Optional
              </span>
            </div>
            <span className={`file-path ${appState.ticketListPath ? 'path-selected' : 'path-empty'}`}>
              {appState.ticketListPath
                ? `${basename(appState.ticketListPath)} (${appState.ticketListCount > 0 ? `${appState.ticketListCount} tickets loaded` : 'Loaded'})`
                : 'Auto-resolves exact surnames & fixes 1-2 digit mismatches'}
            </span>
            {appState.ticketListPath && (
              <span className="file-full-path" title={appState.ticketListPath}>
                {appState.ticketListPath}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button className="btn btn-outline" onClick={handleSelectTicketList}>
              {appState.ticketListPath ? 'Change .xlsx' : 'Select Ticket List'}
            </button>
            {appState.ticketListPath && (
              <button
                className="btn btn-outline"
                style={{ color: '#f87171', padding: '0 10px', fontSize: '12px' }}
                onClick={() => setAppState(prev => ({ ...prev, ticketListPath: null, ticketListCount: 0 }))}
                title="Remove reference ticket list"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        <div className="divider" />

        {/* Output folder row */}
        <div className="file-row">
          <div className="file-info">
            <span className="file-label">Output Folder</span>
            <span className={`file-path ${appState.outputFolderPath ? 'path-selected' : 'path-empty'}`}>
              {appState.outputFolderPath ? basename(appState.outputFolderPath) : 'No folder selected'}
            </span>
            {appState.outputFolderPath && (
              <span className="file-full-path" title={appState.outputFolderPath}>
                {appState.outputFolderPath}
              </span>
            )}
          </div>
          <button className="btn btn-outline" onClick={handleSelectOutputFolder}>
            Select Folder
          </button>
        </div>
      </div>

      <div className="status-bar">
        {canProceed ? (
          <span className="status-ready">
            ✓ Ready in {appState.runMode === 'append' ? 'Continue/Append' : 'Fresh Start'} mode
            {appState.ticketListPath ? ' (with reference ticket list)' : ''}
          </span>
        ) : (
          <span className="status-pending">Enter a file code and select the template and output folder</span>
        )}
      </div>

      <div className="screen-footer">
        <button
          className={`btn btn-primary ${canProceed ? '' : 'btn-disabled'}`}
          onClick={onNext}
          disabled={!canProceed}
        >
          Next →
        </button>
      </div>
    </div>
  );
};

export default Screen1;
