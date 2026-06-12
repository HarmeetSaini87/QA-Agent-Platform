// src/d365/azure-ad-auth.ts
import { D365Config, D365TokenCache } from './contracts';
import { decryptCredential } from '../mobile/mobile-crypto';

// In-process token cache — keyed by clientId
// Note: cache is process-scoped and lost on server restart; first request after restart pays the auth round-trip
const _cache = new Map<string, D365TokenCache>();

export async function getD365AccessToken(config: D365Config): Promise<string> {
  const cached = _cache.get(config.clientId);
  if (cached && Date.now() < cached.expiresAt - 300_000) {
    return cached.accessToken;
  }

  const clientSecret = decryptCredential(config.clientSecretEnc);
  const tokenUrl = `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`;

  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: config.clientId,
    client_secret: clientSecret,
    scope: `${config.resourceUrl}/.default`,
  });

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`D365 auth failed (${res.status}): ${body}`);
  }

  const json = await res.json() as { access_token: string; expires_in: number };
  const entry: D365TokenCache = {
    accessToken: json.access_token,
    expiresAt: Date.now() + json.expires_in * 1000,
  };
  _cache.set(config.clientId, entry);
  return entry.accessToken;
}

export function clearD365TokenCache(clientId?: string): void {
  if (clientId) _cache.delete(clientId);
  else _cache.clear();
}
