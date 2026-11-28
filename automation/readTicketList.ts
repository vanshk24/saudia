import ExcelJS from 'exceljs';
import fs from 'fs';

export interface TicketListEntry {
  ticketNo: string;       // Normalized digits only, e.g. "0652200824997"
  rawTicketNo: string;    // Original value as written in sheet
  lastName: string;       // Exact surname, e.g. "SAN PEDRO", "SABINO"
  fullName?: string;      // Full name if present, e.g. "SAN PEDRO Jollie"
  origNo?: string;        // e.g. "281"
  travelClass?: string;   // e.g. "O", "Y"
  rowNumber: number;
}

export interface TicketListResult {
  entries: TicketListEntry[];
  byTicketNo: Map<string, TicketListEntry>;
  filePath: string;
}

/**
 * Normalizes a ticket number: strips hyphens, spaces, and non-alphanumeric chars,
 * leaving pure uppercase digits/characters (typically 13 digits, starting with 065).
 */
export function normalizeTicketNumber(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'object' && raw !== null && 'result' in (raw as Record<string, unknown>)) {
    raw = (raw as Record<string, unknown>).result;
  }
  return String(raw).replace(/[\s\-_]/g, '').trim().toUpperCase();
}

/**
 * Extracts the leading all-caps block-letter surname from a full name string,
 * e.g. "SAN PEDRO Jollie" -> "SAN PEDRO"
 *      "SANTOS Anna Bianca J" -> "SANTOS"
 *      "SABINO Melanie" -> "SABINO"
 */
export function extractBlockLetterSurname(fullName: string): string {
  if (!fullName) return '';
  const trimmed = fullName.trim();
  // Words at the start that are uppercase (letters, spaces, hyphens, apostrophes)
  // before the first word in Title Case or lowercase
  const m = trimmed.match(/^([A-Z\s\-']{2,})\b(?=\s+[A-Z][a-z]|\s*$)/);
  if (m) {
    const candidate = m[1].trim();
    if (candidate.length >= 2) return candidate;
  }
  // Fallback: take first word if all uppercase
  const firstWord = trimmed.split(/\s+/)[0];
  if (firstWord && /^[A-Z\-']{2,}$/.test(firstWord)) {
    return firstWord;
  }
  return '';
}

/**
 * Reads an Excel ticket list file (e.g. SV871_26NOV_271-300_Ticket_List.xlsx).
 * Automatically detects header columns and parses all passenger entries.
 */
export async function readTicketList(filePath: string): Promise<TicketListResult> {
  const result: TicketListResult = {
    entries: [],
    byTicketNo: new Map(),
    filePath,
  };

  if (!filePath || !fs.existsSync(filePath)) {
    return result;
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const worksheet =
    workbook.getWorksheet('Ticket List') ??
    workbook.getWorksheet('Sheet1') ??
    workbook.getWorksheet(1);

  if (!worksheet) return result;

  let headerRowIdx = -1;
  let ticketCol = -1;
  let lastNameCol = -1;
  let fullNameCol = -1;
  let origNoCol = -1;
  let classCol = -1;

  // Scan the first 25 rows to identify the header row
  for (let r = 1; r <= Math.min(25, worksheet.rowCount); r++) {
    const row = worksheet.getRow(r);
    let foundTicket = false;
    let foundName = false;

    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const val = String(cell.value || '').trim().toLowerCase();
      if (/ticket(?:\s*no|\s*number)?|^tkt$|^tktt$/i.test(val)) {
        foundTicket = true;
        ticketCol = colNumber;
      } else if (/last\s*name|surname/i.test(val)) {
        foundName = true;
        lastNameCol = colNumber;
      } else if (/full\s*name/i.test(val)) {
        foundName = true;
        fullNameCol = colNumber;
      } else if (/orig(?:\s*no)?/i.test(val)) {
        origNoCol = colNumber;
      } else if (/class/i.test(val)) {
        classCol = colNumber;
      }
    });

    if (foundTicket && foundName) {
      headerRowIdx = r;
      break;
    }
  }

  if (headerRowIdx === -1 || ticketCol === -1) {
    // Fallback: look for column that contains 13-digit numbers starting with 065
    for (let r = 1; r <= Math.min(15, worksheet.rowCount); r++) {
      const row = worksheet.getRow(r);
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const val = normalizeTicketNumber(cell.value);
        if (/^065\d{10}$/.test(val)) {
          ticketCol = colNumber;
          headerRowIdx = Math.max(1, r - 1);
        }
      });
      if (ticketCol !== -1) break;
    }
    if (lastNameCol === -1 && fullNameCol === -1) {
      // Default common columns: Ticket=2, LastName=3, FullName=4, OrigNo=5, Class=6
      lastNameCol = ticketCol === 2 ? 3 : 2;
    }
  }

  const lastRow = worksheet.rowCount;
  for (let r = headerRowIdx + 1; r <= lastRow; r++) {
    const row = worksheet.getRow(r);
    const rawTicket = row.getCell(ticketCol).value;
    const normTicket = normalizeTicketNumber(rawTicket);

    if (!normTicket || normTicket.length < 6) {
      continue; // empty row or not a ticket row
    }

    let lastName = '';
    if (lastNameCol !== -1) {
      lastName = String(row.getCell(lastNameCol).value || '').trim();
    }

    let fullName = '';
    if (fullNameCol !== -1) {
      fullName = String(row.getCell(fullNameCol).value || '').trim();
    }

    // If lastName is empty but fullName is present, extract leading block letters
    if (!lastName && fullName) {
      lastName = extractBlockLetterSurname(fullName);
    }

    const origNo = origNoCol !== -1 ? String(row.getCell(origNoCol).value || '').trim() : '';
    const travelClass = classCol !== -1 ? String(row.getCell(classCol).value || '').trim() : '';

    if (normTicket && (lastName || fullName)) {
      const entry: TicketListEntry = {
        ticketNo: normTicket,
        rawTicketNo: String(rawTicket || normTicket).trim(),
        lastName: lastName.toUpperCase(),
        fullName: fullName || undefined,
        origNo: origNo || undefined,
        travelClass: travelClass || undefined,
        rowNumber: r,
      };

      result.entries.push(entry);
      // Map by normalized ticket for fast lookup
      if (!result.byTicketNo.has(normTicket)) {
        result.byTicketNo.set(normTicket, entry);
      }
    }
  }

  return result;
}
