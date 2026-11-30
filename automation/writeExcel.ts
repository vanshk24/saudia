import ExcelJS from 'exceljs';
import path from 'path';
import fs from 'fs';
import type { PassengerData } from './saudiaBot';

// ── Column layout — 14 cols matching the user's actual template ───────────────
//
//  Row 1  →  Title (merged A1:N1) — preserved from template
//  Row 2  →  Headers              — preserved from template
//  Row 3+ →  Data rows written by automation
//
// Col:  1       2     3          4        5     6    7         8     9    10          11        12      13           14
//       S.No.   PNR   Last Name  First T  From  To   Second T  From  To   Full Name   FF. No.   Class   Ticket No.   PP No.

const DATA_START_ROW = 3;   // first data row (row 1 = title, row 2 = headers)
const TOTAL_COLS     = 14;

// ── ExcelWriter ───────────────────────────────────────────────────────────────

export class ExcelWriter {
  private workbook:   ExcelJS.Workbook;
  private worksheet!: ExcelJS.Worksheet;
  private nextRow:    number = DATA_START_ROW;
  private serial:     number = 1;
  readonly outputPath: string;

  constructor(outputPath: string) {
    this.workbook   = new ExcelJS.Workbook();
    this.outputPath = outputPath;
  }

  /**
   * Initializes the ExcelWriter in either 'fresh' or 'append' mode.
   * - fresh: copies the template to outputPath, clears old data rows, sets S.No.=1, nextRow=3.
   * - append: opens existing output file, finds the last data row and highest S.No.,
   *           and continues writing sequentially from the next row.
   */
  async init(
    templatePath: string,
    fileCode: string,
    mode: 'fresh' | 'append' = 'fresh'
  ): Promise<{ resumedFromSerial: number; resumedFromRow: number }> {
    if (mode === 'append' && fs.existsSync(this.outputPath)) {
      // Load existing output file directly
      await this.workbook.xlsx.readFile(this.outputPath);
      this.worksheet =
        this.workbook.getWorksheet('Sheet1') ??
        this.workbook.getWorksheet(1) ??
        this.workbook.addWorksheet('Sheet1');

      // Find the last row with actual data
      let lastDataRow = DATA_START_ROW - 1;
      let highestSerial = 0;

      for (let r = DATA_START_ROW; r <= this.worksheet.rowCount; r++) {
        const row = this.worksheet.getRow(r);
        const sNoVal = row.getCell(1).value;
        const pnrVal = row.getCell(2).value;
        const nameVal = row.getCell(10).value;

        // If row has any key cell populated
        if (sNoVal !== null && sNoVal !== undefined && sNoVal !== '') {
          const num = Number(sNoVal);
          if (!isNaN(num) && num > highestSerial) highestSerial = num;
          lastDataRow = r;
        } else if ((pnrVal || nameVal) && r > lastDataRow) {
          lastDataRow = r;
        }
      }

      this.serial  = highestSerial > 0 ? highestSerial + 1 : (lastDataRow - DATA_START_ROW + 2);
      this.nextRow = lastDataRow + 1;
      return { resumedFromSerial: this.serial, resumedFromRow: this.nextRow };
    }

    // Fresh mode (or append when output file doesn't exist yet):
    if (fs.existsSync(templatePath)) {
      fs.copyFileSync(templatePath, this.outputPath);
    }

    await this.workbook.xlsx.readFile(this.outputPath);

    this.worksheet =
      this.workbook.getWorksheet('Sheet1') ??
      this.workbook.getWorksheet(1) ??
      this.workbook.addWorksheet('Sheet1');

    // Clear every row below the header (row 2) so old template data is removed
    const lastRow = this.worksheet.rowCount;
    for (let r = DATA_START_ROW; r <= lastRow; r++) {
      const row = this.worksheet.getRow(r);
      row.eachCell({ includeEmpty: true }, cell => { cell.value = null; });
      row.commit();
    }

    // Write the user's file code into the title row (row 1, cell A1)
    if (fileCode) {
      const titleCell = this.worksheet.getCell('A1');
      titleCell.value = fileCode;
    }

    this.nextRow = DATA_START_ROW;
    this.serial  = 1;

    await this.save();
    return { resumedFromSerial: 1, resumedFromRow: DATA_START_ROW };
  }

  /** Writes one passenger row immediately and saves. */
  /** Returns the S.No. written for this passenger. */
  async writeRow(pax: PassengerData): Promise<number> {
    const writtenSerial = this.serial;
    const f1 = pax.flights[0] ?? null;
    const f2 = pax.flights[1] ?? null;

    // 14 values in column order — null = blank cell (never a string "null")
    const values: (string | number | null)[] = [
      this.serial,                    // 1  S.No.
      pax.pnr          || null,       // 2  PNR
      pax.lastName     || null,       // 3  Last Name
      f1?.date         || null,       // 4  First T
      f1?.from         || null,       // 5  From
      f1?.to           || null,       // 6  To
      f2?.date         || null,       // 7  Second T
      f2?.from         || null,       // 8  From
      f2?.to           || null,       // 9  To
      pax.fullName     || null,       // 10 Full Name
      pax.ffNumber     || null,       // 11 FF. No.
      pax.travelClass  || null,       // 12 Class
      pax.ticketNumber || null,       // 13 Ticket No.
      pax.passportNumber || null,     // 14 PP No.
    ];

    // Highlight ONLY when a required detail is missing. Passport / FF / flights are optional.
    const missing = missingRequiredFields(pax);

    const row = this.worksheet.getRow(this.nextRow);
    values.forEach((val, i) => {
      const cell = row.getCell(i + 1);
      cell.value = val;

      if (missing.length > 0) {
        // IMPORTANT: give the cell its OWN style object. Cells loaded from the
        // template share style objects, so `cell.fill = …` mutates the shared
        // style and turns most of the sheet yellow (3,254 cells for 1 row in testing).
        cell.style = {
          ...cell.style,
          fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3C4' } }, // soft yellow
        };
      }
    });

    if (missing.length > 0) {
      row.getCell(1).note = `Missing: ${missing.join(', ')}`;
    }

    // Fuzzy ticket matches: explanatory note only (no fill) — hover the cell to read it
    if (pax.isFuzzy && pax.fuzzyNote) {
      const lnCell = row.getCell(3);
      lnCell.note = `${pax.fuzzyNote}${pax.origNo ? ` [Orig.No: ${pax.origNo}]` : ''}`;
      const tktCell = row.getCell(13);
      tktCell.note = `${pax.fuzzyNote}${pax.origNo ? ` [Orig.No: ${pax.origNo}]` : ''}`;
    }

    row.commit();
    this.nextRow++;
    this.serial++;
    await this.save();
    return writtenSerial;
  }

  async save(): Promise<void> {
    await this.workbook.xlsx.writeFile(this.outputPath);
  }
}

/** Returns: outputFolder/{fileCode}.xlsx */
export function makeOutputPath(outputFolder: string, fileCode: string): string {
  const safe = fileCode.trim().replace(/[\\/:*?"<>|]/g, '_') || 'saudia_output';
  return path.join(outputFolder, `${safe}.xlsx`);
}

/** Required details every written passenger must have. Passport, FF No. and flights are optional. */
export function missingRequiredFields(pax: PassengerData): string[] {
  const missing: string[] = [];
  if (!pax.pnr)          missing.push('PNR');
  if (!pax.lastName)     missing.push('Last Name');
  if (!pax.fullName)     missing.push('Full Name');
  if (!pax.ticketNumber) missing.push('Ticket No.');
  if (!pax.travelClass)  missing.push('Class');
  return missing;
}
