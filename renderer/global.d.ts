import type { AutomationSummary } from './screens/Screen3';

export {};

interface ProgressUpdate {
  current: number;
  total: number;
  currentPnr: string;
}

declare global {
  interface Window {
    electronAPI: {
      // Dialogs
      openFile: (filters: { name: string; extensions: string[] }[]) => Promise<string | null>;
      openFolder: () => Promise<string | null>;

      // Booking list (PNR + surname input file)
      parseBookingList: (filePath: string) => Promise<{ pnr: string; lastName: string }[]>;

      // Reference Ticket list (Ticket No + Surname cross-reference)
      parseTicketList: (filePath: string) => Promise<{
        entries: any[];
        byTicketNo: any;
        filePath: string;
        activeCount?: number;
        redCount?: number;
      }>;

      // Browser
      detectBrowsers: () => Promise<{ name: string; executablePath: string; icon: string; userDataDir: string }[]>;
      launchBrowser:  (port: number) => Promise<{ success: boolean; error?: string }>;
      connectBrowser: (port: number) => Promise<{ success: boolean; tabCount: number; error?: string }>;

      // Full automation
      startAutomation: (config: {
        excelTemplatePath: string;
        outputFolderPath: string;
        fileCode: string;
        runMode?: 'fresh' | 'append';
        ticketListPath?: string | null;
        bookingListPath?: string | null;
      }) => Promise<{ success: boolean }>;
      pauseAutomation:  () => void;
      resumeAutomation: () => void;
      stopAutomation:   () => void;

      // Tab Auto-Fill
      startTabFill: (config: { ticketListPath: string; startSNo: number; port?: number }) => Promise<{
        filledCount: number;
        skippedRedCount: number;
        alreadyFilledTabs: number;
        lastFilledSNo: number | null;
        nextSNo: number | null;
        completedAllTickets: boolean;
        stopped: boolean;
      }>;
      stopTabFill: () => void;
      closeAllTabs: (port: number) => Promise<{ closed: number; failed: number; newTabUrl: string }>;
      dedupeTabs: (port: number, ticketListPath?: string | null) => Promise<{
        totalChecked: number;
        uniquePnrs: number;
        closedCount: number;
        remainingTabs: number;
        stuckClosed: number;
        stuckFile: string | null;
      }>;
      clearBrowserData: (port: number) => Promise<{
        cookiesCleared: boolean;
        cacheCleared: boolean;
        originsCleared: string[];
        errors: string[];
      }>;
      openLogFile: () => Promise<string | null>;
      writeLog: (msg: string) => void;

      // Shell
      openPath: (filePath: string) => Promise<void>;

      // Event listeners
      onLog:      (cb: (message: string) => void)       => (() => void);
      onProgress: (cb: (update: ProgressUpdate) => void) => (() => void);
      onDone:     (cb: (summary: AutomationSummary) => void) => (() => void);
    };
  }
}
