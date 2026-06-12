// src/d365/dataverse-client.ts
import { D365Config, D365RunPayload, D365RunResult, DataVerseListResult } from './contracts';
import { getD365AccessToken } from './azure-ad-auth';

const MAX_TOP = 100; // server-side cap — prevents runaway API quota usage during demo

export async function dataverseList(
  config: D365Config,
  payload: D365RunPayload
): Promise<D365RunResult> {
  const start = Date.now();
  try {
    const token = await getD365AccessToken(config);
    const params = new URLSearchParams();
    if (payload.filter) params.set('$filter', payload.filter);
    if (payload.select) params.set('$select', payload.select);
    // Always cap $top server-side regardless of what client sends
    params.set('$top', String(Math.min(payload.top ?? 10, MAX_TOP)));

    const url = `${config.resourceUrl}/api/data/v${config.apiVersion}/${payload.entity}?${params.toString()}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    });

    const durationMs = Date.now() - start;
    if (!res.ok) {
      const err = await res.text();
      return { ok: false, status: res.status, error: err, durationMs };
    }
    const data = await res.json() as DataVerseListResult;
    return { ok: true, status: res.status, data, durationMs };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}

export async function dataverseCreate(
  config: D365Config,
  entity: string,
  body: Record<string, unknown>
): Promise<D365RunResult> {
  const start = Date.now();
  try {
    const token = await getD365AccessToken(config);
    const url = `${config.resourceUrl}/api/data/v${config.apiVersion}/${entity}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Prefer: 'return=representation',
      },
      body: JSON.stringify(body),
    });
    const durationMs = Date.now() - start;
    if (!res.ok) {
      const err = await res.text();
      return { ok: false, status: res.status, error: err, durationMs };
    }
    // DataVerse POST with return=representation returns a single entity object, not { value: [] }
    const data = await res.json() as Record<string, unknown>;
    return { ok: true, status: res.status, data, durationMs };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}

export async function dataverseUpdate(
  config: D365Config,
  entity: string,
  guid: string,
  body: Record<string, unknown>
): Promise<D365RunResult> {
  const start = Date.now();
  try {
    const token = await getD365AccessToken(config);
    const url = `${config.resourceUrl}/api/data/v${config.apiVersion}/${entity}(${guid})`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify(body),
    });
    const durationMs = Date.now() - start;
    if (!res.ok) {
      const err = await res.text();
      return { ok: false, status: res.status, error: err, durationMs };
    }
    // PATCH returns 204 No Content on success
    return { ok: true, status: res.status, durationMs };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
