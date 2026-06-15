import { test } from 'node:test';
import assert from 'node:assert/strict';

// Importing index triggers all 4 adapter self-registrations
import '../../src/runtime/db-adapters/index';
import { getAdapter, listAdapters } from '../../src/runtime/db-adapters/registry';
import { isReadOnlyStatement } from '../../src/runtime/dbClient';

test('all 4 built-in adapters registered', () => {
  const names = listAdapters();
  assert.ok(names.includes('mysql'), 'mysql missing');
  assert.ok(names.includes('postgresql'), 'postgresql missing');
  assert.ok(names.includes('mssql'), 'mssql missing');
  assert.ok(names.includes('mongodb'), 'mongodb missing');
});

test('getAdapter returns a factory for each built-in', () => {
  for (const name of ['mysql', 'postgresql', 'mssql', 'mongodb']) {
    const factory = getAdapter(name);
    assert.equal(typeof factory, 'function', `${name} factory should be a function`);
  }
});

test('getAdapter throws for unknown engine', () => {
  assert.throws(() => getAdapter('oracle'), /No adapter registered/);
});

test('classifies read-only SQL', () => {
  assert.equal(isReadOnlyStatement('select otp from t'), true);
  assert.equal(isReadOnlyStatement('  SELECT 1'), true);
  assert.equal(isReadOnlyStatement('WITH cte AS (SELECT 1) SELECT * FROM cte'), true);
  assert.equal(isReadOnlyStatement('DELETE FROM t'), false);
  assert.equal(isReadOnlyStatement('update t set a=1'), false);
  assert.equal(isReadOnlyStatement('insert into t values(1)'), false);
});
