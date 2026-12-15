export type MongoRepositoryErrorKind = 'duplicate' | 'validation' | 'conflict' | 'operation';

export type MongoConnectionErrorCategory =
  | 'dns_srv_refused'
  | 'dns_not_found'
  | 'network_timeout'
  | 'network_refused'
  | 'tls_error'
  | 'auth_failed'
  | 'permission_denied'
  | 'index_init'
  | 'unknown';

export class MongoInfrastructureError extends Error {
  constructor(
    message: string,
    readonly kind: MongoRepositoryErrorKind = 'operation',
    readonly category: MongoConnectionErrorCategory = 'unknown'
  ) {
    super(message);
    this.name = 'MongoInfrastructureError';
  }
}

function collectErrorSignals(error: unknown): {
  names: string[];
  codes: Array<string | number>;
  syscalls: string[];
  text: string;
} {
  const names: string[] = [];
  const codes: Array<string | number> = [];
  const syscalls: string[] = [];
  const fragments: string[] = [];
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);

    const record = current as Record<string, unknown>;
    if (typeof record.name === 'string') names.push(record.name);
    if (typeof record.code === 'string' || typeof record.code === 'number') codes.push(record.code);
    if (typeof record.codeName === 'string') codes.push(record.codeName);
    if (typeof record.syscall === 'string') syscalls.push(record.syscall);
    if (typeof record.message === 'string') fragments.push(record.message);
    if (record.cause) queue.push(record.cause);

    if (record.reason && typeof record.reason === 'object') {
      const reason = record.reason as Record<string, unknown>;
      if (typeof reason.type === 'string') fragments.push(reason.type);
      if (reason.servers instanceof Map) {
        for (const desc of reason.servers.values()) {
          if (desc && typeof desc === 'object' && 'error' in desc) {
            queue.push((desc as { error?: unknown }).error);
          }
        }
      }
    }
  }

  return { names, codes, syscalls, text: fragments.join(' ') };
}

/**
 * Classifies a MongoDB driver connection error into a sanitized, credential-free diagnostic message.
 * Never returns raw error messages, URIs, hostnames, usernames, or secrets.
 */
export function classifyMongoConnectionError(error: unknown): MongoInfrastructureError {
  if (error instanceof MongoInfrastructureError) return error;

  const { names, codes, syscalls, text } = collectErrorSignals(error);
  const codeSet = new Set(codes.map(c => String(c).toUpperCase()));
  const syscallSet = new Set(syscalls.map(s => s.toLowerCase()));
  const lowerText = text.toLowerCase();

  if (
    (syscallSet.has('querysrv') || syscallSet.has('querytxt') || /\bquerysrv\b|\bquerytxt\b/.test(lowerText)) &&
    (codeSet.has('ECONNREFUSED') || lowerText.includes('econnrefused'))
  ) {
    return new MongoInfrastructureError(
      'MongoDB SRV DNS resolution was refused by the configured DNS server.',
      'operation',
      'dns_srv_refused'
    );
  }

  if (
    codeSet.has('ENOTFOUND') ||
    codeSet.has('EAI_AGAIN') ||
    codeSet.has('ENODATA') ||
    /\benotfound\b|\beai_again\b|\benodata\b/.test(lowerText)
  ) {
    return new MongoInfrastructureError(
      'MongoDB DNS lookup failed for the configured cluster hostname.',
      'operation',
      'dns_not_found'
    );
  }

  if (
    codeSet.has('18') ||
    codeSet.has('8000') ||
    codeSet.has('AUTHENTICATIONFAILED') ||
    lowerText.includes('authentication failed') ||
    lowerText.includes('bad auth')
  ) {
    return new MongoInfrastructureError(
      'MongoDB authentication failed. Verify database credentials and URL encoding.',
      'operation',
      'auth_failed'
    );
  }

  if (codeSet.has('13') || codeSet.has('UNAUTHORIZED') || lowerText.includes('not authorized')) {
    return new MongoInfrastructureError(
      'MongoDB authorization failed. Verify database user permissions.',
      'operation',
      'permission_denied'
    );
  }

  if (
    lowerText.includes('tlsv1 alert internal error') ||
    lowerText.includes('alert internal error') ||
    lowerText.includes('alert number 80')
  ) {
    return new MongoInfrastructureError(
      'MongoDB TLS handshake was rejected by the server (on MongoDB Atlas, ensure your Render outbound IP addresses are added to Atlas Network Access).',
      'operation',
      'tls_error'
    );
  }

  if (
    codes.some(c => String(c).startsWith('ERR_TLS_') || String(c).includes('CERT') || String(c).includes('SSL')) ||
    lowerText.includes('tlsv') ||
    lowerText.includes('tls handshake') ||
    lowerText.includes('ssl') ||
    lowerText.includes('certificate')
  ) {
    return new MongoInfrastructureError(
      'MongoDB TLS handshake failed. Verify TLS configuration and system certificates.',
      'operation',
      'tls_error'
    );
  }

  if (
    names.includes('MongoServerSelectionError') ||
    names.includes('MongoNetworkTimeoutError') ||
    codeSet.has('ETIMEDOUT') ||
    lowerText.includes('timed out') ||
    lowerText.includes('server selection')
  ) {
    return new MongoInfrastructureError(
      'MongoDB connection timed out during server selection. Check network access, Atlas cluster status, and IP allowlist.',
      'operation',
      'network_timeout'
    );
  }

  if (codeSet.has('ECONNREFUSED') || lowerText.includes('econnrefused')) {
    return new MongoInfrastructureError(
      'MongoDB TCP connection was refused by the target host.',
      'operation',
      'network_refused'
    );
  }

  return new MongoInfrastructureError('MongoDB connection failed.', 'operation', 'unknown');
}

export function normalizeMongoError(error: unknown): MongoInfrastructureError {
  if (error instanceof MongoInfrastructureError) return error;

  if (error && typeof error === 'object') {
    if ('code' in error) {
      const code = error.code;
      if (code === 11000) {
        return new MongoInfrastructureError('Duplicate record detected.', 'duplicate');
      }
      if (code === 121) {
        return new MongoInfrastructureError('Record validation failed.', 'validation');
      }
      if (code === 112) {
        return new MongoInfrastructureError('Concurrent write conflict detected; please retry.', 'conflict');
      }
    }
    if ('errorLabels' in error && Array.isArray((error as { errorLabels?: unknown[] }).errorLabels)) {
      const labels = (error as { errorLabels: unknown[] }).errorLabels;
      if (labels.includes('TransientTransactionError')) {
        return new MongoInfrastructureError('Concurrent write conflict detected; please retry.', 'conflict');
      }
    }
  }

  return new MongoInfrastructureError('MongoDB operation failed.');
}
