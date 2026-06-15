import { registerAdapter, IDbAdapter } from './registry';

registerAdapter('mysql', async (cfg): Promise<IDbAdapter> => {
  const mysql = require('mysql2/promise');
  const pool = mysql.createPool({
    host: cfg.host, port: cfg.port, user: cfg.username,
    password: cfg.password, database: cfg.database, connectionLimit: 5,
  });
  return {
    query: async (sql, params) => { const [rows] = await pool.query(sql, params); return rows as any[]; },
    close: () => pool.end(),
  };
});
