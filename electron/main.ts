import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { readWordFile } from '../automation/readWord';
import { groupPassengers } from '../automation/groupPassengers';
import { readBookingList } from '../automation/readBookingList';
import { readTicketList } from '../automation/readTicketList';
import { detectBrowsers } from './browserDetect';
import { connectToBrowser, closeAllTabsAndOpenFresh } from '../automation/browserManager';
import { clearCookiesAndCache } from '../automation/cdpRaw';
import { initFileLog, fileLog, getLogDir, getLogFilePath } from '../automation/fileLog';
import {
  runAutomation,
  requestPause,
  requestResume,
  requestStop,
} from '../automation/runAutomation';
import { fillOpenTabs, requestStopFill, closeDuplicatePnrTabs } from '../automation/tabFiller';

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 800,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    title: 'Doraemon Automation',
    icon: path.join(__dirname, '../../assets/doraemon_icon.ico'),
    show: false,
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow!.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  initFileLog(path.join(app.getPath('userData'), 'logs'), app.getVersion());
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ── Dialog handlers ───────────────────────────────────────────────────────────

ipcMain.handle(
  'dialog:openFile',
  async (_event, filters: { name: string; extensions: string[] }[]) => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters,
    });
    return result.canceled ? null : result.filePaths[0];
  }
);

ipcMain.handle('dialog:openFolder', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
  });
  return result.canceled ? null : result.filePaths[0];
});

// ── Word parsing ──────────────────────────────────────────────────────────────

ipcMain.handle('word:parse', async (_event, filePath: string) => {
  const passengers = await readWordFile(filePath);
  return groupPassengers(passengers);
});

// ── Booking list parsing (PNR + surname, deduped) ─────────────────────────────

ipcMain.handle('bookinglist:parse', async (_event, filePath: string) => {
  return readBookingList(filePath);
});

// ── Reference Ticket List parsing ───────────────────────────────────────────

ipcMain.handle('ticketlist:parse', async (_event, filePath: string) => {
  return readTicketList(filePath);
});

// ── Browser detection ─────────────────────────────────────────────────────────

ipcMain.handle('browser:detect', () => detectBrowsers());

// ── Launch Chrome via command ─────────────────────────────────────────────────

ipcMain.handle('browser:launch', async (_event, port: number = 9222) => {
  try {
    const browsers = detectBrowsers();
    const chrome = browsers.find(b => b.name === 'Google Chrome') || browsers[0];
    const exe = chrome?.executablePath || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

    const PROFILE_BASE = 'C:\\chrome-automation-profile';
    const profileDir = port === 9222 ? PROFILE_BASE : `${PROFILE_BASE}-${port}`;

    if (!fs.existsSync(profileDir)) {
      fs.mkdirSync(profileDir, { recursive: true });
    }

    // Launch through `cmd /c start` so Chrome is NOT a child of this app.
    // (A plain detached spawn still records the app as Chrome's parent, so
    // killing/restarting the app's process tree would close Chrome and every tab.)
    // cmd exits immediately after `start`, leaving Chrome fully independent.
    const child = spawn('cmd.exe', [
      '/d', '/c',
      `start "" "${exe}" --remote-debugging-port=${port} --user-data-dir="${profileDir}"`,
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    });

    child.unref();

    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
});

// ── Connect to running Chrome via CDP ─────────────────────────────────────────

ipcMain.handle('browser:connect', async (_event, port: number = 9222) => {
  try {
    const { total, saudia } = await connectToBrowser(port);
    return { success: true, tabCount: total, saudiaCount: saudia };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const hint = message.includes('ECONNREFUSED')
      ? ` Make sure Chrome is running with --remote-debugging-port=${port}.`
      : '';
    return { success: false, tabCount: 0, saudiaCount: 0, error: message + hint };
  }
});

// ── Full automation run ───────────────────────────────────────────────────────

ipcMain.handle(
  'automation:start',
  async (event, config: {
    excelTemplatePath: string;
    outputFolderPath: string;
    fileCode: string;
    runMode?: 'fresh' | 'append';
    ticketListPath?: string | null;
    bookingListPath?: string | null;
  }) => {
    const send = (channel: string, data?: unknown) => {
      if (channel === 'automation:log') { console.log(String(data)); fileLog(String(data)); }
      if (!event.sender.isDestroyed()) event.sender.send(channel, data);
    };

    // Fire and forget — progress comes via events
    runAutomation(
      config,
      (msg) => send('automation:log', msg),
      (progress) => send('automation:progress', progress),
      (summary) => send('automation:done', summary)
    ).catch(err => {
      send('automation:log', `FATAL: ${err instanceof Error ? err.message : String(err)}`);
    });

    return { success: true };
  }
);

ipcMain.on('automation:pause',  () => requestPause());
ipcMain.on('automation:resume', () => requestResume());
ipcMain.on('automation:stop',   () => requestStop());

// ── Tab Auto-Fill run ─────────────────────────────────────────────────────────

ipcMain.handle(
  'tabfill:start',
  async (event, config: { ticketListPath: string; startSNo: number; port?: number }) => {
    const send = (channel: string, data?: unknown) => {
      if (channel === 'automation:log') { console.log(String(data)); fileLog(String(data)); }
      if (!event.sender.isDestroyed()) event.sender.send(channel, data);
    };

    fileLog(`[autofill] Start from S.No ${config.startSNo} on port ${config.port}`);
    try {
      return await fillOpenTabs(
        config.ticketListPath,
        config.startSNo,
        (msg) => send('automation:log', msg),
        (progress) => send('automation:progress', progress),
        config.port
      );
    } catch (err) {
      fileLog(`❌ Auto-Fill failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }
);

ipcMain.on('tabfill:stop', () => requestStopFill());

ipcMain.handle(
  'tabs:closeAll',
  async (event, port: number) => {
    const log = (msg: string) => {
      console.log(msg);
      fileLog(msg);
      if (!event.sender.isDestroyed()) event.sender.send('automation:log', msg);
    };
    return closeAllTabsAndOpenFresh(port, log);
  }
);

ipcMain.handle(
  'tabfill:dedupe',
  async (event, port: number, ticketListPath?: string | null) => {
    const send = (channel: string, data?: unknown) => {
      if (channel === 'automation:log') { console.log(String(data)); fileLog(String(data)); }
      if (!event.sender.isDestroyed()) event.sender.send(channel, data);
    };
    fileLog(`[clean] Close Duplicate Tabs on port ${port}`);
    try {
      return await closeDuplicatePnrTabs(port, (msg) => send('automation:log', msg), ticketListPath);
    } catch (err) {
      fileLog(`❌ Cleaning failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }
);

// ── Clear cookies & cache in the automation Chrome ────────────────────────────

ipcMain.handle(
  'browser:clearData',
  async (event, port: number) => {
    const log = (msg: string) => {
      console.log(msg);
      fileLog(msg);
      if (!event.sender.isDestroyed()) event.sender.send('automation:log', msg);
    };
    log(`──────────────────────────────────────────`);
    log(`🍪 Clearing cookies, site data & cache in Chrome on port ${port}…`);
    const res = await clearCookiesAndCache(port, log);
    if (res.errors.length) log(`   ⚠️ Some items could not be cleared: ${res.errors.join(' | ')}`);
    log(`✅ Done. Reload a Saudia tab (or open new ones) to start with a fresh session.`);
    return res;
  }
);

// ── Log file ──────────────────────────────────────────────────────────────────

ipcMain.handle('logs:open', async () => {
  const file = getLogFilePath();
  if (file && fs.existsSync(file)) shell.showItemInFolder(file);
  else if (getLogDir()) await shell.openPath(getLogDir()!);
  return file;
});

ipcMain.on('log:write', (_event, msg: string) => fileLog(`[ui] ${msg}`));

// ── Open a file/folder in the OS default app ──────────────────────────────────

ipcMain.handle('shell:openPath', async (_event, filePath: string) => {
  await shell.openPath(filePath);
});
