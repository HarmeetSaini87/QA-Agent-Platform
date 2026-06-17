import * as fs from 'fs';
import * as path from 'path';

export interface DbStepEntry {
  stepOrder: number;
  keyword: 'DB QUERY' | 'DB ASSERT';
  connName: string;
  sql: string;
  rowCount: number;
  resultPreview: string;
  storedAs?: string;
  storedValue?: string;
  assertExpr?: string;
  assertActual?: string;
  status: 'pass' | 'fail';
  error?: string;
  durationMs: number;
}

// Returns a logger function bound to the run sidecar file.
// The generated spec calls this after each DB step.
export function makeDbStepLogger(runId: string): (entry: DbStepEntry) => Promise<void> {
  const sidecarPath = path.resolve('test-results', `db-steps-${runId}.json`);
  const entries: DbStepEntry[] = [];
  return async function logDbStep(entry: DbStepEntry): Promise<void> {
    entries.push(entry);
    try {
      fs.mkdirSync(path.dirname(sidecarPath), { recursive: true });
      fs.writeFileSync(sidecarPath, JSON.stringify(entries, null, 2), 'utf8');
    } catch { /* ignore — best-effort */ }
  };
}
