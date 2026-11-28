import React, { useState } from 'react';
import { AppState } from '../App';

type Props = {
  appState: AppState;
  setAppState: React.Dispatch<React.SetStateAction<AppState>>;
  onNext: () => void;
};

const Screen1: React.FC<Props> = ({ appState, setAppState, onNext }) => {
  const [dragOverTicketList, setDragOverTicketList] = useState(false);
  const [dragOverTemplate, setDragOverTemplate] = useState(false);

  const basename = (fullPath: string) =>
    fullPath.replace(/\\/g, '/').split('/').pop() ?? fullPath;

  const dirname = (fullPath: string) => {
    const norm = fullPath.replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    if (idx <= 0) return fullPath;
    return fullPath.slice(0, idx);
  };

  const applyExcelFile = (filePath: string, modeOverride?: 'fresh' | 'append') => {
    const activeMode = modeOverride ?? appState.runMode;
    if (activeMode === 'append') {
      const nameNoExt = basename(filePath).replace(/\.xlsx$/i, '');
      const folder = dirname(filePath);
      setAppState(prev => ({
        ...prev,
        excelTemplatePath: filePath,
        fileCode: nameNoExt,
        outputFolderPath: folder,
      }));
    } else {
      setAppState(prev => ({ ...prev, excelTemplatePath: filePath }));
    }
  };

  const applyTicketListFile = async (filePath: string) => {
    try {
      const parsed = await window.electronAPI.parseTicketList(filePath);
      setAppState(prev => ({
        ...prev,
        ticketListPath: filePath,
        ticketListCount: parsed?.entries?.length || 0,
        ticketListActiveCount: parsed?.activeCount ?? (parsed?.entries?.length || 0),
        ticketListRedCount: parsed?.redCount ?? 0,
        fillStartSNo: 1,
      }));
    } catch {
      setAppState(prev => ({
        ...prev,
        ticketListPath: filePath,
        ticketListCount: 0,
        ticketListActiveCount: 0,
        ticketListRedCount: 0,
        fillStartSNo: 1,
      }));
    }
  };

  const handleSelectExcelTemplate = async () => {
    const filePath = await window.electronAPI.openFile([
      { name: 'Excel Files', extensions: ['xlsx'] },
    ]);
    if (filePath) applyExcelFile(filePath);
  };

  const handleSelectTicketList = async () => {
    const filePath = await window.electronAPI.openFile([
      { name: 'Excel Files', extensions: ['xlsx'] },
    ]);
    if (filePath) await applyTicketListFile(filePath);
  };

  const handleSelectOutputFolder = async () => {
    const folderPath = await window.electronAPI.openFolder();
    if (folderPath) {
      setAppState(prev => ({ ...prev, outputFolderPath: folderPath }));
    }
  };

  const handleModeSwitch = (newMode: 'fresh' | 'append') => {
    setAppState(prev => {
      const updated = { ...prev, runMode: newMode };
      if (newMode === 'append' && prev.excelTemplatePath) {
        updated.fileCode = basename(prev.excelTemplatePath).replace(/\.xlsx$/i, '');
        updated.outputFolderPath = dirname(prev.excelTemplatePath);
      }
      return updated;
    });
  };

  const handleDropFile = async (
    e: React.DragEvent<HTMLDivElement>,
    target: 'template' | 'ticketList'
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverTemplate(false);
    setDragOverTicketList(false);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const filePath: string | undefined = (file as unknown as { path?: string }).path;
    if (!filePath || !filePath.toLowerCase().endsWith('.xlsx')) return;

    if (target === 'template') {
      applyExcelFile(filePath);
    } else {
      await applyTicketListFile(filePath);
    }
  };

  const canProceed =
    appState.fileCode.trim().length > 0 &&
    appState.excelTemplatePath !== null &&
    appState.outputFolderPath !== null;

  return (
    <div className="screen">
      <div className="screen-header">
        <div className="logo">✈</div>
        <h1>Shin Chan Automation</h1>
        <p className="step-label">Step 1 of 4 — Select Files &amp; Mode</p>
      </div>

      <div className="card">
        {/* Mode selection row */}
        <div className="file-row" style={{ alignItems: 'center' }}>
          <div className="file-info">
            <span className="file-label">Operation Mode</span>
            <span className="file-path" style={{ color: '#94a3b8', fontSize: '12px' }}>
              {appState.runMode === 'append'
                ? 'Appends rows into your existing Excel file (auto-detects name & folder)'
                : 'Creates a fresh output file from template starting at S.No. 1'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
            <button
              type="button"
              className={`btn ${appState.runMode === 'fresh' ? 'btn-primary' : 'btn-outline'}`}
              style={{ padding: '6px 14px', fontSize: '12px', minWidth: '100px' }}
              onClick={() => handleModeSwitch('fresh')}
            >
              Fresh Start
            </button>
            <button
              type="button"
              className={`btn ${appState.runMode === 'append' ? 'btn-primary' : 'btn-outline'}`}
              style={{ padding: '6px 14px', fontSize: '12px', minWidth: '120px' }}
              onClick={() => handleModeSwitch('append')}
            >
              Continue / Append
            </button>
          </div>
        </div>

        <div className="divider" />

        {/* Excel template OR Existing Output File (with Drag & Drop) */}
        <div
          className="file-row"
          onDragOver={e => { e.preventDefault(); setDragOverTemplate(true); }}
          onDragLeave={() => setDragOverTemplate(false)}
          onDrop={e => handleDropFile(e, 'template')}
          style={{
            border: dragOverTemplate ? '2px dashed #60a5fa' : '2px dashed transparent',
            borderRadius: '8px',
            padding: '6px 8px',
            background: dragOverTemplate ? 'rgba(96, 165, 250, 0.08)' : 'transparent',
            transition: 'all 0.15s ease',
          }}
        >
          <div className="file-info">
            <span className="file-label">
              {appState.runMode === 'append' ? 'Existing Output File' : 'Excel Template'}
            </span>
            <span className={`file-path ${appState.excelTemplatePath ? 'path-selected' : 'path-empty'}`}>
              {appState.excelTemplatePath
                ? basename(appState.excelTemplatePath)
                : (appState.runMode === 'append'
                    ? 'Drag & drop or select the .xlsx file you want to continue'
                    : 'Drag & drop or select template .xlsx')}
            </span>
            {appState.excelTemplatePath && (
              <span className="file-full-path" title={appState.excelTemplatePath}>
                {appState.excelTemplatePath}
              </span>
            )}
          </div>
          <button className="btn btn-outline" onClick={handleSelectExcelTemplate}>
            {appState.runMode === 'append' ? 'Select File' : 'Select .xlsx'}
          </button>
        </div>

        <div className="divider" />

        {/* File code row (auto-filled in append mode) */}
        <div className="file-row">
          <div className="file-info">
            <span className="file-label">File Code</span>
            <span className="file-path" style={{ color: '#888', fontSize: '12px' }}>
              {appState.runMode === 'append'
                ? 'Auto-detected from existing file name (no need to re-type)'
                : 'This becomes the Excel title and filename (e.g. LPC-SV871-16MAY)'}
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

        {/* Reference Ticket List row (Drag & Drop Zone) */}
        <div
          onDragOver={e => { e.preventDefault(); setDragOverTicketList(true); }}
          onDragLeave={() => setDragOverTicketList(false)}
          onDrop={e => handleDropFile(e, 'ticketList')}
          style={{
            border: dragOverTicketList ? '2px dashed #60a5fa' : '2px dashed rgba(148, 163, 184, 0.35)',
            borderRadius: '10px',
            padding: '12px 14px',
            background: dragOverTicketList ? 'rgba(96, 165, 250, 0.1)' : 'rgba(15, 23, 42, 0.25)',
            transition: 'all 0.15s ease',
            margin: '4px 0',
          }}
        >
          <div className="file-row" style={{ padding: 0 }}>
            <div className="file-info">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span className="file-label">Reference Ticket List</span>
                <span style={{ fontSize: '11px', color: '#60a5fa', background: 'rgba(96,165,250,0.12)', padding: '2px 8px', borderRadius: '4px', fontWeight: 500 }}>
                  Drag &amp; Drop .xlsx
                </span>
              </div>
              <span className={`file-path ${appState.ticketListPath ? 'path-selected' : 'path-empty'}`}>
                {appState.ticketListPath
                  ? `${basename(appState.ticketListPath)} (${appState.ticketListActiveCount} active, ${appState.ticketListRedCount} red skipped)`
                  : 'Drop your Ticket List .xlsx here — used for Auto-Fill & Surname verification'}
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
                  onClick={() =>
                    setAppState(prev => ({
                      ...prev,
                      ticketListPath: null,
                      ticketListCount: 0,
                      ticketListActiveCount: 0,
                      ticketListRedCount: 0,
                    }))
                  }
                  title="Remove reference ticket list"
                >
                  ✕
                </button>
              )}
            </div>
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
            {appState.ticketListPath ? ` (${appState.ticketListActiveCount} active tickets)` : ''}
          </span>
        ) : (
          <span className="status-pending">
            {appState.runMode === 'append'
              ? 'Select or drop your existing .xlsx output file to continue'
              : 'Enter a file code and select the template and output folder'}
          </span>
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
