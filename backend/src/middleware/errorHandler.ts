import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';

function errorProperty(err: unknown, key: string): unknown {
  if (typeof err !== 'object' || err === null) return undefined;
  return (err as Record<string, unknown>)[key];
}

function safeErrorName(err: unknown): string {
  const name = errorProperty(err, 'name');
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'Error';
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map(i => ({
        path: i.path.join('.'),
        message: i.message,
      })),
    });
  }

  if (errorProperty(err, 'code') === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'File exceeds maximum allowed size of 10 MB' });
  }

  const message = errorProperty(err, 'message');
  const parsedStatus = Number(errorProperty(err, 'statusCode') || errorProperty(err, 'status'));
  const statusCode = Number.isInteger(parsedStatus) && parsedStatus >= 400 && parsedStatus <= 599 ? parsedStatus : 500;
  if (statusCode >= 500) {
    console.error('[Prisha API Error]', safeErrorName(err));
  }
  res.status(statusCode).json({
    error: statusCode >= 500 ? 'Internal server error' : (typeof message === 'string' ? message : 'Request failed'),
  });
}
