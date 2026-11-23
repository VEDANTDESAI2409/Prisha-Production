export interface MongoConnectionConfig {
  uri: string;
  databaseName: string;
}

export interface MongoEnvironment {
  MONGODB_URI?: string;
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
  return { uri, databaseName };
}
