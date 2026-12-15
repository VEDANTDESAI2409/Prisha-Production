import {
  MongoClient,
  type ClientSession,
  type Collection,
  type Db,
  type Document,
  type MongoClientOptions,
  type TransactionOptions,
} from 'mongodb';
import { resolveMongoConfig, type MongoConnectionConfig } from './config';
import { ensureSrvDnsServers } from './dnsSupport';
import { classifyMongoConnectionError, MongoInfrastructureError, normalizeMongoError } from './errors';

export type MongoSessionHandle = Pick<ClientSession, 'withTransaction' | 'endSession'>;

export interface MongoDatabaseHandle {
  command(command: Document): Promise<Document>;
  collection<T extends Document = Document>(name: string): Collection<T>;
}

export interface MongoClientHandle {
  connect(): Promise<unknown>;
  db(name: string): MongoDatabaseHandle;
  close(): Promise<void>;
  startSession(): MongoSessionHandle;
}

export type MongoClientFactory = (
  uri: string,
  options: MongoClientOptions
) => MongoClientHandle;

const defaultClientFactory: MongoClientFactory = (uri, options) =>
  new MongoClient(uri, options);

export interface MongoHealthResult {
  ok: boolean;
  latencyMs: number;
  driver: 'mongodb';
  error?: string;
}

export class MongoConnectionManager {
  private client: MongoClientHandle | undefined;
  private database: MongoDatabaseHandle | undefined;
  private databaseName: string | undefined;
  private connectionTask: Promise<MongoDatabaseHandle> | undefined;
  private configIdentity: string | undefined;

  constructor(
    private readonly clientFactory: MongoClientFactory = defaultClientFactory,
    private readonly clientOptions: MongoClientOptions = {}
  ) {}

  async connect(
    config: MongoConnectionConfig = resolveMongoConfig(),
    clientFactoryOverride?: MongoClientFactory
  ): Promise<MongoDatabaseHandle> {
    const identity = `${config.uri}\0${config.databaseName}`;

    if (this.database) {
      if (identity !== this.configIdentity) {
        throw new MongoInfrastructureError(
          'MongoDB is already connected with a different configuration.'
        );
      }
      return this.database;
    }

    if (this.connectionTask) {
      if (identity !== this.configIdentity) {
        throw new MongoInfrastructureError(
          'MongoDB is connecting with a different configuration.'
        );
      }
      return this.connectionTask;
    }

    const factory = clientFactoryOverride ?? this.clientFactory;
    if (factory === defaultClientFactory) {
      await ensureSrvDnsServers(config.uri);
    }
    const client = factory(config.uri, this.clientOptions);
    this.configIdentity = identity;
    const task = (async () => {
      try {
        await client.connect();
        const database = client.db(config.databaseName);
        this.client = client;
        this.database = database;
        this.databaseName = config.databaseName;
        return database;
      } catch (error) {
        this.configIdentity = undefined;
        try {
          await client.close();
        } catch {
          // Retain the safe connection error rather than exposing driver details.
        }
        throw classifyMongoConnectionError(error);
      }
    })();

    this.connectionTask = task;
    try {
      return await task;
    } finally {
      if (this.connectionTask === task) this.connectionTask = undefined;
    }
  }

  getDatabase(): MongoDatabaseHandle {
    if (!this.database) {
      throw new MongoInfrastructureError('MongoDB is not connected.');
    }
    return this.database;
  }

  isConnected(): boolean {
    return this.database !== undefined;
  }

  getDatabaseName(): string {
    return this.databaseName || 'prisha_production';
  }

  async close(): Promise<void> {
    if (this.connectionTask) await this.connectionTask;

    const client = this.client;
    this.client = undefined;
    this.database = undefined;
    this.databaseName = undefined;
    this.configIdentity = undefined;

    if (!client) return;
    try {
      await client.close();
    } catch {
      throw new MongoInfrastructureError('MongoDB connection close failed.');
    }
  }

  async checkHealth(): Promise<MongoHealthResult> {
    const startedAt = Date.now();
    if (!this.database) {
      return {
        ok: false,
        latencyMs: 0,
        driver: 'mongodb',
        error: 'MongoDB is not connected.',
      };
    }

    try {
      await this.database.command({ ping: 1 });
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        driver: 'mongodb',
      };
    } catch {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        driver: 'mongodb',
        error: 'MongoDB health check failed.',
      };
    }
  }

  async withTransaction<T>(
    operation: (session: ClientSession) => Promise<T>,
    options?: TransactionOptions
  ): Promise<T | undefined> {
    if (!this.client) {
      throw new MongoInfrastructureError('MongoDB is not connected.');
    }

    const session = this.client.startSession();
    try {
      const result = await session.withTransaction(
        transactionSession => operation(transactionSession),
        options
      );
      return result;
    } catch (error) {
      if (error instanceof Error && (error.name === 'MongoDomainError' || error.name === 'ZodError')) {
        throw error;
      }
      throw normalizeMongoError(error);
    } finally {
      try {
        await session.endSession();
      } catch (error) {
        throw normalizeMongoError(error);
      }
    }
  }
}

export const mongoConnection = new MongoConnectionManager();

export async function connectMongo(
  config?: MongoConnectionConfig,
  clientFactoryOverride?: MongoClientFactory
): Promise<MongoDatabaseHandle> {
  return mongoConnection.connect(config, clientFactoryOverride);
}

export async function closeMongo(): Promise<void> {
  return mongoConnection.close();
}

export async function checkMongoHealth(): Promise<MongoHealthResult> {
  return mongoConnection.checkHealth();
}

export async function withMongoTransaction<T>(
  operation: (session: ClientSession) => Promise<T>,
  options?: TransactionOptions
): Promise<T | undefined> {
  return mongoConnection.withTransaction(operation, options);
}

export type MongoDatabase = Db;
