import path from 'node:path';
import * as fflate from 'fflate';
import readXlsxFile, { InvalidInputError, InvalidSpreadsheetError } from 'read-excel-file/universal';
import { MongoDomainError } from '../db/mongo/domains/common';

export const SPREADSHEET_LIMITS = {
  maxUploadBytes: 10 * 1024 * 1024,
  maxXlsxEntries: 250,
  maxXlsxEntryBytes: 15 * 1024 * 1024,
  maxXlsxTotalUncompressedBytes: 30 * 1024 * 1024,
  maxCompressionRatio: 100,
  maxCompressionRatioFloorBytes: 2 * 1024 * 1024,
  maxSheets: 20,
  maxRows: 5000,
  maxColumns: 100,
  maxCellLength: 2000,
} as const;

const SPREADSHEET_ALLOWED_MIME = new Set([
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream', // checked against strict signature & extension below
]);

const FORBIDDEN_ARCHIVE_ENTRY_EXT = /\.(bin|exe|dll|bat|cmd|ps1|sh|js|mjs|cjs|vbs|vbe|wsf|hta|scr|com|pif|msi|jar)$/i;
const ZIP_CHUNK_BYTES = 32 * 1024;

export interface ParsedSpreadsheetResult {
  headers: string[];
  rows: Record<string, string>[];
  totalRows: number;
}

export interface XlsxWorkbookSheet {
  sheetName: string;
  columns?: Array<{ header?: string; width?: number }>;
  rows: Array<Array<string | number | boolean | Date | null | undefined>>;
  boldFirstRow?: boolean;
}

function hasDangerousSpreadsheetHeader(buffer: Buffer): boolean {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return true; // MZ executable
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return true; // ELF
  if (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) return true; // #! script
  if (buffer.length >= 8 && buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    return false; // handled specifically as legacy .xls rejection if extension is .xls
  }
  const head = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.startsWith('<svg') ||
    head.startsWith('<?php')
  ) {
    return true;
  }
  return false;
}

function validateSafeArchiveEntryName(entryName: string): string {
  if (!entryName || entryName.includes('\0') || entryName.includes('\\')) {
    throw new MongoDomainError('Spreadsheet archive contains an unsafe entry path.', 400, 'validation');
  }
  if (entryName.startsWith('/') || /^[a-zA-Z]:/.test(entryName)) {
    throw new MongoDomainError('Spreadsheet archive contains an absolute entry path.', 400, 'validation');
  }
  const clean = entryName.replace(/\/+$/, '');
  const parts = clean.split('/');
  if (parts.some(part => part === '..' || part === '.')) {
    throw new MongoDomainError('Spreadsheet archive contains path traversal segments.', 400, 'validation');
  }
  return entryName;
}

function assertXmlFragmentSafe(entryName: string, fragment: string): void {
  const lower = fragment.toLowerCase();
  if (lower.includes('<!doctype') || lower.includes('<!entity')) {
    throw new MongoDomainError(
      `Spreadsheet XML entry "${entryName}" contains forbidden DTD/entity declarations.`,
      400,
      'validation'
    );
  }
  if (entryName.toLowerCase().endsWith('.rels') && /targetmode\s*=\s*["']\s*external\s*["']/i.test(lower)) {
    throw new MongoDomainError(
      'Spreadsheets with external linked relationships are not permitted.',
      400,
      'validation'
    );
  }
}

export function inspectXlsxArchiveSecurity(buffer: Buffer): {
  entryCount: number;
  totalUncompressedBytes: number;
} {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
    throw new MongoDomainError('Uploaded .xlsx file does not have a valid ZIP/OOXML signature.', 400, 'validation');
  }

  let entryCount = 0;
  let totalUncompressedBytes = 0;
  const seenEntries = new Set<string>();
  const ratioCeiling = Math.max(
    SPREADSHEET_LIMITS.maxCompressionRatioFloorBytes,
    buffer.length * SPREADSHEET_LIMITS.maxCompressionRatio
  );
  let abortError: Error | null = null;
  let hasContentTypes = false;
  let hasWorkbookXml = false;
  let hasWorksheetXml = false;

  const unzipper = new fflate.Unzip(stream => {
    if (abortError) return;
    try {
      const name = validateSafeArchiveEntryName(stream.name);
      if (seenEntries.has(name)) {
        throw new MongoDomainError(`Spreadsheet archive contains duplicate entry "${name}".`, 400, 'validation');
      }
      seenEntries.add(name);

      entryCount += 1;
      if (entryCount > SPREADSHEET_LIMITS.maxXlsxEntries) {
        throw new MongoDomainError(
          `Spreadsheet archive exceeds the ${SPREADSHEET_LIMITS.maxXlsxEntries} entry limit.`,
          400,
          'validation'
        );
      }

      const lowerName = name.toLowerCase();
      if (
        FORBIDDEN_ARCHIVE_ENTRY_EXT.test(lowerName) ||
        lowerName.includes('vbaproject') ||
        lowerName.startsWith('xl/externallinks/') ||
        lowerName.startsWith('xl/embeddings/') ||
        lowerName.startsWith('xl/activex/')
      ) {
        throw new MongoDomainError(
          `Spreadsheet contains unsupported macros, embedded binaries, or external links (${name}).`,
          400,
          'validation'
        );
      }

      if (lowerName === '[content_types].xml') hasContentTypes = true;
      if (lowerName === 'xl/workbook.xml') hasWorkbookXml = true;
      if (/^xl\/worksheets\/sheet\d+\.xml$/.test(lowerName) || /^xl\/worksheets\/[^/]+\.xml$/.test(lowerName)) {
        hasWorksheetXml = true;
      }

      // Header-declared size check catches malformed central headers before decompression
      if (typeof stream.originalSize === 'number') {
        if (stream.originalSize > SPREADSHEET_LIMITS.maxXlsxEntryBytes) {
          throw new MongoDomainError('Spreadsheet entry exceeds uncompressed size limit.', 400, 'validation');
        }
        if (totalUncompressedBytes + stream.originalSize > SPREADSHEET_LIMITS.maxXlsxTotalUncompressedBytes) {
          throw new MongoDomainError('Spreadsheet decompressed archive exceeds maximum allowed size.', 400, 'validation');
        }
      }

      const isXmlLike = lowerName.endsWith('.xml') || lowerName.endsWith('.rels');
      let entryBytes = 0;
      let tail = '';
      const decoder = isXmlLike ? new TextDecoder('utf-8') : null;

      stream.ondata = (err, chunk, final) => {
        if (abortError) return;
        if (err) {
          abortError = new MongoDomainError('Malformed or corrupted .xlsx archive.', 400, 'validation');
          stream.terminate();
          return;
        }
        entryBytes += chunk.byteLength;
        totalUncompressedBytes += chunk.byteLength;

        if (
          entryBytes > SPREADSHEET_LIMITS.maxXlsxEntryBytes ||
          totalUncompressedBytes > SPREADSHEET_LIMITS.maxXlsxTotalUncompressedBytes ||
          totalUncompressedBytes > ratioCeiling
        ) {
          abortError = new MongoDomainError(
            'Spreadsheet archive failed decompression bounds check (ZIP bomb or oversized workbook protection).',
            400,
            'validation'
          );
          stream.terminate();
          return;
        }

        if (decoder) {
          try {
            const textChunk = tail + decoder.decode(chunk, { stream: !final });
            assertXmlFragmentSafe(name, textChunk);
            tail = textChunk.slice(-128);
          } catch (xmlErr) {
            abortError = xmlErr instanceof Error ? xmlErr : new MongoDomainError('Unsafe spreadsheet XML.', 400, 'validation');
            stream.terminate();
          }
        }
      };

      if (stream.compression !== 0 && stream.compression !== 8) {
        throw new MongoDomainError('Spreadsheet archive uses an unsupported compression method.', 400, 'validation');
      }

      stream.start();
    } catch (entryErr) {
      abortError = entryErr instanceof Error ? entryErr : new MongoDomainError('Invalid .xlsx archive.', 400, 'validation');
    }
  });
  unzipper.register(fflate.UnzipInflate);
  unzipper.register(fflate.UnzipPassThrough);

  const input = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  try {
    for (let offset = 0; offset < input.byteLength; offset += ZIP_CHUNK_BYTES) {
      if (abortError) break;
      const end = Math.min(offset + ZIP_CHUNK_BYTES, input.byteLength);
      unzipper.push(input.subarray(offset, end), end === input.byteLength);
    }
  } catch (err) {
    if (!abortError) {
      abortError = new MongoDomainError('Corrupted or unreadable .xlsx ZIP archive.', 400, 'validation');
    }
  }

  if (abortError) {
    throw abortError;
  }
  if (!hasContentTypes || !hasWorkbookXml || !hasWorksheetXml) {
    throw new MongoDomainError('Uploaded .xlsx archive is missing required Excel worksheet metadata.', 400, 'validation');
  }

  return { entryCount, totalUncompressedBytes };
}

function parseCsvLines(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rowsRaw: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  const commitCurrentRow = () => {
    currentRow.push(currentField.trim());
    currentField = '';
    if (currentRow.some(cell => cell.length > 0)) {
      rowsRaw.push(currentRow);
      if (rowsRaw.length > SPREADSHEET_LIMITS.maxRows + 1) {
        throw new MongoDomainError(
          `CSV file exceeds maximum ${SPREADSHEET_LIMITS.maxRows} data row limit.`,
          400,
          'validation'
        );
      }
    }
    currentRow = [];
  };

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      if (currentField.length > SPREADSHEET_LIMITS.maxCellLength) {
        throw new MongoDomainError(
          `CSV cell exceeds maximum ${SPREADSHEET_LIMITS.maxCellLength} character limit.`,
          400,
          'validation'
        );
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
      if (currentRow.length >= SPREADSHEET_LIMITS.maxColumns) {
        throw new MongoDomainError(
          `CSV row exceeds maximum ${SPREADSHEET_LIMITS.maxColumns} column limit.`,
          400,
          'validation'
        );
      }
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleanText[i + 1] === '\n') i += 1;
      commitCurrentRow();
    } else {
      currentField += ch;
      if (currentField.length > SPREADSHEET_LIMITS.maxCellLength) {
        throw new MongoDomainError(
          `CSV cell exceeds maximum ${SPREADSHEET_LIMITS.maxCellLength} character limit.`,
          400,
          'validation'
        );
      }
    }
  }

  if (inQuotes) {
    throw new MongoDomainError('Malformed CSV: unclosed quoted field.', 400, 'validation');
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    commitCurrentRow();
  }

  if (rowsRaw.length === 0) {
    throw new MongoDomainError('CSV file is empty.', 400, 'validation');
  }

  const headers = rowsRaw[0].map((h, idx) => h || `Column_${idx + 1}`).filter(Boolean);
  if (headers.length === 0) {
    throw new MongoDomainError('CSV header row is empty.', 400, 'validation');
  }

  const rows: Record<string, string>[] = [];
  for (let i = 1; i < rowsRaw.length; i += 1) {
    const vals = rowsRaw[i];
    const obj: Record<string, string> = { __rowNum: String(i + 1) };
    headers.forEach((h, colIdx) => {
      obj[h] = vals[colIdx] ?? '';
    });
    rows.push(obj);
  }
  return { headers, rows };
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new MongoDomainError('Spreadsheet contains an invalid numeric cell value.', 400, 'validation');
    }
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  const str = String(value).trim();
  if (str.length > SPREADSHEET_LIMITS.maxCellLength) {
    throw new MongoDomainError(
      `Spreadsheet cell exceeds maximum ${SPREADSHEET_LIMITS.maxCellLength} character limit.`,
      400,
      'validation'
    );
  }
  return str;
}

export async function parseSpreadsheetUpload(
  buffer: Buffer,
  originalName: string,
  declaredMime?: string
): Promise<ParsedSpreadsheetResult> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new MongoDomainError('Uploaded spreadsheet file is empty.', 400, 'validation');
  }
  if (buffer.length > SPREADSHEET_LIMITS.maxUploadBytes) {
    throw new MongoDomainError('Uploaded spreadsheet exceeds the 10 MB size limit.', 400, 'validation');
  }
  if (hasDangerousSpreadsheetHeader(buffer)) {
    throw new MongoDomainError('Rejected dangerous or executable file content.', 400, 'validation');
  }

  const ext = path.extname(String(originalName || '')).toLowerCase();
  if (ext === '.xls') {
    throw new MongoDomainError('Legacy binary .xls files are not supported; please save as .xlsx or .csv.', 400, 'validation');
  }
  if (ext !== '.xlsx' && ext !== '.csv') {
    throw new MongoDomainError('Unsupported spreadsheet extension; only .xlsx and .csv files are allowed.', 400, 'validation');
  }

  const normalizedMime = String(declaredMime || '').trim().toLowerCase();
  if (normalizedMime && !SPREADSHEET_ALLOWED_MIME.has(normalizedMime)) {
    throw new MongoDomainError(`Unsupported spreadsheet MIME type: ${declaredMime}`, 400, 'validation');
  }

  if (ext === '.csv') {
    if (buffer.includes(0)) {
      throw new MongoDomainError('CSV file contains binary NUL bytes.', 400, 'validation');
    }
    const text = buffer.toString('utf8');
    if (text.includes('\ufffd')) {
      throw new MongoDomainError('CSV file contains invalid UTF-8 sequences.', 400, 'validation');
    }
    const parsedCsv = parseCsvLines(text);
    return {
      headers: parsedCsv.headers,
      rows: parsedCsv.rows,
      totalRows: parsedCsv.rows.length,
    };
  }

  if (
    normalizedMime &&
    normalizedMime !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' &&
    normalizedMime !== 'application/octet-stream'
  ) {
    throw new MongoDomainError('File extension .xlsx does not match declared MIME type.', 400, 'validation');
  }

  inspectXlsxArchiveSecurity(buffer);

  let sheets: Array<{ sheet: string; data: unknown[][] }>;
  try {
    sheets = await readXlsxFile(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength));
  } catch (err) {
    if (err instanceof MongoDomainError) throw err;
    if (err instanceof InvalidInputError || err instanceof InvalidSpreadsheetError) {
      throw new MongoDomainError('Corrupted or invalid .xlsx workbook structure.', 400, 'validation');
    }
    throw new MongoDomainError('Unable to parse .xlsx workbook safely.', 400, 'validation');
  }

  if (!Array.isArray(sheets) || sheets.length === 0) {
    throw new MongoDomainError('Workbook does not contain any readable worksheets.', 400, 'validation');
  }
  if (sheets.length > SPREADSHEET_LIMITS.maxSheets) {
    throw new MongoDomainError(`Workbook exceeds the ${SPREADSHEET_LIMITS.maxSheets} worksheet limit.`, 400, 'validation');
  }

  const firstSheet = sheets[0].data;
  if (!Array.isArray(firstSheet) || firstSheet.length < 1) {
    throw new MongoDomainError('Worksheet is empty.', 400, 'validation');
  }
  if (firstSheet.length > SPREADSHEET_LIMITS.maxRows + 1) {
    throw new MongoDomainError(
      `Worksheet exceeds the ${SPREADSHEET_LIMITS.maxRows} data row limit.`,
      400,
      'validation'
    );
  }

  const rawHeaderRow = firstSheet[0];
  if (rawHeaderRow.length > SPREADSHEET_LIMITS.maxColumns) {
    throw new MongoDomainError(
      `Worksheet exceeds the ${SPREADSHEET_LIMITS.maxColumns} column limit.`,
      400,
      'validation'
    );
  }

  const headerPositions: Array<{ index: number; label: string }> = [];
  for (let colIdx = 0; colIdx < rawHeaderRow.length; colIdx += 1) {
    const label = formatCellValue(rawHeaderRow[colIdx]);
    if (label) {
      headerPositions.push({ index: colIdx, label });
    }
  }
  const cleanHeaders = headerPositions.map(item => item.label);
  if (cleanHeaders.length === 0) {
    throw new MongoDomainError('Worksheet header row is empty.', 400, 'validation');
  }

  const rows: Record<string, string>[] = [];
  for (let rowIdx = 1; rowIdx < firstSheet.length; rowIdx += 1) {
    const sourceRow = firstSheet[rowIdx];
    if (!Array.isArray(sourceRow)) continue;
    if (sourceRow.length > SPREADSHEET_LIMITS.maxColumns) {
      throw new MongoDomainError(
        `Worksheet row ${rowIdx + 1} exceeds the ${SPREADSHEET_LIMITS.maxColumns} column limit.`,
        400,
        'validation'
      );
    }

    const obj: Record<string, string> = { __rowNum: String(rowIdx + 1) };
    let hasData = false;
    for (const { index, label } of headerPositions) {
      const formatted = formatCellValue(sourceRow[index]);
      if (formatted) hasData = true;
      obj[label] = formatted;
    }
    if (hasData) {
      rows.push(obj);
    }
  }

  return {
    headers: cleanHeaders,
    rows,
    totalRows: rows.length,
  };
}

export function escapeCsvCell(value: unknown): string {
  let s = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsvDocument(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [
    headers.map(h => escapeCsvCell(h)).join(','),
    ...rows.map(row => row.map(cell => escapeCsvCell(cell)).join(',')),
  ];
  return lines.join('\n');
}

function stripInvalidXmlControlChars(input: string): string {
  // XML 1.0 forbids U+0000..U+0008, U+000B..U+000C, U+000E..U+001F
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function escapeXml(input: string): string {
  return stripInvalidXmlControlChars(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(raw: string, fallback = 'Sheet1'): string {
  const cleaned = stripInvalidXmlControlChars(String(raw || fallback))
    .replace(/[\\/*?:\[\]]/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned || fallback;
}

function columnIndexToLetters(colZeroBased: number): string {
  let n = colZeroBased + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(sheet: XlsxWorkbookSheet): string {
  const allRows: Array<Array<string | number | boolean | Date | null | undefined>> = [];
  if (sheet.columns && sheet.columns.some(col => col.header !== undefined)) {
    allRows.push(sheet.columns.map(col => col.header ?? ''));
  }
  for (const row of sheet.rows) {
    allRows.push(row);
  }

  let colsXml = '';
  if (sheet.columns && sheet.columns.length > 0) {
    const colEntries = sheet.columns.map((col, idx) => {
      const width = col.width && col.width > 0 ? col.width : 18;
      return `<col min="${idx + 1}" max="${idx + 1}" width="${width}" customWidth="1"/>`;
    });
    colsXml = `<cols>${colEntries.join('')}</cols>`;
  }

  const rowXmlParts: string[] = [];
  for (let r = 0; r < allRows.length; r += 1) {
    const rowCells = allRows[r] ?? [];
    const rowNum = r + 1;
    const isBoldRow = Boolean(sheet.boldFirstRow !== false && r === 0);
    const cellXmlParts: string[] = [];

    for (let c = 0; c < rowCells.length; c += 1) {
      const val = rowCells[c];
      if (val === null || val === undefined || val === '') continue;
      const ref = `${columnIndexToLetters(c)}${rowNum}`;
      const styleAttr = isBoldRow ? ' s="1"' : '';

      if (typeof val === 'number') {
        if (!Number.isFinite(val)) continue;
        cellXmlParts.push(`<c r="${ref}"${styleAttr} t="n"><v>${val}</v></c>`);
      } else if (typeof val === 'boolean') {
        cellXmlParts.push(`<c r="${ref}"${styleAttr} t="b"><v>${val ? 1 : 0}</v></c>`);
      } else if (val instanceof Date) {
        const textVal = Number.isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
        if (!textVal) continue;
        cellXmlParts.push(`<c r="${ref}"${styleAttr} t="inlineStr"><is><t>${escapeXml(textVal)}</t></is></c>`);
      } else {
        const text = stripInvalidXmlControlChars(String(val));
        const preserve = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : '';
        cellXmlParts.push(`<c r="${ref}"${styleAttr} t="inlineStr"><is><t${preserve}>${escapeXml(text)}</t></is></c>`);
      }
    }

    rowXmlParts.push(`<row r="${rowNum}">${cellXmlParts.join('')}</row>`);
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `${colsXml}` +
    `<sheetData>${rowXmlParts.join('')}</sheetData>` +
    `</worksheet>`;
}

export function buildXlsxBuffer(sheetsInput: XlsxWorkbookSheet[]): Buffer {
  const sheets = sheetsInput.length > 0 ? sheetsInput : [{ sheetName: 'Sheet1', rows: [] }];

  const contentTypeOverrides = sheets
    .map((_, idx) => `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('');

  const workbookRels = sheets
    .map((_, idx) => `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`)
    .join('');

  const usedNames = new Set<string>();
  const sheetEntries = sheets.map((s, idx) => {
    let name = sanitizeSheetName(s.sheetName, `Sheet${idx + 1}`);
    while (usedNames.has(name)) {
      name = sanitizeSheetName(`${name.slice(0, 27)}_${idx + 1}`, `Sheet${idx + 1}`);
    }
    usedNames.add(name);
    return `<sheet name="${escapeXml(name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`;
  }).join('');

  const archiveEntries: fflate.Zippable = {
    '[Content_Types].xml': fflate.strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `${contentTypeOverrides}` +
      `</Types>`
    ),
    '_rels/.rels': fflate.strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`
    ),
    'xl/_rels/workbook.xml.rels': fflate.strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `${workbookRels}` +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`
    ),
    'xl/workbook.xml': fflate.strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${sheetEntries}</sheets>` +
      `</workbook>`
    ),
    'xl/styles.xml': fflate.strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="11"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="11"/><name val="Calibri"/></font>` +
      `</fonts>` +
      `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="2">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
      `</cellXfs>` +
      `</styleSheet>`
    ),
  };

  sheets.forEach((sheet, idx) => {
    archiveEntries[`xl/worksheets/sheet${idx + 1}.xml`] = fflate.strToU8(buildWorksheetXml(sheet));
  });

  return Buffer.from(fflate.zipSync(archiveEntries, { level: 6 }));
}
