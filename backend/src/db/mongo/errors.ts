export type MongoRepositoryErrorKind = 'duplicate' | 'validation' | 'operation';

export class MongoInfrastructureError extends Error {
  constructor(
    message: string,
    readonly kind: MongoRepositoryErrorKind = 'operation'
  ) {
    super(message);
    this.name = 'MongoInfrastructureError';
  }
}

export function normalizeMongoError(error: unknown): MongoInfrastructureError {
  if (error instanceof MongoInfrastructureError) return error;

  if (error && typeof error === 'object' && 'code' in error) {
    const code = error.code;
    if (code === 11000) {
      return new MongoInfrastructureError('Duplicate record detected.', 'duplicate');
    }
    if (code === 121) {
      return new MongoInfrastructureError('Record validation failed.', 'validation');
    }
  }

  return new MongoInfrastructureError('MongoDB operation failed.');
}
