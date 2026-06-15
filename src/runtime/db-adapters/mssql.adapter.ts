import { registerAdapter, IDbAdapter } from './registry';

registerAdapter('mssql', async (cfg): Promise<IDbAdapter> => {
  const mssql = require('mssql');
  const pool = await new mssql.ConnectionPool({
    server: cfg.host, port: cfg.port, user: cfg.username, password: cfg.password,
    database: cfg.database, options: { encrypt: true, trustServerCertificate: true },
  }).connect();
  return {
    query: async (sql) => (await pool.request().query(sql)).recordset as any[],
    close: () => pool.close(),
  };
});
