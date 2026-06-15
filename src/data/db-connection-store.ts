/**
 * db-connection-store.ts
 * Typed store wrapper for DbConnection records.
 */

import { readAll, upsert, remove, findById } from './store';
import { DbConnection } from './types';

const DB_CONNECTIONS = 'db-connections';

export function listDbConnections(projectId?: string): DbConnection[] {
  const all = readAll<DbConnection>(DB_CONNECTIONS);
  return projectId ? all.filter(c => c.projectId === projectId) : all;
}

export function getDbConnection(id: string): DbConnection | undefined {
  return findById<DbConnection>(DB_CONNECTIONS, id);
}

export function saveDbConnection(conn: DbConnection): void {
  upsert(DB_CONNECTIONS, conn);
}

export function deleteDbConnection(id: string): void {
  remove(DB_CONNECTIONS, id);
}
