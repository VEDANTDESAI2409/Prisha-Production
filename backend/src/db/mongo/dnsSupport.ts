import { execFile } from 'node:child_process';
import dns from 'node:dns';
import net from 'node:net';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface DnsSrvRecordLike {
  name: string;
  port: number;
}

export interface EnsureSrvDnsDependencies {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  getServers?: () => string[];
  setServers?: (servers: string[]) => void;
  probeSrv?: (srvName: string, servers?: string[]) => Promise<DnsSrvRecordLike[]>;
  discoverOsDnsServers?: () => Promise<string[]>;
}

export interface EnsureSrvDnsResult {
  checked: boolean;
  adjusted: boolean;
  reason: 'not_srv' | 'already_reachable' | 'explicit_override' | 'os_dns_fallback' | 'public_dns_fallback' | 'unresolved';
  appliedServers?: string[];
}

const DEFAULT_FALLBACK_DNS_SERVERS = ['1.1.1.1', '8.8.8.8'];
const DNS_PROBE_TIMEOUT_MS = 2500;
let inFlightEnsureSrvDns: Promise<EnsureSrvDnsResult> | null = null;

function isLoopbackOrLinkLocalDns(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized) return true;
  if (normalized === '127.0.0.1' || normalized === '::1') return true;
  if (normalized.startsWith('127.') || normalized.startsWith('fec0:') || normalized.startsWith('fe80:')) return true;
  return false;
}

export function parseValidDnsServerList(raw: string | undefined): string[] {
  if (!raw) return [];
  const valid: string[] = [];
  for (const part of raw.split(',')) {
    const candidate = part.trim();
    if (candidate && net.isIP(candidate) !== 0 && !valid.includes(candidate)) {
      valid.push(candidate);
    }
  }
  return valid;
}

async function defaultProbeSrv(srvName: string, servers?: string[]): Promise<DnsSrvRecordLike[]> {
  const resolver = new dns.promises.Resolver({ timeout: DNS_PROBE_TIMEOUT_MS, tries: 1 });
  if (servers) {
    resolver.setServers(servers);
  } else {
    const current = dns.getServers();
    if (current.length > 0) resolver.setServers(current);
  }
  return resolver.resolveSrv(srvName);
}

async function defaultDiscoverWindowsDnsServers(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-DnsClientServerAddress -AddressFamily IPv4 | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique',
      ],
      { timeout: 3000, windowsHide: true }
    );
    return stdout
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(ip => net.isIP(ip) !== 0 && !isLoopbackOrLinkLocalDns(ip));
  } catch {
    return [];
  }
}

/**
 * Node.js on Windows can initialize c-ares with loopback-only DNS (e.g. 127.0.0.1),
 * which causes mongodb+srv:// SRV/TXT queries to fail with querySrv ECONNREFUSED
 * even while OS DNS resolution is healthy.
 * When SRV resolution fails under loopback-only or unreachable Node DNS servers,
 * verify and apply reachable OS interface DNS (or public DNS fallback).
 */
export async function ensureSrvDnsServers(
  uri: string,
  deps: EnsureSrvDnsDependencies = {}
): Promise<EnsureSrvDnsResult> {
  const hasCustomDeps = Object.keys(deps).length > 0;
  if (!hasCustomDeps && inFlightEnsureSrvDns) {
    return inFlightEnsureSrvDns;
  }

  const run = async (): Promise<EnsureSrvDnsResult> => {
    if (!/^mongodb\+srv:\/\//i.test(uri.trim())) {
      return { checked: false, adjusted: false, reason: 'not_srv' };
    }

    let hostname = '';
    try {
      hostname = new URL(uri).hostname;
    } catch {
      return { checked: false, adjusted: false, reason: 'unresolved' };
    }
    if (!hostname) {
      return { checked: false, adjusted: false, reason: 'unresolved' };
    }

    const sourceEnv = deps.env ?? process.env;
    const setServers = deps.setServers ?? (servers => dns.setServers(servers));
    const getServers = deps.getServers ?? (() => dns.getServers());
    const probeSrv = deps.probeSrv ?? defaultProbeSrv;
    const discoverOsDnsServers = deps.discoverOsDnsServers ?? defaultDiscoverWindowsDnsServers;
    const platform = deps.platform ?? process.platform;

    const explicitServers = parseValidDnsServerList(sourceEnv.MONGODB_DNS_SERVERS);
    if (explicitServers.length > 0) {
      setServers(explicitServers);
      return {
        checked: true,
        adjusted: true,
        reason: 'explicit_override',
        appliedServers: explicitServers,
      };
    }

    const srvName = `_mongodb._tcp.${hostname}`;
    try {
      const records = await probeSrv(srvName);
      if (records.length > 0) {
        return { checked: true, adjusted: false, reason: 'already_reachable' };
      }
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
      const currentServers = getServers();
      const onlyLoopback = currentServers.length > 0 && currentServers.every(isLoopbackOrLinkLocalDns);
      const shouldRecover = onlyLoopback || code === 'ECONNREFUSED' || code === 'ETIMEOUT';
      if (!shouldRecover) {
        return { checked: true, adjusted: false, reason: 'unresolved' };
      }
    }

    if (platform === 'win32') {
      const osServers = await discoverOsDnsServers();
      if (osServers.length > 0) {
        try {
          const records = await probeSrv(srvName, osServers);
          if (records.length > 0) {
            setServers(osServers);
            return {
              checked: true,
              adjusted: true,
              reason: 'os_dns_fallback',
              appliedServers: osServers,
            };
          }
        } catch {
          // Fall through to public DNS fallback check below
        }
      }
    }

    try {
      const records = await probeSrv(srvName, DEFAULT_FALLBACK_DNS_SERVERS);
      if (records.length > 0) {
        setServers(DEFAULT_FALLBACK_DNS_SERVERS);
        return {
          checked: true,
          adjusted: true,
          reason: 'public_dns_fallback',
          appliedServers: DEFAULT_FALLBACK_DNS_SERVERS,
        };
      }
    } catch {
      // Let the MongoDB driver / error classifier report the underlying failure cleanly.
    }

    return { checked: true, adjusted: false, reason: 'unresolved' };
  };

  if (hasCustomDeps) {
    return run();
  }

  inFlightEnsureSrvDns = run().finally(() => {
    inFlightEnsureSrvDns = null;
  });
  return inFlightEnsureSrvDns;
}
