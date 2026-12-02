import { contextBridge, ipcRenderer } from 'electron';
import type { AutomationSummary, ProgressUpdate } from '../automation/runAutomation';

contextBridge.exposeInMainWorld('electronAPI', {
  // ── Dialogs ────────────────────────────────────────────────────────────────
  openFile: (filters: { name: string; extensions: string[] }[]): Promise<string | null> =>
    ipcRenderer.invoke('dialog:openFile', filters),

  openFolder: (): Promise<string | null> =>
    ipcRenderer.invoke('dialog:openFolder'),

  // ── Booking list (PNR + surname input file) ──────────────────────────────────
  parseBookingList: (filePath: string): Promise<import('../automation/readBookingList').BookingEntry[]> =>
    ipcRenderer.invoke('bookinglist:parse', filePath),

  // ── Reference Ticket list (Ticket No + Surname cross-reference) ──────────────
  parseTicketList: (filePath: string): Promise<import('../automation/readTicketList').TicketListResult> =>
    ipcRenderer.invoke('ticketlist:parse', filePath),

  // ── Word parsing ───────────────────────────────────────────────────────────
  parseWordFile: (filePath: string): Promise<import('../automation/groupPassengers').ParseResult> =>
    ipcRenderer.invoke('word:parse', filePath),

  // ── Browser ────────────────────────────────────────────────────────────────
  detectBrowsers: (): Promise<import('./browserDetect').DetectedBrowser[]> =>
    ipcRenderer.invoke('browser:detect'),

  launchBrowser: (port: number): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browser:launch', port),

  connectBrowser: (port: number): Promise<{ success: boolean; tabCount: number; saudiaCount: number; error?: string }> =>
    ipcRenderer.invoke('browser:connect', port),

  // ── Full automation ────────────────────────────────────────────────────────
  startAutomation: (config: {
    excelTemplatePath: string;
    outputFolderPath: string;
    fileCode: string;
    runMode?: 'fresh' | 'append';
    ticketListPath?: string | null;
    bookingListPath?: string | null;
  }): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('automation:start', config),

  pauseAutomation:  (): void => ipcRenderer.send('automation:pause'),
  resumeAutomation: (): void => ipcRenderer.send('automation:resume'),
  stopAutomation:   (): void => ipcRenderer.send('automation:stop'),

  // ── Tab Auto-Fill ──────────────────────────────────────────────────────────
  startTabFill: (config: { ticketListPath: string; startSNo: number; port?: number }): Promise<import('../automation/tabFiller').TabFillResult> =>
    ipcRenderer.invoke('tabfill:start', config),
  stopTabFill: (): void => ipcRenderer.send('tabfill:stop'),
  closeAllTabs: (port: number): Promise<import('../automation/browserManager').CloseAllResult> =>
    ipcRenderer.invoke('tabs:closeAll', port),
  dedupeTabs: (port: number, ticketListPath?: string | null): Promise<import('../automation/tabFiller').DedupeResult> =>
    ipcRenderer.invoke('tabfill:dedupe', port, ticketListPath),
  clearBrowserData: (port: number): Promise<import('../automation/cdpRaw').ClearDataResult> =>
    ipcRenderer.invoke('browser:clearData', port),

  // ── Log file ───────────────────────────────────────────────────────────────
  openLogFile: (): Promise<string | null> => ipcRenderer.invoke('logs:open'),
  writeLog: (msg: string): void => ipcRenderer.send('log:write', msg),

  // ── Shell ──────────────────────────────────────────────────────────────────
  openPath: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('shell:openPath', filePath),

  // ── Event listeners (return unsubscribe fn) ────────────────────────────────
  onLog: (cb: (message: string) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, msg: string) => cb(msg);
    ipcRenderer.on('automation:log', handler);
    return () => ipcRenderer.removeListener('automation:log', handler);
  },

  onProgress: (cb: (update: ProgressUpdate) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, update: ProgressUpdate) => cb(update);
    ipcRenderer.on('automation:progress', handler);
    return () => ipcRenderer.removeListener('automation:progress', handler);
  },

  onDone: (cb: (summary: AutomationSummary) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, summary: AutomationSummary) => cb(summary);
    ipcRenderer.on('automation:done', handler);
    return () => ipcRenderer.removeListener('automation:done', handler);
  },
});
