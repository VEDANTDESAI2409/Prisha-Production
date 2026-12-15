import fs from 'node:fs';
import path from 'node:path';

export interface LoadProjectEnvOptions {
  backendRoot?: string;
  targetEnv?: NodeJS.ProcessEnv;
  force?: boolean;
}

export interface LoadProjectEnvResult {
  skipped: boolean;
  loadedFiles: string[];
  loadedKeys: string[];
}

function isAutomatedTestRuntime(targetEnv: NodeJS.ProcessEnv): boolean {
  return (
    targetEnv.PRISHA_SKIP_DOTENV === 'true' ||
    targetEnv.NODE_ENV === 'test' ||
    Boolean(targetEnv.NODE_TEST_CONTEXT)
  );
}

function parseDotEnvContent(content: string): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  const normalized = content.replace(/^\uFEFF/, '');

  for (const rawLine of normalized.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;

    let key = trimmed.slice(0, eqIdx).trim();
    if (key.startsWith('export ')) {
      key = key.slice('export '.length).trim();
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = trimmed.slice(eqIdx + 1).trim();
    const isQuoted =
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2);
    if (isQuoted) {
      value = value.slice(1, -1);
    }

    entries.push({ key, value });
  }

  return entries;
}

/**
 * Loads environment variables from backend/.env and repo-root/.env cleanly.
 * Explicit non-empty process/deployment variables always take precedence.
 * Empty inherited process variables (e.g. MONGODB_URI="") do not block .env values.
 */
export function loadProjectEnv(options: LoadProjectEnvOptions = {}): LoadProjectEnvResult {
  const targetEnv = options.targetEnv ?? process.env;
  if (!options.force && targetEnv === process.env && isAutomatedTestRuntime(targetEnv)) {
    return { skipped: true, loadedFiles: [], loadedKeys: [] };
  }

  const backendRoot = options.backendRoot ?? path.resolve(__dirname, '../..');
  const candidates = [
    path.join(backendRoot, '.env'),
    path.resolve(backendRoot, '..', '.env'),
  ];

  // Track keys originally present with a non-empty value so explicit env vars win,
  // while candidate priority (backend/.env > root/.env) remains deterministic.
  const preExistingNonEmpty = new Set<string>();
  for (const [key, value] of Object.entries(targetEnv)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      preExistingNonEmpty.add(key);
    }
  }

  const assignedByLoader = new Set<string>();
  const loadedFiles: string[] = [];

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const content = fs.readFileSync(envPath, 'utf8');
    loadedFiles.push(envPath);

    for (const { key, value } of parseDotEnvContent(content)) {
      if (preExistingNonEmpty.has(key) || assignedByLoader.has(key)) {
        continue;
      }
      targetEnv[key] = value;
      if (value.trim().length > 0) {
        assignedByLoader.add(key);
      }
    }
  }

  return {
    skipped: false,
    loadedFiles,
    loadedKeys: Array.from(assignedByLoader),
  };
}
