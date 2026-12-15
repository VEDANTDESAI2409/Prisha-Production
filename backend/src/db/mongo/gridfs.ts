import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { Db, GridFSBucket, ObjectId, type Document, type IndexDescription } from 'mongodb';
import type { MongoDatabaseHandle } from './connection';

export const PRISHA_GRIDFS_BUCKET_NAME = 'prisha_files';
export const PRISHA_GRIDFS_CHUNK_SIZE_BYTES = 255 * 1024;

export const GRIDFS_INDEX_PLANS: ReadonlyArray<{ collection: string; indexes: IndexDescription[] }> = [
  {
    collection: `${PRISHA_GRIDFS_BUCKET_NAME}.files`,
    indexes: [{ key: { filename: 1, uploadDate: 1 }, name: 'idx_prisha_files_filename_date' }],
  },
  {
    collection: `${PRISHA_GRIDFS_BUCKET_NAME}.chunks`,
    indexes: [{ key: { files_id: 1, n: 1 }, name: 'uq_prisha_chunks_file_n', unique: true }],
  },
];

export interface GridFSFileRecord {
  fileId: string;
  filename: string;
  length: number;
  chunkSize: number;
  uploadDate: string;
  contentType: string;
  metadata: Record<string, unknown>;
}

interface RawGridFSFileDoc extends Document {
  _id: ObjectId | string;
  filename: string;
  length: number;
  chunkSize?: number;
  uploadDate?: Date | string;
  contentType?: string;
  metadata?: Record<string, unknown>;
}

interface RawGridFSChunkDoc extends Document {
  _id: ObjectId | string;
  files_id: ObjectId | string;
  n: number;
  data: Buffer | { buffer?: Buffer } | string;
}

const bucketCache = new WeakMap<object, GridFSBucket>();

function isNativeMongoDb(db: MongoDatabaseHandle): db is Db {
  return db instanceof Db;
}

export function getGridFSBucket(db: MongoDatabaseHandle): GridFSBucket | null {
  if (!isNativeMongoDb(db)) return null;
  let bucket = bucketCache.get(db);
  if (!bucket) {
    bucket = new GridFSBucket(db, {
      bucketName: PRISHA_GRIDFS_BUCKET_NAME,
      chunkSizeBytes: PRISHA_GRIDFS_CHUNK_SIZE_BYTES,
    });
    bucketCache.set(db, bucket);
  }
  return bucket;
}

export async function initializeMongoGridFS(db: MongoDatabaseHandle): Promise<{ bucketName: string }> {
  getGridFSBucket(db);
  for (const plan of GRIDFS_INDEX_PLANS) {
    await db.collection(plan.collection).createIndexes(plan.indexes);
  }
  return { bucketName: PRISHA_GRIDFS_BUCKET_NAME };
}

function normalizeGridFSRecord(doc: RawGridFSFileDoc): GridFSFileRecord {
  const fileId = doc._id instanceof ObjectId ? doc._id.toHexString() : String(doc._id);
  const uploadDate = doc.uploadDate instanceof Date
    ? doc.uploadDate.toISOString()
    : typeof doc.uploadDate === 'string'
    ? doc.uploadDate
    : new Date().toISOString();
  const metadata = doc.metadata && typeof doc.metadata === 'object' ? { ...doc.metadata } : {};
  const contentType =
    typeof metadata.mimeType === 'string' && metadata.mimeType
      ? metadata.mimeType
      : typeof doc.contentType === 'string' && doc.contentType
      ? doc.contentType
      : 'application/octet-stream';

  return {
    fileId,
    filename: String(doc.filename),
    length: Number(doc.length ?? 0),
    chunkSize: Number(doc.chunkSize ?? PRISHA_GRIDFS_CHUNK_SIZE_BYTES),
    uploadDate,
    contentType,
    metadata,
  };
}

function toGridFSObjectIdOrString(id: string): ObjectId | string {
  return ObjectId.isValid(id) && /^[a-f0-9]{24}$/i.test(id) ? new ObjectId(id) : id;
}

export async function uploadBufferToGridFS(
  db: MongoDatabaseHandle,
  input: {
    fileId?: string;
    filename: string;
    contentType: string;
    buffer: Buffer;
    metadata?: Record<string, unknown>;
  }
): Promise<GridFSFileRecord> {
  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const metadata: Record<string, unknown> = {
    ...(input.metadata || {}),
    mimeType: input.contentType,
    sha256,
  };

  const bucket = getGridFSBucket(db);
  if (bucket) {
    const chosenId = input.fileId ? toGridFSObjectIdOrString(input.fileId) : new ObjectId();
    const uploadStream =
      chosenId instanceof ObjectId
        ? bucket.openUploadStreamWithId(chosenId, input.filename, { metadata })
        : bucket.openUploadStreamWithId(chosenId as unknown as ObjectId, input.filename, { metadata });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err instanceof Error ? err : new Error('GridFS upload failed.'));
      };
      uploadStream.once('error', fail);
      uploadStream.once('finish', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      Readable.from(input.buffer)
        .once('error', fail)
        .pipe(uploadStream);
    });

    const found = await findGridFSFile(db, {
      fileId: chosenId instanceof ObjectId ? chosenId.toHexString() : String(chosenId),
    });
    if (found) return found;

    return {
      fileId: chosenId instanceof ObjectId ? chosenId.toHexString() : String(chosenId),
      filename: input.filename,
      length: input.buffer.length,
      chunkSize: PRISHA_GRIDFS_CHUNK_SIZE_BYTES,
      uploadDate: new Date().toISOString(),
      contentType: input.contentType,
      metadata,
    };
  }

  // Fallback for MongoDatabaseHandle mocks in unit tests
  const fileId = input.fileId || new ObjectId().toHexString();
  const uploadDate = new Date().toISOString();
  const filesCol = db.collection<RawGridFSFileDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.files`);
  const chunksCol = db.collection<RawGridFSChunkDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.chunks`);

  await filesCol.insertOne({
    _id: fileId,
    filename: input.filename,
    length: input.buffer.length,
    chunkSize: PRISHA_GRIDFS_CHUNK_SIZE_BYTES,
    uploadDate,
    contentType: input.contentType,
    metadata,
  });

  const chunkDocs: RawGridFSChunkDoc[] = [];
  if (input.buffer.length === 0) {
    chunkDocs.push({ _id: new ObjectId().toHexString(), files_id: fileId, n: 0, data: Buffer.alloc(0).toString('base64') });
  } else {
    for (let offset = 0, n = 0; offset < input.buffer.length; offset += PRISHA_GRIDFS_CHUNK_SIZE_BYTES, n += 1) {
      const slice = input.buffer.subarray(offset, offset + PRISHA_GRIDFS_CHUNK_SIZE_BYTES);
      chunkDocs.push({
        _id: new ObjectId().toHexString(),
        files_id: fileId,
        n,
        data: slice.toString('base64'),
      });
    }
  }
  if (chunkDocs.length > 0) {
    await chunksCol.insertMany(chunkDocs);
  }

  return {
    fileId,
    filename: input.filename,
    length: input.buffer.length,
    chunkSize: PRISHA_GRIDFS_CHUNK_SIZE_BYTES,
    uploadDate,
    contentType: input.contentType,
    metadata,
  };
}

export async function findGridFSFile(
  db: MongoDatabaseHandle,
  identifier: { fileId?: string | null; filename?: string | null }
): Promise<GridFSFileRecord | null> {
  const filesCol = db.collection<RawGridFSFileDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.files`);

  if (identifier.fileId) {
    const rawId = identifier.fileId.trim();
    if (isNativeMongoDb(db)) {
      const doc = await filesCol.findOne({
        _id: toGridFSObjectIdOrString(rawId),
      });
      if (doc) return normalizeGridFSRecord(doc);
    } else {
      const doc = await filesCol.findOne({ _id: rawId });
      if (doc) return normalizeGridFSRecord(doc);
    }
  }

  if (identifier.filename) {
    const cleanName = identifier.filename.trim();
    if (cleanName) {
      const doc = await filesCol.findOne({ filename: cleanName });
      if (doc) return normalizeGridFSRecord(doc);
    }
  }

  return null;
}

export async function listGridFSFiles(db: MongoDatabaseHandle): Promise<GridFSFileRecord[]> {
  const filesCol = db.collection<RawGridFSFileDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.files`);
  const docs = await filesCol.find({}).sort({ uploadDate: 1 }).toArray();
  return docs.map(normalizeGridFSRecord);
}

function decodeChunkData(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (typeof raw === 'string') return Buffer.from(raw, 'base64');
  if (raw && typeof raw === 'object' && 'buffer' in raw) {
    const inner = (raw as { buffer: Uint8Array | ArrayBuffer }).buffer;
    return Buffer.from(inner instanceof ArrayBuffer ? new Uint8Array(inner) : inner);
  }
  return Buffer.alloc(0);
}

export async function readGridFSBuffer(
  db: MongoDatabaseHandle,
  fileId: string
): Promise<Buffer | null> {
  const bucket = getGridFSBucket(db);
  if (bucket) {
    const id = toGridFSObjectIdOrString(fileId);
    const stream = bucket.openDownloadStream(id as ObjectId);
    return await new Promise<Buffer | null>((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      stream.once('error', (err: any) => {
        if (err?.code === 'ENOENT' || /FileNotFound/i.test(String(err?.message || ''))) {
          resolve(null);
          return;
        }
        reject(err instanceof Error ? err : new Error('Failed to read GridFS file.'));
      });
      stream.once('end', () => resolve(Buffer.concat(chunks)));
    });
  }

  const file = await findGridFSFile(db, { fileId });
  if (!file) return null;
  const chunksCol = db.collection<RawGridFSChunkDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.chunks`);
  const chunks = await chunksCol.find({ files_id: file.fileId }).sort({ n: 1 }).toArray();
  return Buffer.concat(chunks.map(chunk => decodeChunkData(chunk.data)));
}

export async function openGridFSDownloadStream(
  db: MongoDatabaseHandle,
  fileRecord: GridFSFileRecord
): Promise<Readable> {
  const bucket = getGridFSBucket(db);
  if (bucket) {
    return bucket.openDownloadStream(toGridFSObjectIdOrString(fileRecord.fileId) as ObjectId);
  }

  const buffer = await readGridFSBuffer(db, fileRecord.fileId);
  if (!buffer) {
    const err = Object.assign(new Error('FileNotFound: File does not exist in GridFS.'), { code: 'ENOENT' });
    throw err;
  }
  return Readable.from(buffer);
}

export async function deleteGridFSFile(
  db: MongoDatabaseHandle,
  identifier: { fileId?: string | null; filename?: string | null }
): Promise<boolean> {
  const found = await findGridFSFile(db, identifier);
  if (!found) return false;

  const bucket = getGridFSBucket(db);
  if (bucket) {
    try {
      await bucket.delete(toGridFSObjectIdOrString(found.fileId) as ObjectId);
      return true;
    } catch (err: any) {
      if (/FileNotFound/i.test(String(err?.message || ''))) return false;
      throw err;
    }
  }

  const filesCol = db.collection<RawGridFSFileDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.files`);
  const chunksCol = db.collection<RawGridFSChunkDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.chunks`);
  await chunksCol.deleteMany({ files_id: found.fileId });
  const res = await filesCol.deleteOne({ _id: found.fileId });
  return res.deletedCount === 1;
}

export async function checkGridFSHealth(db: MongoDatabaseHandle): Promise<{ ok: boolean; bucketName: string; fileCount?: number }> {
  try {
    const filesCol = db.collection<RawGridFSFileDoc>(`${PRISHA_GRIDFS_BUCKET_NAME}.files`);
    const fileCount = await filesCol.estimatedDocumentCount();
    return { ok: true, bucketName: PRISHA_GRIDFS_BUCKET_NAME, fileCount };
  } catch {
    return { ok: false, bucketName: PRISHA_GRIDFS_BUCKET_NAME };
  }
}
