import path from 'path';
import multer from 'multer';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const ALLOWED_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const ALLOWED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.csv',
  '.xls',
  '.xlsx',
]);

export const uploadSingleFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(Object.assign(new Error(`Unsupported or unsafe file extension: ${ext || 'none'}`), { statusCode: 400 }));
    }
    if (!ALLOWED_MIMES.has(file.mimetype)) {
      return cb(Object.assign(new Error(`Unsupported file type: ${file.mimetype}`), { statusCode: 400 }));
    }
    cb(null, true);
  },
});

const SPREADSHEET_ALLOWED_MIMES = new Set([
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
]);

const SPREADSHEET_ALLOWED_EXTS = new Set(['.csv', '.xlsx']);

export const uploadSpreadsheetMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!SPREADSHEET_ALLOWED_EXTS.has(ext)) {
      return cb(Object.assign(new Error(`Unsupported spreadsheet extension: ${ext || 'none'}. Use .xlsx or .csv.`), { statusCode: 400 }));
    }
    const mime = String(file.mimetype || '').toLowerCase();
    if (mime && !SPREADSHEET_ALLOWED_MIMES.has(mime)) {
      return cb(Object.assign(new Error(`Unsupported spreadsheet MIME type: ${file.mimetype}`), { statusCode: 400 }));
    }
    cb(null, true);
  },
});

export const uploadBackupMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});
