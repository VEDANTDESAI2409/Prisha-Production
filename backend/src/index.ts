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

  const shutdown = () => {
    server.close(() => { void closeMongoServices().finally(() => process.exit(0)); });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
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
