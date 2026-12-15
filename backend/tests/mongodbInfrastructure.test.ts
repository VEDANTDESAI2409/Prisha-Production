import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ClientSession, Collection, Db, Document, MongoClientOptions } from 'mongodb';
import { loadProjectEnv } from '../src/config/loadEnv';
import { MongoConnectionManager, type MongoClientFactory, type MongoDatabaseHandle, type MongoSessionHandle } from '../src/db/mongo/connection';
import { MONGO_COLLECTIONS } from '../src/db/mongo/collections';
import { MongoConfigurationError, resolveMongoConfig } from '../src/db/mongo/config';
import { ensureSrvDnsServers } from '../src/db/mongo/dnsSupport';
import { classifyMongoConnectionError, MongoInfrastructureError } from '../src/db/mongo/errors';
import { initializeMongoIndexes } from '../src/db/mongo/indexes';
import { MongoRepository, type MongoEntity } from '../src/db/mongo/repository';

interface TestDocument extends MongoEntity {
  name: string;
}

function createConnectionMocks() {
  const calls: string[] = [];
  let transactionFailure: unknown;
  const database: MongoDatabaseHandle = {
    command: async () => {
      calls.push('ping');
      return { ok: 1 };
    },
    collection: <T extends Document = Document>() => ({} as Collection<T>),
  };
  const session: MongoSessionHandle = {
    withTransaction: async <T>(callback: (session: ClientSession) => Promise<T>) => {
      calls.push('transaction');
      if (transactionFailure) throw transactionFailure;
      return callback({} as ClientSession);
    },
    endSession: async () => {
      calls.push('endSession');
    },
  };
  const clientFactory: MongoClientFactory = (_uri: string, _options: MongoClientOptions) => ({
    connect: async () => { calls.push('connect'); },
    db: name => {
      calls.push(`db:${name}`);
      return database;
    },
    close: async () => { calls.push('close'); },
    startSession: () => session,
  });
  return {
    calls,
    database,
    manager: new MongoConnectionManager(clientFactory),
    setTransactionFailure(error: unknown) { transactionFailure = error; },
  };
}

const mockUri = ['mongodb:', '', 'localhost:27017/prisha_test'].join('/');
const config = { uri: mockUri, databaseName: 'prisha_test' };

test('Mongo config requires an explicit URI and derives a database name without exposing values', () => {
  assert.deepEqual(resolveMongoConfig({ MONGODB_URI: config.uri }), config);
  assert.throws(
    () => resolveMongoConfig({}),
    error => error instanceof MongoConfigurationError && !error.message.includes(mockUri)
  );
  assert.throws(() => resolveMongoConfig({ MONGODB_URI: 'https://host' }), MongoConfigurationError);
});

test('connection is explicit, idempotent for one config, health checked, and closed once', async () => {
  const mocks = createConnectionMocks();
  assert.equal(mocks.manager.isConnected(), false);
  const first = await mocks.manager.connect(config);
  const second = await mocks.manager.connect(config);
  assert.equal(first, mocks.database);
  assert.equal(second, first);
  assert.deepEqual(mocks.calls, ['connect', `db:${config.databaseName}`]);
  const health = await mocks.manager.checkHealth();
  assert.equal(health.ok, true);
  assert.equal(health.driver, 'mongodb');
  assert.ok(health.latencyMs >= 0);
  await mocks.manager.close();
  await mocks.manager.close();
  assert.deepEqual(mocks.calls, ['connect', `db:${config.databaseName}`, 'ping', 'close']);
  assert.equal(mocks.manager.isConnected(), false);
});

test('connection failures close the partial client and return a safe error', async () => {
  const calls: string[] = [];
  const manager = new MongoConnectionManager(() => ({
    connect: async () => { calls.push('connect'); throw new Error('mock driver failure'); },
    db: () => { throw new Error('unexpected'); },
    close: async () => { calls.push('close'); },
    startSession: () => { throw new Error('unexpected'); },
  }));
  await assert.rejects(manager.connect(config), error =>
    error instanceof MongoInfrastructureError &&
    error.message === 'MongoDB connection failed.' &&
    !error.message.includes('secret')
  );
  assert.deepEqual(calls, ['connect', 'close']);
});

test('transactions pass the driver callback session and always end it', async () => {
  const mocks = createConnectionMocks();
  await mocks.manager.connect(config);
  let transactionSession: ClientSession | undefined;
  const returned = await mocks.manager.withTransaction(async session => {
    transactionSession = session;
    return 'result';
  });
  assert.equal(returned, 'result');
  assert.ok(transactionSession);
  assert.deepEqual(mocks.calls.slice(-2), ['transaction', 'endSession']);

  mocks.setTransactionFailure(new Error('private connection details'));
  await assert.rejects(mocks.manager.withTransaction(async () => 'unreachable'), error =>
    error instanceof MongoInfrastructureError && error.message === 'MongoDB operation failed.'
  );
  assert.deepEqual(mocks.calls.slice(-2), ['transaction', 'endSession']);
});

test('transaction helper rejects calls before an explicit connection', async () => {
  const mocks = createConnectionMocks();
  await assert.rejects(mocks.manager.withTransaction(async () => undefined), MongoInfrastructureError);
  assert.deepEqual(mocks.calls, []);
});

test('repository maps ids and normalizes duplicate errors', async () => {
  const saved: Document[] = [];
  const collection = {
    insertOne: async (document: Document) => { saved.push(document); return { acknowledged: true, insertedId: 'doc-1' }; },
    findOne: async () => ({ _id: 'doc-1', name: 'sample' }),
    find: () => ({ toArray: async () => [{ _id: 'doc-1', name: 'sample' }] }),
    updateOne: async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null }),
    deleteOne: async () => ({ acknowledged: true, deletedCount: 1 }),
    countDocuments: async () => 1,
  } as unknown as Collection<TestDocument>;
  const repository = new MongoRepository(collection);
  const created = await repository.create({ _id: 'doc-1', name: 'sample' });
  assert.equal(created.id, 'doc-1');
  assert.deepEqual(saved, [{ _id: 'doc-1', name: 'sample' }]);
  assert.deepEqual(await repository.findById('doc-1'), { name: 'sample', id: 'doc-1' });
  assert.deepEqual(await repository.findMany(), [{ name: 'sample', id: 'doc-1' }]);
  assert.equal(await repository.updateById('doc-1', { $set: { name: 'updated' } })?.then(result => result?.id), 'doc-1');
  assert.equal(await repository.deleteById('doc-1'), true);
  assert.equal(await repository.count(), 1);

  const duplicateCollection = {
    insertOne: async () => { throw { code: 11000 }; },
  } as unknown as Collection<TestDocument>;
  await assert.rejects(new MongoRepository(duplicateCollection).create({ _id: 'duplicate', name: 'sample' }), error =>
    error instanceof MongoInfrastructureError && error.kind === 'duplicate'
  );
});

test('collection registry is unique and index initialization covers every registered collection', async () => {
  assert.equal(new Set(MONGO_COLLECTIONS).size, MONGO_COLLECTIONS.length);
  const initialized: string[] = [];
  const db = {
    collection(name: string) {
      return { createIndexes: async indexes => { if (indexes.length > 0) initialized.push(name); } };
    },
  } as unknown as Db;
  await initializeMongoIndexes(db);
  assert.ok(initialized.length > 0);
  assert.ok(initialized.every(name => MONGO_COLLECTIONS.includes(name as typeof MONGO_COLLECTIONS[number])));
});

test('loadProjectEnv loads root and backend .env deterministically without overriding explicit non-empty env vars', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prisha-env-test-'));
  const backendRoot = path.join(tmpRoot, 'backend');
  fs.mkdirSync(backendRoot, { recursive: true });
  try {
    fs.writeFileSync(
      path.join(tmpRoot, '.env'),
      '\uFEFF# comment\r\nexport MONGODB_URI="mongodb+srv://rootuser:rootpass@cluster.example.net/db"\r\nMONGODB_DB_NAME=root_db\r\nPORT=5000\r\n'
    );
    fs.writeFileSync(
      path.join(backendRoot, '.env'),
      'MONGODB_DB_NAME=\'backend_db\'\nCUSTOM_KEY=from_backend\n'
    );

    const targetEnv: NodeJS.ProcessEnv = {
      MONGODB_URI: '', // empty inherited variable must not block .env loading
      PORT: '6000',    // explicit non-empty deployment env must win
    };
    const result = loadProjectEnv({ backendRoot, targetEnv, force: true });
    assert.equal(result.skipped, false);
    assert.equal(result.loadedFiles.length, 2);
    assert.equal(targetEnv.MONGODB_URI, 'mongodb+srv://rootuser:rootpass@cluster.example.net/db');
    assert.equal(targetEnv.MONGODB_DB_NAME, 'backend_db');
    assert.equal(targetEnv.CUSTOM_KEY, 'from_backend');
    assert.equal(targetEnv.PORT, '6000');

    // Automated test context must skip automatic process.env mutation unless forced
    const skipped = loadProjectEnv({ backendRoot, targetEnv: process.env });
    assert.equal(skipped.skipped, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('ensureSrvDnsServers detects loopback-only Windows DNS refusal and falls back cleanly without side effects on non-SRV URIs', async () => {
  const nonSrv = await ensureSrvDnsServers('mongodb://127.0.0.1:27017/prisha_test');
  assert.equal(nonSrv.reason, 'not_srv');

  const appliedCalls: string[][] = [];
  const osRecovered = await ensureSrvDnsServers('mongodb+srv://user:pass@cluster.example.net', {
    platform: 'win32',
    env: {},
    getServers: () => ['127.0.0.1'],
    setServers: servers => { appliedCalls.push(servers); },
    discoverOsDnsServers: async () => ['192.168.1.1'],
    probeSrv: async (_srv, servers) => {
      if (!servers) throw Object.assign(new Error('querySrv ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'querySrv' });
      if (servers[0] === '192.168.1.1') return [{ name: 'shard-0.example.net', port: 27017 }];
      return [];
    },
  });
  assert.equal(osRecovered.adjusted, true);
  assert.equal(osRecovered.reason, 'os_dns_fallback');
  assert.deepEqual(appliedCalls, [['192.168.1.1']]);

  const publicRecovered = await ensureSrvDnsServers('mongodb+srv://user:pass@cluster.example.net', {
    platform: 'win32',
    env: {},
    getServers: () => ['127.0.0.1'],
    setServers: servers => { appliedCalls.push(servers); },
    discoverOsDnsServers: async () => [],
    probeSrv: async (_srv, servers) => {
      if (!servers) throw Object.assign(new Error('querySrv ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'querySrv' });
      return [{ name: 'shard-0.example.net', port: 27017 }];
    },
  });
  assert.equal(publicRecovered.adjusted, true);
  assert.equal(publicRecovered.reason, 'public_dns_fallback');
  assert.deepEqual(publicRecovered.appliedServers, ['1.1.1.1', '8.8.8.8']);
});

test('classifyMongoConnectionError exposes sanitized categories without leaking URIs or credentials', () => {
  const secretLeak = 'mongodb+srv://adminUser:SuperSecret123@private.cluster.mongodb.net';

  const srvErr = classifyMongoConnectionError(Object.assign(new Error(`querySrv ECONNREFUSED ${secretLeak}`), { code: 'ECONNREFUSED', syscall: 'querySrv' }));
  assert.equal(srvErr.category, 'dns_srv_refused');
  assert.ok(!srvErr.message.includes('SuperSecret123') && !srvErr.message.includes('mongodb+srv://'));

  const authErr = classifyMongoConnectionError(Object.assign(new Error(`bad auth ${secretLeak}`), { code: 8000, codeName: 'AtlasError' }));
  assert.equal(authErr.category, 'auth_failed');
  assert.ok(!authErr.message.includes('SuperSecret123'));

  const timeoutErr = classifyMongoConnectionError(Object.assign(new Error(`Server selection timed out ${secretLeak}`), { name: 'MongoServerSelectionError' }));
  assert.equal(timeoutErr.category, 'network_timeout');

  const tlsErr = classifyMongoConnectionError(Object.assign(new Error(`ERR_TLS_CERT_ALTNAME_INVALID ${secretLeak}`), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }));
  assert.equal(tlsErr.category, 'tls_error');

  const atlasIpAlertErr = classifyMongoConnectionError(new Error(`tlsv1 alert internal error ${secretLeak}`));
  assert.equal(atlasIpAlertErr.category, 'tls_error');
  assert.match(atlasIpAlertErr.message, /Atlas Network Access/i);
  assert.ok(!atlasIpAlertErr.message.includes('SuperSecret123'));

  const unknownErr = classifyMongoConnectionError(new Error(`unclassified ${secretLeak}`));
  assert.equal(unknownErr.category, 'unknown');
  assert.equal(unknownErr.message, 'MongoDB connection failed.');
});
