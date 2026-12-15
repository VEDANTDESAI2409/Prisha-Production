import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MongoClient } from 'mongodb';
import { MongoConfigurationError } from './config';

export const PRISHA_TEST_DB_PREFIX = 'prisha_production_test_';
export const DEFAULT_TEST_SOURCE_DB_NAME = 'prisha_production_test_main';
export const DEFAULT_TEST_RESTORE_DB_NAME = 'prisha_production_test_restore';
const RESERVED_SYSTEM_DBS = new Set(['admin', 'local', 'config', 'prisha_production']);

export interface IsolatedTestConfig {
  enabled: boolean;
  reason?: string;
  uri?: string;
  runId?: string;
  baseDatabaseName?: string;
  databaseName?: string;
  restoreDatabaseName?: string;
  ownedDatabaseNames?: string[];
}

function parseTestDotEnvProtectedDbNames(backendRoot?: string): Set<string> {
  const protectedNames = new Set<string>(['prisha_production']);
  const rootDir = backendRoot ?? path.resolve(__dirname, '../../..');
  const candidates = [path.join(rootDir, '.env'), path.resolve(rootDir, '..', '.env')];

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const text = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key === 'MONGODB_DB_NAME' && val.trim()) {
        protectedNames.add(val.trim());
      }
      if (key === 'MONGODB_URI' && val.trim()) {
        try {
          const p = new URL(val.trim()).pathname.replace(/^\/+|\/+$/g, '');
          if (p) protectedNames.add(decodeURIComponent(p));
        } catch {
          // ignore malformed production URI while extracting name
        }
      }
    }
  }
  return protectedNames;
}

function extractDbNameFromUri(uri: string): string {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new MongoConfigurationError('MONGODB_TEST_URI is not a valid MongoDB connection string.');
  }
  if (!/^mongodb(?:\+srv)?:$/i.test(parsed.protocol)) {
    throw new MongoConfigurationError('MONGODB_TEST_URI must use the mongodb:// or mongodb+srv:// scheme.');
  }
  return decodeURIComponent(parsed.pathname.replace(/^\/+|\/+$/g, ''));
}

export function validateTestDatabaseName(dbName: string, protectedProductionNames: Set<string>): void {
  if (!dbName || /[/\\. "$*<>:|?]/.test(dbName)) {
    throw new MongoConfigurationError('Test database name is empty or contains invalid characters.');
  }
  if (RESERVED_SYSTEM_DBS.has(dbName.toLowerCase())) {
    throw new MongoConfigurationError(`Refusing reserved database name "${dbName}" for integration tests.`);
  }
  if (!dbName.startsWith(PRISHA_TEST_DB_PREFIX)) {
    throw new MongoConfigurationError(
      `Integration test database name "${dbName}" must start with "${PRISHA_TEST_DB_PREFIX}".`
    );
  }
  if (protectedProductionNames.has(dbName)) {
    throw new MongoConfigurationError(
      `Refusing integration test database "${dbName}" because it matches a protected application database.`
    );
  }
}

/**
 * Fail-closed Stage B isolation resolver.
 * Never falls back to MONGODB_URI and refuses write tests if isolation cannot be guaranteed.
 */
export function resolveIsolatedTestEnvironment(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  options: { backendRoot?: string; runId?: string } = {}
): IsolatedTestConfig {
  const testUri = sourceEnv.MONGODB_TEST_URI?.trim();
  if (!testUri) {
    return {
      enabled: false,
      reason: 'MONGODB_TEST_URI is not configured; real Atlas write tests are safely skipped without touching MONGODB_URI.',
    };
  }

  const uriDbName = extractDbNameFromUri(testUri);
  const explicitTestDbName = sourceEnv.MONGODB_TEST_DB_NAME?.trim();
  const explicitRestoreDbName = sourceEnv.MONGODB_TEST_RESTORE_DB_NAME?.trim();

  const protectedNames = parseTestDotEnvProtectedDbNames(options.backendRoot);
  if (sourceEnv.MONGODB_DB_NAME?.trim()) {
    protectedNames.add(sourceEnv.MONGODB_DB_NAME.trim());
  }
  const prodUri = sourceEnv.MONGODB_URI?.trim();
  if (prodUri) {
    if (prodUri === testUri && !explicitTestDbName) {
      throw new MongoConfigurationError(
        'MONGODB_TEST_URI matches MONGODB_URI without an isolated MONGODB_TEST_DB_NAME override.'
      );
    }
    try {
      const prodPath = extractDbNameFromUri(prodUri);
      if (prodPath) protectedNames.add(prodPath);
    } catch {
      // ignore
    }
  }

  const runId = (options.runId ?? randomUUID().replace(/-/g, '').slice(0, 12)).toLowerCase();
  const baseDatabaseName = explicitTestDbName || uriDbName || DEFAULT_TEST_SOURCE_DB_NAME;

  // Always check baseDatabaseName obeys test prefix & isn't a protected DB
  validateTestDatabaseName(baseDatabaseName, protectedNames);

  // Preserve exact named database when explicitly provided via MONGODB_TEST_DB_NAME or URI path
  // so restricted database-scoped Atlas roles work without cluster-wide wildcard privileges.
  const useDynamicNames = sourceEnv.MONGODB_TEST_DYNAMIC_NAMES === 'true';
  const effectiveDbName = useDynamicNames
    ? `${baseDatabaseName.replace(/_+$/, '')}_${runId}`.slice(0, 63)
    : baseDatabaseName;
  const restoreDbName = explicitRestoreDbName
    ? explicitRestoreDbName
    : effectiveDbName === DEFAULT_TEST_SOURCE_DB_NAME
      ? DEFAULT_TEST_RESTORE_DB_NAME
      : effectiveDbName.endsWith('_main')
        ? `${effectiveDbName.slice(0, -5)}_restore`.slice(0, 63)
        : `${effectiveDbName}_restore`.slice(0, 63);

  validateTestDatabaseName(effectiveDbName, protectedNames);
  validateTestDatabaseName(restoreDbName, protectedNames);
  if (effectiveDbName === restoreDbName) {
    throw new MongoConfigurationError('Source and restore test database names must differ.');
  }

  return {
    enabled: true,
    uri: testUri,
    runId,
    baseDatabaseName,
    databaseName: effectiveDbName,
    restoreDatabaseName: restoreDbName,
    ownedDatabaseNames: [effectiveDbName, restoreDbName],
  };
}

/**
 * Verifies strict test ownership before any database-level cleanup / dropDatabase().
 */
export function assertSafeTestDatabaseOwnership(
  databaseName: string,
  ownedDatabaseNames: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env
): void {
  const protectedNames = parseTestDotEnvProtectedDbNames();
  if (sourceEnv.MONGODB_DB_NAME?.trim()) {
    protectedNames.add(sourceEnv.MONGODB_DB_NAME.trim());
  }
  validateTestDatabaseName(databaseName, protectedNames);
  if (!ownedDatabaseNames.includes(databaseName)) {
    throw new MongoConfigurationError(
      `Refusing destructive cleanup on unowned database "${databaseName}".`
    );
  }
}

/**
 * Cleans up an explicitly verified, test-owned database.
 * Attempts dropDatabase() first and falls back to dropping test collections
 * cleanly if the restricted Atlas user only holds readWrite (without dbAdmin).
 */
export async function cleanupOwnedTestDatabase(
  client: MongoClient,
  databaseName: string,
  ownedDatabaseNames: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env
): Promise<void> {
  assertSafeTestDatabaseOwnership(databaseName, ownedDatabaseNames, sourceEnv);
  const db = client.db(databaseName);
  try {
    await db.dropDatabase();
    return;
  } catch {
    // Fall back to collection-level cleanup for readWrite-only restricted users
  }
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  for (const col of collections) {
    if (col.name.startsWith('system.')) continue;
    await db.collection(col.name).drop().catch(async () => {
      await db.collection(col.name).deleteMany({}).catch(() => {});
    });
  }
}
