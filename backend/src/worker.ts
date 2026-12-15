import { randomUUID } from 'node:crypto';
import { env, validateWorkerEnvironment } from './config/env';
import { MongoConfigurationError, resolveMongoConfig, type MongoConnectionConfig } from './db/mongo/config';
import type { MongoClientFactory } from './db/mongo/connection';
import { MongoInfrastructureError } from './db/mongo/errors';
import { createMongoFcmProvider, dispatchNextMongoNotification } from './db/mongo/domains/notifications';
import { generateMongoOperationalReminders, processNextMongoReminder } from './db/mongo/domains/reminders';
import { closeMongoServices, initializeMongoServices } from './db/mongo/domains/system';

export interface MongoWorkerHandle { stop(): Promise<void> }

export async function startMongoWorker(options: {
  pollIntervalMs?: number;
  batchLimit?: number;
  workerId?: string;
  config?: MongoConnectionConfig;
  clientFactory?: MongoClientFactory;
} = {}): Promise<MongoWorkerHandle> {
  if (!options.config) validateWorkerEnvironment();
  await initializeMongoServices(options.config ?? resolveMongoConfig(), options.clientFactory);
  const workerId = options.workerId ?? `worker-${randomUUID()}`;
  const pollIntervalMs = Math.max(1000, options.pollIntervalMs ?? 15_000);
  const batchLimit = Math.max(1, Math.min(options.batchLimit ?? 25, 100));
  const provider = env.fcm.isConfigured
    ? createMongoFcmProvider({ projectId: env.fcm.projectId, clientEmail: env.fcm.clientEmail, privateKey: env.fcm.privateKey })
    : null;
  let stopping = false;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let lastReminderSweep = 0;

  const tick = async () => {
    if (stopping || running) return;
    running = (async () => {
      const now = Date.now();
      if (now - lastReminderSweep >= 15 * 60_000) {
        await generateMongoOperationalReminders();
        lastReminderSweep = now;
      }
      for (let index = 0; index < batchLimit && !stopping; index += 1) {
        const result = await processNextMongoReminder(workerId);
        if (!result.claimed) break;
      }
      if (provider) {
        for (let index = 0; index < batchLimit && !stopping; index += 1) {
          const result = await dispatchNextMongoNotification(provider, workerId);
          if (!result.claimed) break;
        }
      }
    })().catch(() => {
      process.stderr.write('Mongo worker iteration failed. Check protected server logs for details.\n');
    }).finally(() => { running = null; });
    await running;
  };

  await tick();
  timer = setInterval(() => { void tick(); }, pollIntervalMs);
  return {
    async stop() {
      if (stopping) return;
      stopping = true;
      if (timer) clearInterval(timer);
      if (running) await running;
      await closeMongoServices();
    },
  };
}

if (require.main === module) {
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void workerStartup.then(worker => worker.stop()).then(() => {
      process.exitCode = 0;
    }).catch(() => {
      process.stderr.write('Mongo worker shutdown failed. Check protected server logs.\n');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  const workerStartup = startMongoWorker();
  workerStartup.catch((err: unknown) => {
    if (err instanceof MongoConfigurationError || err instanceof MongoInfrastructureError) {
      process.stderr.write(`Mongo worker startup failed: ${err.name} ${err.message}\n`);
    } else {
      process.stderr.write('Mongo worker startup failed. Check configuration and protected server logs.\n');
    }
    process.exitCode = 1;
  });
}
