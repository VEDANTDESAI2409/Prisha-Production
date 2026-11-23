import { env, validateProductionEnvironment } from './config/env';
import { initializeMongoServices, closeMongoServices } from './db/mongo/domains/system';
import { resolveMongoConfig } from './db/mongo/config';
import { MongoConfigurationError } from './db/mongo/config';
import { MongoInfrastructureError } from './db/mongo/errors';
import { createApp } from './app';

async function bootstrap() {
  validateProductionEnvironment();
  await initializeMongoServices(resolveMongoConfig());
  const app = createApp();

  const server = app.listen(env.port, env.host, () => {
    console.log(`[Prisha Production] Server listening on http://${env.host}:${env.port} (TZ=${env.tz})`);
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Prisha Production] Received ${signal}; draining API requests.`);
    server.close(() => {
      void closeMongoServices().then(() => {
        process.exitCode = 0;
      }).catch(() => {
        process.stderr.write('[Prisha Production] MongoDB shutdown failed.\n');
        process.exitCode = 1;
      });
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch(err => {
  const name = err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(err.name) ? err.name : 'Error';
  if (err instanceof MongoConfigurationError || err instanceof MongoInfrastructureError) {
    console.error('[Prisha Production] Fatal startup error:', name, err.message);
  } else {
    console.error('[Prisha Production] Fatal startup error:', name);
  }
  process.exit(1);
});
