import './db-adapters/index';
import { getAdapter, IDbAdapter } from './db-adapters/registry';
import type { DbConnection } from '../data/types';

type PoolEntry = IDbAdapter & { allowWrites: boolean };
const pools = new Map<string, PoolEntry>();

export function isReadOnlyStatement(sql: string): boolean {
  return /^\s*(select|with|show|describe|explain)\b/i.test(sql);
}

function connectionsFromEnv(): Record<string, DbConnection & { password: string }> {
  const raw = process.env.SCRIPTOR_DB_CONNECTIONS;
  if (!raw) return {};
  const arr = JSON.parse(raw) as Array<DbConnection & { password: string }>;
  return Object.fromEntries(arr.map(c => [c.name, c]));
}

async function getPool(name: string): Promise<PoolEntry> {
  if (pools.has(name)) return pools.get(name)!;
  const conns = connectionsFromEnv();
  const c = conns[name];
  if (!c) throw new Error(`DB connection '${name}' not found. Ensure SCRIPTOR_DB_CONNECTIONS is set by the test runner.`);
  const factory = getAdapter(c.type);
  const adapter = await factory({ host: c.host, port: c.port, database: c.database, username: c.username, password: c.password });
  const entry: PoolEntry = Object.assign(adapter, { allowWrites: c.allowWrites });
  pools.set(name, entry);
  return entry;
}

export async function dbQuery(name: string, sql: string, params?: any[]): Promise<any[]> {
  const pool = await getPool(name);
  const isMongoParseable = sql.trim().startsWith('{');
  if (!isMongoParseable && !pool.allowWrites && !isReadOnlyStatement(sql))
    throw new Error(`DB connection '${name}' is read-only. Enable "Allow writes" to run non-SELECT statements.`);
  return pool.query(sql, params);
}

export async function pingDbConnection(conn: DbConnection & { password?: string }): Promise<void> {
  const { dbDecryptPassword } = require('../ui/helpers/db-crypto');
  const password = conn.passwordEnc ? dbDecryptPassword(conn.passwordEnc) : ((conn as any).password || '');
  const factory = getAdapter(conn.type);
  const adapter = await factory({ host: conn.host, port: conn.port, database: conn.database, username: conn.username, password });
  try {
    if (conn.type === 'mongodb') {
      await adapter.query(JSON.stringify({ collection: '__ping__', filter: {} })).catch(() => []);
    } else {
      await adapter.query('SELECT 1');
    }
  } finally {
    await adapter.close();
  }
}

export async function closeAllDb(): Promise<void> {
  for (const p of pools.values()) {
    try { await p.close(); } catch { /* ignore */ }
  }
  pools.clear();
}
