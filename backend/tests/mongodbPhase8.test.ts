import assert from 'node:assert/strict';
import test from 'node:test';
import * as fflate from 'fflate';
import type { ClientSession, Collection, Document } from 'mongodb';
import request from 'supertest';
import { createApp } from '../src/app';
import { mongoConnection, type MongoClientFactory, type MongoDatabaseHandle } from '../src/db/mongo/connection';
import { defaultMongoDomainStore } from '../src/db/mongo/domains/common';
import { initializeMongoDomainDefaults } from '../src/db/mongo/domains/settings';
import {
  buildCsvDocument,
  buildXlsxBuffer,
  escapeCsvCell,
  inspectXlsxArchiveSecurity,
  parseSpreadsheetUpload,
  SPREADSHEET_LIMITS,
} from '../src/services/spreadsheetService';

type RecordValue = Record<string, unknown>;

function readPath(document: Document, pathName: string): unknown {
  return pathName.split('.').reduce<unknown>((value, part) => {
    if (Array.isArray(value)) return value.map(item => (item && typeof item === 'object' ? (item as Document)[part] : undefined));
    return value && typeof value === 'object' ? (value as Document)[part] : undefined;
  }, document);
}

function evaluate(value: unknown, document: Document): unknown {
  if (typeof value === 'string' && value.startsWith('$')) return readPath(document, value.slice(1));
  if (Array.isArray(value)) return value.map(part => evaluate(part, document));
  if (!value || typeof value !== 'object' || value instanceof Date || value instanceof RegExp) return value;
  const entries = Object.entries(value);
  if (entries.length === 1) {
    const [op, expression] = entries[0];
    if (op === '$cond' && Array.isArray(expression)) return Boolean(evaluate(expression[0], document)) ? evaluate(expression[1], document) : evaluate(expression[2], document);
    if (op === '$eq' && Array.isArray(expression)) return evaluate(expression[0], document) === evaluate(expression[1], document);
    if (op === '$ne' && Array.isArray(expression)) return evaluate(expression[0], document) !== evaluate(expression[1], document);
    if (op === '$in' && Array.isArray(expression)) { const c = evaluate(expression[0], document); const ch = evaluate(expression[1], document); return Array.isArray(ch) && ch.includes(c); }
    if (op === '$and' && Array.isArray(expression)) return expression.every(part => Boolean(evaluate(part, document)));
    if (op === '$not' && Array.isArray(expression)) return !Boolean(evaluate(expression[0], document));
    if (op === '$lte' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) <= Number(evaluate(expression[1], document));
    if (op === '$lt' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) < Number(evaluate(expression[1], document));
    if (op === '$gt' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) > Number(evaluate(expression[1], document));
    if (op === '$gte' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) >= Number(evaluate(expression[1], document));
    if (op === '$multiply' && Array.isArray(expression)) return expression.map(part => Number(evaluate(part, document))).reduce((a, b) => a * b, 1);
    if (op === '$subtract' && Array.isArray(expression)) return Number(evaluate(expression[0], document)) - Number(evaluate(expression[1], document));
    if (op === '$add' && Array.isArray(expression)) return expression.reduce<number>((sum, part) => sum + Number(evaluate(part, document)), 0);
    if (op === '$ifNull' && Array.isArray(expression)) return evaluate(expression[0], document) ?? evaluate(expression[1], document);
    if (op === '$first') { const result = evaluate(expression, document); return Array.isArray(result) ? result[0] : result; }
    if (op === '$substrBytes' && Array.isArray(expression)) return String(evaluate(expression[0], document)).slice(Number(expression[1]), Number(expression[1]) + Number(expression[2]));
  }
  return Object.fromEntries(entries.map(([key, child]) => [key, evaluate(child, document)]));
}

function matches(document: Document, filter: RecordValue): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') { if (!Array.isArray(expected) || !expected.some(item => matches(document, item as RecordValue))) return false; continue; }
    if (key === '$expr') { if (!evaluate(expected, document)) return false; continue; }
    const actual = document[key];
    if (expected instanceof RegExp) { if (typeof actual !== 'string' || !expected.test(actual)) return false; continue; }
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && !(expected instanceof Date)) {
      for (const [op, operand] of Object.entries(expected)) {
        if (op === '$type') { if (operand === 'string' && typeof actual !== 'string') return false; continue; }
        if (op === '$eq' && actual !== operand) return false;
        if (op === '$ne' && actual === operand) return false;
        if (op === '$in' && Array.isArray(operand) && !operand.includes(actual)) return false;
        if (op === '$nin' && Array.isArray(operand) && operand.includes(actual)) return false;
        if (op === '$regex') { const rx = new RegExp(String(operand), String((expected as RecordValue).$options ?? '')); if (typeof actual !== 'string' || !rx.test(actual)) return false; }
        const a = actual as string | number; const b = operand as string | number;
        if (op === '$lt' && !(a < b)) return false;
        if (op === '$lte' && !(a <= b)) return false;
        if (op === '$gt' && !(a > b)) return false;
        if (op === '$gte' && !(a >= b)) return false;
      }
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

class MockCollection {
  private rows: Document[] = [];
  constructor(private readonly name: string, seed: Document[] = []) {
    this.rows = structuredClone(seed);
  }
  find(filter: RecordValue = {}) {
    let rows = this.rows.filter(row => matches(row, filter)).map(row => structuredClone(row));
    let offset = 0;
    let limit = Number.POSITIVE_INFINITY;
    const cursor = {
      sort: (spec: Record<string, 1 | -1>) => {
        const fields = Object.entries(spec);
        rows.sort((a, b) => {
          for (const [key, direction] of fields) {
            if (a[key] === b[key]) continue;
            return ((a[key] as string | number) < (b[key] as string | number) ? -1 : 1) * direction;
          }
          return 0;
        });
        return cursor;
      },
      skip: (value: number) => { offset = value; return cursor; },
      limit: (value: number) => { limit = value; return cursor; },
      project: (projection: RecordValue) => {
        rows = rows.map(row => {
          const result: Document = {};
          for (const [key, value] of Object.entries(projection)) {
            if (value === 1 && key in row) result[key] = row[key];
          }
          if (projection._id !== 0 && !('_id' in projection) && '_id' in row) result._id = row._id;
          return result;
        });
        return cursor;
      },
      toArray: async () => structuredClone(rows.slice(offset, offset + limit)),
    };
    return cursor;
  }
  async findOne(filter: RecordValue = {}) {
    const row = this.rows.find(item => matches(item, filter));
    return row ? structuredClone(row) : null;
  }
  async countDocuments(filter: RecordValue = {}) { return this.rows.filter(row => matches(row, filter)).length; }
  async estimatedDocumentCount() { return this.rows.length; }
  async insertOne(document: Document) {
    this.checkUnique(document);
    this.rows.push(structuredClone(document));
    return { acknowledged: true, insertedId: document._id };
  }
  async insertMany(documents: Document[]) {
    for (const document of documents) await this.insertOne(document);
    return { acknowledged: true, insertedCount: documents.length };
  }
  async updateOne(filter: RecordValue, update: RecordValue, options: { upsert?: boolean } = {}) {
    const row = this.rows.find(item => matches(item, filter));
    if (!row) {
      if (!options.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      const inserted: Document = {};
      for (const [key, value] of Object.entries(filter)) if (!key.startsWith('$') && (value === null || typeof value !== 'object')) inserted[key] = value;
      this.apply(inserted, update, true); this.checkUnique(inserted); this.rows.push(inserted);
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    const before = JSON.stringify(row); this.apply(row, update, false); this.checkUnique(row, row._id);
    return { acknowledged: true, matchedCount: 1, modifiedCount: before === JSON.stringify(row) ? 0 : 1, upsertedCount: 0 };
  }
  async updateMany(filter: RecordValue, update: RecordValue) {
    const rows = this.rows.filter(row => matches(row, filter));
    for (const row of rows) this.apply(row, update, false);
    return { acknowledged: true, matchedCount: rows.length, modifiedCount: rows.length };
  }
  async replaceOne(filter: RecordValue, replacement: Document, options: { upsert?: boolean } = {}) {
    const index = this.rows.findIndex(row => matches(row, filter));
    if (index < 0) return options.upsert ? this.insertOne(replacement) : { matchedCount: 0, modifiedCount: 0 };
    this.checkUnique(replacement, this.rows[index]._id);
    this.rows[index] = structuredClone(replacement);
    return { matchedCount: 1, modifiedCount: 1 };
  }
  async deleteOne(filter: RecordValue) {
    const index = this.rows.findIndex(row => matches(row, filter));
    if (index < 0) return { deletedCount: 0 };
    this.rows.splice(index, 1);
    return { deletedCount: 1 };
  }
  async deleteMany(filter: RecordValue) {
    const previous = this.rows.length;
    this.rows = this.rows.filter(row => !matches(row, filter));
    return { deletedCount: previous - this.rows.length };
  }
  async findOneAndUpdate(filter: RecordValue, update: RecordValue, options: { upsert?: boolean; returnDocument?: 'before' | 'after' } = {}) {
    const row = this.rows.find(item => matches(item, filter));
    if (!row && options.upsert) {
      const inserted: Document = {};
      for (const [key, value] of Object.entries(filter)) if (!key.startsWith('$') && (value === null || typeof value !== 'object')) inserted[key] = value;
      this.apply(inserted, update, true); this.checkUnique(inserted); this.rows.push(inserted);
      return structuredClone(inserted);
    }
    if (!row) return null;
    const before = structuredClone(row); this.apply(row, update, false); this.checkUnique(row, row._id);
    return structuredClone(options.returnDocument === 'before' ? before : row);
  }
  aggregate(pipeline: Array<RecordValue> = []) {
    let rows = structuredClone(this.rows);
    for (const stage of pipeline) {
      if ('$match' in stage) rows = rows.filter(row => matches(row, stage.$match as RecordValue));
      else if ('$project' in stage) rows = rows.map(row => {
        const projection = stage.$project as RecordValue; const result: Document = {};
        for (const [key, expression] of Object.entries(projection)) {
          if (expression === 1 && key in row) result[key] = row[key];
          else if (expression !== 0 && expression !== 1) result[key] = evaluate(expression, row);
        }
        if (projection._id !== 0 && !('_id' in projection) && '_id' in row) result._id = row._id;
        return result;
      });
      else if ('$set' in stage) rows = rows.map(row => ({ ...row, ...(evaluate(stage.$set, row) as Document) }));
      else if ('$group' in stage) {
        const definition = stage.$group as RecordValue; const groups = new Map<string, Document>();
        for (const row of rows) {
          const id = evaluate(definition._id, row); const groupKey = JSON.stringify(id);
          let group = groups.get(groupKey);
          if (!group) { group = { _id: id }; groups.set(groupKey, group); }
          for (const [key, expression] of Object.entries(definition)) {
            if (key !== '_id' && typeof expression === 'object' && expression !== null && '$sum' in expression) {
              group[key] = Number(group[key] ?? 0) + Number(evaluate((expression as RecordValue).$sum, row) ?? 0);
            }
          }
        }
        rows = [...groups.values()];
      }
      else if ('$sort' in stage) {
        const entries = Object.entries(stage.$sort as Record<string, 1 | -1>);
        rows.sort((a, b) => {
          for (const [key, direction] of entries) {
            if (a[key] === b[key]) continue;
            return ((a[key] as string | number) < (b[key] as string | number) ? -1 : 1) * direction;
          }
          return 0;
        });
      }
      else if ('$limit' in stage) rows = rows.slice(0, Number(stage.$limit));
    }
    return { toArray: async () => structuredClone(rows) };
  }
  async createIndexes() { return []; }
  private apply(row: Document, update: RecordValue, inserting: boolean) {
    if ('$set' in update) Object.assign(row, update.$set);
    if (inserting && '$setOnInsert' in update) Object.assign(row, update.$setOnInsert);
    if ('$inc' in update) for (const [key, value] of Object.entries(update.$inc as RecordValue)) row[key] = Number(row[key] ?? 0) + Number(value);
  }
  private checkUnique(document: Document, exceptId?: unknown) {
    const keys: Record<string, string[]> = {
      customers: ['customer_code'], karigars: ['karigar_code'], orders: ['order_code'], expenses: ['expense_code'],
      customer_payments: ['payment_code', 'idempotency_key'], karigar_payments: ['payout_code', 'idempotency_key'],
      notifications: ['dedupe_key'], fcm_device_tokens: ['token'], notification_outbox: ['delivery_id'],
      scheduled_reminders: ['reminder_key'], admins: ['username', 'email'], admin_sessions: ['token_hash'],
    };
    for (const key of ['_id', ...(keys[this.name] ?? [])]) {
      const value = document[key];
      if (value === null || value === undefined) continue;
      if (this.rows.some(row => row._id !== exceptId && row[key] === value)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
    }
  }
  snapshot() { return structuredClone(this.rows); }
}

class MockMongo {
  private collections = new Map<string, MockCollection>();
  private lock: Promise<void> = Promise.resolve();
  collection(name: string) {
    let collection = this.collections.get(name);
    if (!collection) {
      collection = new MockCollection(name);
      this.collections.set(name, collection);
    }
    return collection;
  }
  database(): MongoDatabaseHandle {
    return {
      command: async () => ({ ok: 1 }),
      collection: <T extends Document = Document>(name: string) => this.collection(name) as unknown as Collection<T>,
    };
  }
  clientFactory(): MongoClientFactory {
    const db = this.database();
    const runTx = this.store().transaction;
    return () => ({
      connect: async () => undefined,
      db: () => db,
      close: async () => undefined,
      startSession: () => ({
        withTransaction: async <T>(cb: (s: ClientSession) => Promise<T>) => runTx(cb),
        endSession: async () => undefined,
      }),
    });
  }
  store() {
    return {
      database: () => this.database(),
      transaction: async <T>(operation: (session: ClientSession) => Promise<T>) => {
        let release: () => void = () => undefined;
        const next = new Promise<void>(resolve => { release = resolve; });
        const previous = this.lock;
        this.lock = previous.then(() => next);
        await previous;
        const snap = new Map([...this.collections].map(([name, collection]) => [name, collection.snapshot()]));
        try {
          return await operation({} as ClientSession);
        } catch (error) {
          this.collections = new Map([...snap].map(([name, rows]) => [name, new MockCollection(name, rows)]));
          throw error;
        } finally {
          release();
        }
      },
    };
  }
}

function buildCustomXlsxEntries(overrides: Record<string, string | Uint8Array> = {}): Buffer {
  const files: fflate.Zippable = {
    '[Content_Types].xml': fflate.strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>'
    ),
    '_rels/.rels': fflate.strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'
    ),
    'xl/_rels/workbook.xml.rels': fflate.strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>'
    ),
    'xl/workbook.xml': fflate.strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    'xl/styles.xml': fflate.strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>' +
      '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>' +
      '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>' +
      '<cellXfs count="2"><xf/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>'
    ),
    'xl/worksheets/sheet1.xml': fflate.strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Customer Name</t></is></c></row></sheetData></worksheet>'
    ),
  };

  for (const [k, v] of Object.entries(overrides)) {
    files[k] = typeof v === 'string' ? fflate.strToU8(v) : v;
  }
  return Buffer.from(fflate.zipSync(files));
}

test('Phase 8 spreadsheet adapter handles XLSX/CSV round-trips, Unicode, Indian currency, dates, formula cached values, multi-sheet, and large valid workbooks', async () => {
  // 1. Multi-sheet workbook, Unicode, Indian currency, Date, empty cells, and cached formula values
  const xlsxMulti = buildXlsxBuffer([
    {
      sheetName: 'Orders Import',
      columns: [
        { header: 'Customer Name', width: 22 },
        { header: 'Mobile', width: 16 },
        { header: 'Order Type', width: 18 },
        { header: 'Order Source', width: 16 },
        { header: 'Title', width: 32 },
        { header: 'Order Date', width: 14 },
        { header: 'Due Date', width: 14 },
        { header: 'Total Amount INR', width: 16 },
        { header: 'Advance INR', width: 14 },
        { header: 'Priority', width: 12 },
        { header: 'Live Session Name', width: 24 },
        { header: 'Event Venue', width: 24 },
        { header: 'Notes', width: 26 },
      ],
      rows: [
        [
          'प्रिशा मेहता Studio',
          '9876543210',
          'YOUTUBE_LIVE',
          'YOUTUBE_LIVE',
          'LED Stage Screen ₹ Set',
          new Date('2026-12-01T00:00:00.000Z'),
          '2026-12-15',
          45000.75,
          15000.25,
          'HIGH',
          'Navratri Live #4',
          null,
          'Includes UPS backup',
        ],
        [], // empty blank row skipped
      ],
    },
    {
      sheetName: 'Second Sheet Extra',
      rows: [['Ignored'], ['Meta']],
    },
  ]);

  const parsedMulti = await parseSpreadsheetUpload(
    xlsxMulti,
    'orders.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  assert.equal(parsedMulti.headers.length, 13);
  assert.equal(parsedMulti.totalRows, 1);
  assert.equal(parsedMulti.rows[0]['Customer Name'], 'प्रिशा मेहता Studio');
  assert.equal(parsedMulti.rows[0]['Order Date'], '2026-12-01');
  assert.equal(parsedMulti.rows[0]['Total Amount INR'], '45000.75');
  assert.equal(parsedMulti.rows[0]['Advance INR'], '15000.25');
  assert.equal(parsedMulti.rows[0]['Event Venue'], '');

  // 2. Formula cell reads cached numeric value cleanly without formula execution
  const formulaXlsx = buildCustomXlsxEntries({
    'xl/worksheets/sheet1.xml':
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Title</t></is></c><c r="B1" t="inlineStr"><is><t>Total Amount INR</t></is></c><c r="C1" t="inlineStr"><is><t>Order Date</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>Formula Item</t></is></c><c r="B2"><f>1000+250.5</f><v>1250.5</v></c><c r="C2" s="1"><v>46357</v></c></row>' +
      '</sheetData></worksheet>',
  });
  const parsedFormula = await parseSpreadsheetUpload(
    formulaXlsx,
    'formula.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  assert.equal(parsedFormula.rows[0]['Total Amount INR'], '1250.5');
  assert.equal(parsedFormula.rows[0]['Order Date'], '2026-12-01');

  // 3. Large but permitted workbook (1500 rows) parses within bounds
  const manyRows = Array.from({ length: 1500 }, (_, i) => [`Customer ${i}`, `98000${String(i).padStart(5, '0')}`, 1000 + i]);
  const largeValid = buildXlsxBuffer([
    { sheetName: 'Bulk', columns: [{ header: 'Name' }, { header: 'Mobile' }, { header: 'Amount' }], rows: manyRows },
  ]);
  const parsedLarge = await parseSpreadsheetUpload(
    largeValid,
    'bulk.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  assert.equal(parsedLarge.totalRows, 1500);

  // 4. Valid CSV with UTF-8 BOM, quoted commas, escaped quotes, empty lines
  const csvBom = Buffer.from('\uFEFFCustomer Name,Notes,Amount\r\n"Aarav, Patel","Line ""VIP""",2500.50\r\n\r\n', 'utf8');
  const parsedCsv = await parseSpreadsheetUpload(csvBom, 'orders.csv', 'text/csv');
  assert.equal(parsedCsv.totalRows, 1);
  assert.equal(parsedCsv.rows[0]['Customer Name'], 'Aarav, Patel');
  assert.equal(parsedCsv.rows[0]['Notes'], 'Line "VIP"');

  // 5. CSV formula injection prevention
  assert.equal(escapeCsvCell('=CMD|"/c calc"!A0'), `"'=CMD|""/c calc""!A0"`);
  assert.equal(escapeCsvCell('+1+1'), `'+1+1`);
  assert.equal(escapeCsvCell('@SUM(A1:A2)'), `'@SUM(A1:A2)`);
  const csvOut = buildCsvDocument(['Customer', 'Formula'], [['Safe Name', '-2+3']]);
  assert.match(csvOut, /'-2\+3/);
});

test('Phase 8 spreadsheet security rejects zip bombs, traversal, XXE, macros, external links, bad signatures, and limits', async () => {
  // 1. Archive path traversal rejected
  const traversalBuf = buildCustomXlsxEntries({ '../../evil.txt': 'pwn' });
  await assert.rejects(
    parseSpreadsheetUpload(traversalBuf, 'traversal.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    /traversal/i
  );

  // 2. Macro vbaProject.bin & external links rejected
  const macroBuf = buildCustomXlsxEntries({ 'xl/vbaProject.bin': new Uint8Array([1, 2, 3, 4]) });
  await assert.rejects(
    parseSpreadsheetUpload(macroBuf, 'macro.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    /macros|embedded binaries/i
  );
  const extLinkBuf = buildCustomXlsxEntries({
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="https://evil.example/leak.xlsx" TargetMode="External"/></Relationships>',
  });
  await assert.rejects(
    parseSpreadsheetUpload(extLinkBuf, 'ext.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    /external linked/i
  );

  // 3. XML DTD/XXE rejected
  const xxeBuf = buildCustomXlsxEntries({
    'xl/workbook.xml': '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><workbook/>',
  });
  await assert.rejects(
    parseSpreadsheetUpload(xxeBuf, 'xxe.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    /DTD\/entity/i
  );

  // 4. ZIP bomb (header limit OR streaming compression ratio > 100:1 / > 30 MB) rejected quickly without OOM
  const bombPayload = Buffer.alloc(31 * 1024 * 1024, 0x41);
  const bombBuf = buildCustomXlsxEntries({ 'xl/sharedStrings.xml': new Uint8Array(bombPayload) });
  assert.ok(bombBuf.length < 200_000);
  assert.throws(() => inspectXlsxArchiveSecurity(bombBuf), /size limit|ZIP bomb|oversized|decompressed/i);

  // Streaming ratio bomb: 3 entries x 4 MB repeated bytes (~12 MB total < 15 MB per-entry & < 30 MB total, but > 100x compression ratio vs ~30 KB ZIP)
  const chunk4Mb = new Uint8Array(4 * 1024 * 1024).fill(0x42);
  const ratioBomb = buildCustomXlsxEntries({
    'xl/media/pad1.xml': chunk4Mb,
    'xl/media/pad2.xml': chunk4Mb,
    'xl/media/pad3.xml': chunk4Mb,
  });
  assert.ok(ratioBomb.length < 60_000);
  assert.throws(() => inspectXlsxArchiveSecurity(ratioBomb), /ZIP bomb|bounds check/i);

  // 5. Invalid file signatures & corrupted ZIP
  await assert.rejects(
    parseSpreadsheetUpload(Buffer.from('MZ\x90\x00\x03\x00'), 'evil.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    /dangerous|executable/i
  );
  await assert.rejects(
    parseSpreadsheetUpload(Buffer.from('<html><script>alert(1)</script></html>'), 'xss.csv', 'text/csv'),
    /dangerous|executable/i
  );
  await assert.rejects(
    parseSpreadsheetUpload(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00]), 'corrupt.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    /Corrupted|Malformed|missing required/i
  );
  await assert.rejects(
    parseSpreadsheetUpload(Buffer.alloc(SPREADSHEET_LIMITS.maxUploadBytes + 1, 0x61), 'huge.csv', 'text/csv'),
    /10 MB/i
  );

  // 6. Excessive rows > 5000 in CSV rejected
  const overRows = ['A,B', ...Array.from({ length: SPREADSHEET_LIMITS.maxRows + 1 }, (_, i) => `x,${i}`)].join('\n');
  await assert.rejects(
    parseSpreadsheetUpload(Buffer.from(overRows, 'utf8'), 'too-many.csv', 'text/csv'),
    /5000 data row limit/i
  );
});

test('Phase 8 HTTP end-to-end template download, parse, validation, duplicate check, atomic import rollback, and XLSX/CSV report export', async () => {
  const memory = new MockMongo();
  await mongoConnection.connect({ uri: 'mongodb://localhost:27017/prisha_phase8_test', databaseName: 'prisha_phase8_test' }, memory.clientFactory());
  await initializeMongoDomainDefaults(defaultMongoDomainStore);

  try {
    const app = createApp();
    const agent = request.agent(app);

    await agent.post('/api/auth/setup').send({
      businessName: 'Prisha Phase 8 Test',
      name: 'Admin Owner',
      username: 'owner8',
      email: 'owner8@prisha.test',
      password: 'StrongPassword123!',
    });

    // 1. Template download -> parse round-trip
    const tplRes = await agent.get('/api/orders/import/template').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(tplRes.status, 200);
    assert.equal(tplRes.body.subarray(0, 2).toString('ascii'), 'PK');

    const parseTpl = await agent
      .post('/api/orders/import/parse')
      .attach('file', tplRes.body, {
        filename: 'template.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    assert.equal(parseTpl.status, 200);
    assert.equal(parseTpl.body.totalRows, 2);
    assert.equal(parseTpl.body.headers[0], 'Customer Name');
    assert.equal(parseTpl.body.rows[0]['Customer Name'], 'Kiran Desai');
    assert.equal(parseTpl.body.rows[0]['Total Amount INR'], '4500');

    // 2. Reject invalid extension upload cleanly with HTTP 400 (not 500)
    const badExt = await agent
      .post('/api/orders/import/parse')
      .attach('file', Buffer.from('MZ\x90\x00'), { filename: 'payload.exe', contentType: 'application/octet-stream' });
    assert.equal(badExt.status, 400);

    // 3. Validate & commit round-trip + invalid row rollback protection (invalid calendar date & failed DB row leave no partial customer)
    const rowsToValidate = [
      {
        rowNumber: 2,
        customerName: 'Unicode Client ₹',
        mobile: '9888111222',
        orderType: 'YOUTUBE_LIVE',
        orderSource: 'YOUTUBE_LIVE',
        title: '=CMD|Calc Stage Kit',
        orderDate: '2026-12-10',
        dueDate: '2026-12-20',
        totalAmountInr: '12345.67',
        advanceInr: '2345.67',
        priority: 'HIGH',
        ytLiveSessionName: 'Live #8',
        eventVenue: '',
        notes: 'Fragile',
      },
      {
        rowNumber: 3,
        customerName: 'Bad Date Row',
        mobile: '9888999000',
        orderType: 'PRODUCT',
        orderSource: 'DIRECT',
        title: 'Should Not Create',
        orderDate: '2026-02-30', // impossible calendar date
        dueDate: '2026-12-20',
        totalAmountInr: '1000',
      },
    ];

    const valRes = await agent.post('/api/orders/import/validate').send({ rows: rowsToValidate });
    assert.equal(valRes.status, 200);
    assert.equal(valRes.body.results[0].valid, true);
    assert.equal(valRes.body.results[0].normalized.totalPaise, 1234567);
    assert.equal(valRes.body.results[1].valid, false);

    const commitRes = await agent.post('/api/orders/import/commit').send({ rows: rowsToValidate, skipDuplicates: true });
    assert.equal(commitRes.status, 200);
    assert.equal(commitRes.body.importedCount, 1);
    assert.equal(commitRes.body.failedCount, 1);

    // Verify invalid row left ZERO partial customer/order records
    assert.equal(await defaultMongoDomainStore.database().collection('customers').countDocuments({ primary_mobile: '9888999000' }), 0);

    // Re-validate same row -> duplicate detected!
    const dupCheck = await agent.post('/api/orders/import/validate').send({ rows: [rowsToValidate[0]] });
    assert.equal(dupCheck.body.results[0].isDuplicate, true);

    // 4. Reports export (XLSX + CSV formula injection neutralized)
    const xlsxReport = await agent.get('/api/reports/all-orders/export?format=xlsx').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(xlsxReport.status, 200);
    assert.equal(xlsxReport.body.subarray(0, 2).toString('ascii'), 'PK');
    const parsedReportXlsx = await parseSpreadsheetUpload(
      xlsxReport.body,
      'report.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    assert.ok(parsedReportXlsx.totalRows >= 4);

    const csvReport = await agent.get('/api/reports/all-orders/export?format=csv');
    assert.equal(csvReport.status, 200);
    assert.match(csvReport.text, /'=CMD\|Calc Stage Kit/);
  } finally {
    await mongoConnection.close();
  }
});
