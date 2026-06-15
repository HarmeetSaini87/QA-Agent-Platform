/**
 * db-connections.routes.ts
 * CRUD + ping routes for Database Connections.
 * Password is AES-256-GCM encrypted at rest; passwordEnc is NEVER returned
 * to the client — we return `hasPasswordSet: boolean` instead (mirrors Jira pattern).
 */

import { Express, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { requireAuth, requireEditor } from '../../auth/middleware';
import { logAudit } from '../../auth/audit';
import { dbEncryptPassword } from '../helpers/db-crypto';
import { listDbConnections, getDbConnection, saveDbConnection, deleteDbConnection } from '../../data/db-connection-store';
import { DbConnection } from '../../data/types';
import { pingDbConnection } from '../../runtime/dbClient';
import { listAdapters } from '../../runtime/db-adapters/registry';

const DEFAULT_PORTS: Record<string, number> = {
  mysql:      3306,
  postgresql: 5432,
  mssql:      1433,
  mongodb:    27017,
};

// Strip passwordEnc — never return it to the client
const strip = (c: DbConnection) => {
  const { passwordEnc, ...rest } = c;
  return { ...rest, hasPasswordSet: !!passwordEnc };
};

export function registerDbConnectionRoutes(app: Express): void {

  // List registered adapter engine names (for the UI type dropdown)
  app.get('/api/db-connections/adapters', requireAuth, (_req: Request, res: Response) => {
    res.json(listAdapters());
  });

  // List connections (project-scoped)
  app.get('/api/db-connections', requireAuth, (req: Request, res: Response) => {
    const projectId = String(req.query.projectId || '') || undefined;
    res.json(listDbConnections(projectId).map(strip));
  });

  // Create
  app.post('/api/db-connections', requireAuth, requireEditor, (req: Request, res: Response) => {
    const b = req.body || {};
    if (!b.projectId || !b.name || !b.type || !b.host || !b.database || !b.username) {
      res.status(400).json({ error: 'Missing required fields: projectId, name, type, host, database, username' });
      return;
    }
    const conn: DbConnection = {
      id:          uuidv4(),
      projectId:   b.projectId,
      name:        b.name,
      type:        b.type,
      host:        b.host,
      port:        Number(b.port) || DEFAULT_PORTS[b.type] || 5432,
      database:    b.database,
      username:    b.username,
      passwordEnc: b.password ? dbEncryptPassword(String(b.password)) : '',
      allowWrites: !!b.allowWrites,
      createdAt:   new Date().toISOString(),
      createdBy:   req.session?.username ?? undefined,
    };
    saveDbConnection(conn);
    logAudit({
      userId:       req.session?.userId  ?? null,
      username:     req.session?.username ?? null,
      action:       'CREATE_DB_CONNECTION',
      resourceType: 'db-connection',
      resourceId:   conn.id,
      details:      `${conn.type} ${conn.name}`,
      ip:           req.ip ?? null,
    });
    res.json({ success: true, id: conn.id });
  });

  // Update
  app.put('/api/db-connections/:id', requireAuth, requireEditor, (req: Request, res: Response) => {
    const existing = getDbConnection(req.params.id);
    if (!existing) { res.status(404).json({ error: 'Not found' }); return; }
    const b = req.body || {};
    const conn: DbConnection = {
      ...existing,
      name:        b.name        ?? existing.name,
      type:        b.type        ?? existing.type,
      host:        b.host        ?? existing.host,
      port:        Number(b.port) || existing.port,
      database:    b.database    ?? existing.database,
      username:    b.username    ?? existing.username,
      allowWrites: b.allowWrites ?? existing.allowWrites,
      // blank password = keep existing (mirrors Jira token preserve pattern)
      passwordEnc: b.password ? dbEncryptPassword(String(b.password)) : existing.passwordEnc,
    };
    saveDbConnection(conn);
    logAudit({
      userId:       req.session?.userId  ?? null,
      username:     req.session?.username ?? null,
      action:       'UPDATE_DB_CONNECTION',
      resourceType: 'db-connection',
      resourceId:   conn.id,
      details:      null,
      ip:           req.ip ?? null,
    });
    res.json({ success: true });
  });

  // Delete
  app.delete('/api/db-connections/:id', requireAuth, requireEditor, (req: Request, res: Response) => {
    deleteDbConnection(req.params.id);
    logAudit({
      userId:       req.session?.userId  ?? null,
      username:     req.session?.username ?? null,
      action:       'DELETE_DB_CONNECTION',
      resourceType: 'db-connection',
      resourceId:   req.params.id,
      details:      null,
      ip:           req.ip ?? null,
    });
    res.json({ success: true });
  });

  // Ping / test connection
  app.post('/api/db-connections/:id/ping', requireAuth, async (req: Request, res: Response) => {
    const conn = getDbConnection(req.params.id);
    if (!conn) { res.status(404).json({ error: 'Not found' }); return; }
    try {
      await pingDbConnection(conn);
      res.json({ ok: true });
    } catch (e: any) {
      res.json({ ok: false, error: String(e?.message || e) });
    }
  });
}
