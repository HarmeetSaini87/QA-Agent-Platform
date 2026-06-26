import { describe, it, expect } from 'vitest';
import { isValidKeyword, keywordNeedsValue } from '../keywordRegistry';

describe('keywordRegistry', () => {
  it('accepts a known keyword from keywords.json', () => {
    expect(isValidKeyword('GOTO')).toBe(true);
    expect(isValidKeyword('CLICK')).toBe(true);
  });
  it('rejects an unknown keyword', () => {
    expect(isValidKeyword('NOPE_NOT_A_KEYWORD')).toBe(false);
  });
  it('is case/space tolerant', () => {
    expect(isValidKeyword('  goto ')).toBe(true);
  });
  it('reports value requirement', () => {
    expect(keywordNeedsValue('GOTO')).toBe(true);  // GOTO needsValue:true in keywords.json
  });
});
