import { registerAdapter, IDbAdapter } from './registry';

registerAdapter('mongodb', async (cfg): Promise<IDbAdapter> => {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(
    `mongodb://${encodeURIComponent(cfg.username)}:${encodeURIComponent(cfg.password)}@${cfg.host}:${cfg.port}`
  );
  await client.connect();
  const db = client.db(cfg.database);
  return {
    query: async (sql) => {
      const { collection, filter } = JSON.parse(sql);
      return db.collection(collection).find(filter || {}).toArray();
    },
    close: () => client.close(),
  };
});
