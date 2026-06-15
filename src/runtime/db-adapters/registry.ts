export interface IDbAdapter {
  query(sql: string, params?: any[]): Promise<any[]>;
  close(): Promise<void>;
}

export type DbAdapterFactory = (config: {
  host: string; port: number; database: string;
  username: string; password: string; [key: string]: any;
}) => Promise<IDbAdapter>;

const registry = new Map<string, DbAdapterFactory>();

export function registerAdapter(type: string, factory: DbAdapterFactory): void {
  registry.set(type, factory);
}

export function getAdapter(type: string): DbAdapterFactory {
  const factory = registry.get(type);
  if (!factory) throw new Error(`No adapter registered for engine '${type}'. Register it with registerAdapter().`);
  return factory;
}

export function listAdapters(): string[] {
  return Array.from(registry.keys());
}
