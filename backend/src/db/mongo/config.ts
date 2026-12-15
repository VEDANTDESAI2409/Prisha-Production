export interface MongoConnectionConfig {
  uri: string;
  databaseName: string;
}

export interface MongoEnvironment {
  MONGODB_URI?: string;
  MONGODB_DB_NAME?: string;
}

export class MongoConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MongoConfigurationError';
  }
}

export function resolveMongoConfig(
  source: MongoEnvironment = process.env
): MongoConnectionConfig {
  const uri = source.MONGODB_URI?.trim();

  if (!uri) {
    throw new MongoConfigurationError(
      'MongoDB is not configured. Set MONGODB_URI in the local environment file.'
    );
  }

  if (!/^mongodb(?:\+srv)?:\/\//i.test(uri)) {
    throw new MongoConfigurationError(
      'MONGODB_URI must use the mongodb:// or mongodb+srv:// scheme.'
    );
  }

  let databaseName = 'prisha_production';
  try {
    const pathname = new URL(uri).pathname.replace(/^\/+|\/+$/g, '');
    if (pathname) databaseName = decodeURIComponent(pathname);
  } catch {
    throw new MongoConfigurationError('MONGODB_URI is not a valid MongoDB connection string.');
  }
  const explicitDbName = source.MONGODB_DB_NAME?.trim();
  if (explicitDbName) {
    if (/[/\\. "$*<>:|?]/.test(explicitDbName)) {
      throw new MongoConfigurationError('MONGODB_DB_NAME contains invalid characters.');
    }
    databaseName = explicitDbName;
  }
  return { uri, databaseName };
}
