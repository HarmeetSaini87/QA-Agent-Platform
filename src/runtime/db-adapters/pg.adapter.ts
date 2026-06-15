import { registerAdapter, IDbAdapter } from './registry';

registerAdapter('postgresql', async (cfg): Promise<IDbAdapter> => {
  const { Pool } = require('pg');
  const pool = new Pool({
    host: cfg.host, port: cfg.port, user: cfg.username,
    password: cfg.password, database: cfg.database, max: 5,
  });
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    close: () => pool.end(),
  };
});
