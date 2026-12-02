/**
 * playwrightConfigGuard.test.ts
 *
 * Guardrail test: prevents anyone from accidentally enabling parallel execution.
 *
 * Background (2026-05-04 regression, re-introduced 2026-06-01 via promote.js):
 *   fullyParallel: true + workers > 1 causes artifact directories to be created
 *   out of order, breaking video/trace attachment in attachVideoAndTrace().
 *   This test will FAIL the unit test suite if parallelism settings are changed.
 *
 * If you genuinely need to change these settings, you must:
 *   1. Update attachVideoAndTrace() to match by directory name instead of positional index
 *   2. Update this test to allow the new values
 *   3. Get explicit approval from the project owner
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

describe('playwright.config.ts — parallelism guardrail', () => {
  const configPath = path.resolve(__dirname, '../../../playwright.config.ts');
  const configContent = fs.readFileSync(configPath, 'utf-8');

  it('fullyParallel must be false', () => {
    // fullyParallel: true causes tests to run out of order across workers,
    // breaking positional video/trace assignment in run-spawner.ts
    const match = configContent.match(/fullyParallel\s*:\s*(true|false)/);
    expect(match).not.toBeNull();
    expect(match![1]).toBe('false');
  });

  it('local workers must be 1 (sequential)', () => {
    // workers > 1 locally causes artifact dirs to be created in non-deterministic order
    // The pattern matches: workers: isCI ? N : M  — we check M (local value) is 1
    const match = configContent.match(/workers\s*:\s*isCI\s*\?\s*\d+\s*:\s*(\w+)/);
    expect(match).not.toBeNull();
    expect(match![1]).toBe('1');
  });

  it('run-spawner must include --workers=1 in spawn args', () => {
    const spawnerPath = path.resolve(__dirname, '../../ui/helpers/run-spawner.ts');
    const spawnerContent = fs.readFileSync(spawnerPath, 'utf-8');
    expect(spawnerContent).toContain("'--workers=1'");
  });
});
