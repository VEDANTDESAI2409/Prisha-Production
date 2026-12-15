import { createHash } from 'node:crypto';
import { createReadStream, chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { z } from 'zod';
import { loadProjectEnv } from '../../config/loadEnv';
import { MongoConfigurationError, resolveMongoConfig } from '../mongo/config';
import { ensureSrvDnsServers } from '../mongo/dnsSupport';
import { classifyMongoConnectionError, MongoInfrastructureError } from '../mongo/errors';
import { SQLITE_MONGO_MIGRATION_CONFIRMATION, migrationReportMarkdown, runSqliteToMongoMigration } from './runner';
import { openMigrationSnapshot, createSqliteMigrationSnapshot, type MigrationSnapshotManifest } from './snapshot';
import { reconcileSqliteAndMongo, reconciliationReportMarkdown } from './reconcile';
import { FilesystemMigrationStorage, fileMigrationReportMarkdown, migratePhysicalUploads } from './files';
import { validateMongoDeployment } from '../mongo/deploymentValidation';

const manifestSchema = z.object({
  formatVersion: z.literal(1), createdAt: z.string().datetime(), sourceFileName: z.string(), snapshotFileName: z.string(),
  snapshotSha256: z.string().regex(/^[a-f0-9]{64}$/), sqliteIntegrity: z.literal('ok'), sourceCounts: z.record(z.string(), z.number()),
  invalidatedSessionCount: z.number().int().nonnegative(), unsupportedPendingNotificationCount: z.number().int().nonnegative(), unsupportedPendingNotificationIds: z.array(z.string()),
  unsupportedLegacyRecords: z.array(z.object({ table: z.string(), column: z.string(), count: z.number().int().positive(), sampleIds: z.array(z.string()), reason: z.string() }).strict()), newMongoCollections: z.array(z.string()),
}).strict();

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Required migration configuration is missing: ${name}.`);
  return value;
}
function writeJson(filename: string, value: unknown): void {
  writeFileSync(path.resolve(filename), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}
async function sha256File(filename: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => { const input = createReadStream(filename); input.on('data', chunk => hash.update(chunk)); input.on('error', reject); input.on('end', resolve); });
  return hash.digest('hex');
}
async function readManifest(filename: string, snapshotPath: string): Promise<MigrationSnapshotManifest> {
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(filename, 'utf8')));
  if (await sha256File(snapshotPath) !== manifest.snapshotSha256) throw new Error('Snapshot checksum does not match its migration manifest.');
  return manifest;
}
function confirmationArgument(): string | undefined { return process.argv.find(argument => argument.startsWith('--confirm='))?.slice('--confirm='.length); }
function baseReportPath(): string { return required('MIGRATION_REPORT_PATH'); }

async function withMongo<T>(operation: (client: MongoClient, databaseName: string) => Promise<T>): Promise<T> {
  loadProjectEnv();
  const config = resolveMongoConfig();
  await ensureSrvDnsServers(config.uri);
  const client = new MongoClient(config.uri);
  try { await client.connect(); return await operation(client, config.databaseName); }
  catch (error) {
    if (error instanceof MongoConfigurationError || error instanceof MongoInfrastructureError) {
      throw error;
    }
    throw classifyMongoConnectionError(error);
  }
  finally { await client.close(); }
}

async function main(): Promise<void> {
  loadProjectEnv();
  const command = process.argv[2];
  if (command === 'snapshot') {
    const sourceUrl = required('MIGRATION_SOURCE_DATABASE_URL');
    const output = path.resolve(required('MIGRATION_SNAPSHOT_PATH'));
    const manifest: MigrationSnapshotManifest = await createSqliteMigrationSnapshot(sourceUrl, output);
    chmodSync(output, 0o600);
    const manifestPath = process.env.MIGRATION_MANIFEST_PATH?.trim() || `${output}.manifest.json`;
    writeJson(manifestPath, manifest);
    process.stdout.write(JSON.stringify({ created: true, sourceCountTables: Object.keys(manifest.sourceCounts).length, invalidatedSessionCount: manifest.invalidatedSessionCount, pendingLegacyNotificationDeliveries: manifest.unsupportedPendingNotificationCount }));
    return;
  }

  if (command === 'validate') {
    await withMongo(async (client, databaseName) => {
      const report = await validateMongoDeployment(client, client.db(databaseName), {
        applyIndexes: process.argv.includes('--apply-indexes'),
        probeWritePermission: process.argv.includes('--probe-write'),
        probeTransactions: process.argv.includes('--probe-transactions'),
      });
      const optionalBase = process.env.MIGRATION_REPORT_PATH?.trim();
      if (optionalBase) {
        writeJson(`${optionalBase}.json`, report);
        writeFileSync(`${optionalBase}.md`, `# MongoDB Deployment Validation\n\n- Status: **${report.status}**\n- Server: ${report.server.version ?? 'unknown'} (${report.server.topology})\n- Transaction probe: ${report.transactionProbe}\n- Index creation permission: ${report.indexCreationPermission}\n\n${report.issues.map(issue => `- ${issue}`).join('\n')}\n`, { mode: 0o600 });
      }
      if (report.status !== 'PASS') process.exitCode = 2;
      process.stdout.write(`${JSON.stringify({ command: 'validate', status: report.status, server: report.server, transactionProbe: report.transactionProbe, indexCreationPermission: report.indexCreationPermission, missingCollections: report.requiredCollections.missing, missingIndexes: report.missingIndexes.length, issues: report.issues })}\n`);
    });
    return;
  }

  const snapshotPath = path.resolve(required('MIGRATION_SNAPSHOT_PATH'));
  const manifestPath = path.resolve(process.env.MIGRATION_MANIFEST_PATH?.trim() || `${snapshotPath}.manifest.json`);
  const manifest = await readManifest(manifestPath, snapshotPath);
  const source = await openMigrationSnapshot(snapshotPath);
  try {
    if (command === 'dry-run') {
      const report = await runSqliteToMongoMigration(source, null, manifest.snapshotSha256, { dryRun: true, unsupportedPendingNotificationCount: manifest.unsupportedPendingNotificationCount, unsupportedPendingNotificationIds: manifest.unsupportedPendingNotificationIds, unsupportedLegacyRecords: manifest.unsupportedLegacyRecords });
      const base = baseReportPath(); writeJson(`${base}.json`, report); writeFileSync(`${base}.md`, migrationReportMarkdown(report), { mode: 0o600 });
      process.stdout.write(JSON.stringify({ mode: report.mode, collections: Object.keys(report.collections).length, pendingLegacyNotificationDeliveries: report.unsupportedPendingNotificationCount }));
      return;
    }
    if (command === 'apply') {
      const confirmation = confirmationArgument();
      if (confirmation !== SQLITE_MONGO_MIGRATION_CONFIRMATION) throw new Error(`Pass --confirm=${SQLITE_MONGO_MIGRATION_CONFIRMATION} only after approved maintenance and target verification.`);
      const checkpointPath = required('MIGRATION_CHECKPOINT_PATH');
      await withMongo(async (client, databaseName) => {
        const db = client.db(databaseName);
        const migration = await runSqliteToMongoMigration(source, db, manifest.snapshotSha256, { dryRun: false, confirmation, checkpointPath, unsupportedPendingNotificationCount: manifest.unsupportedPendingNotificationCount, unsupportedPendingNotificationIds: manifest.unsupportedPendingNotificationIds, unsupportedLegacyRecords: manifest.unsupportedLegacyRecords });
        const reconciliation = await reconcileSqliteAndMongo(source, db, manifest.snapshotSha256);
        const base = baseReportPath();
        writeJson(`${base}.migration.json`, migration); writeFileSync(`${base}.migration.md`, migrationReportMarkdown(migration), { mode: 0o600 });
        writeJson(`${base}.reconciliation.json`, reconciliation); writeFileSync(`${base}.reconciliation.md`, reconciliationReportMarkdown(reconciliation), { mode: 0o600 });
        if (migration.errors.length || reconciliation.status !== 'PASS') throw new Error('Post-import reconciliation failed; cutover must remain blocked.');
      });
      process.stdout.write(JSON.stringify({ mode: 'APPLIED', reconciliation: 'PASS' }));
      return;
    }
    if (command === 'reconcile') {
      await withMongo(async (client, databaseName) => {
        const report = await reconcileSqliteAndMongo(source, client.db(databaseName), manifest.snapshotSha256);
        const base = baseReportPath(); writeJson(`${base}.json`, report); writeFileSync(`${base}.md`, reconciliationReportMarkdown(report), { mode: 0o600 });
        if (report.status !== 'PASS') throw new Error('Reconciliation failed; cutover must remain blocked.');
      });
      process.stdout.write(JSON.stringify({ status: 'PASS' }));
      return;
    }
    if (command === 'files') {
      const destination = required('MIGRATION_UPLOAD_DESTINATION');
      const sourceRoot = required('MIGRATION_UPLOAD_SOURCE');
      const storage = new FilesystemMigrationStorage(destination);
      const report = await migratePhysicalUploads(sourceRoot, storage, source, path.basename(path.resolve(destination)));
      const base = baseReportPath(); writeJson(`${base}.json`, report); writeFileSync(`${base}.md`, fileMigrationReportMarkdown(report), { mode: 0o600 });
      process.stdout.write(JSON.stringify({ status: report.status, files: report.entries.length, missingMetadataFiles: report.missingMetadataFiles.length, orphanFiles: report.orphanFiles.length }));
      if (report.status !== 'PASS') process.exitCode = 2;
      return;
    }
    throw new Error('Choose migration command: snapshot, dry-run, apply, reconcile, files, or validate.');
  } finally { await source.close(); }
}

main().catch(error => {
  const message = error instanceof Error ? error.message : 'Migration command failed.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
