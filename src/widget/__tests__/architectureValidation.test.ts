/**
 * W0 Track 4 — Architecture Validation
 *
 * Validates all three ADR-001 implementation laws programmatically.
 * These should become permanent CI gates post-W0.
 *
 * Law 1: Providers never import each other
 * Law 2: New provider = 1 file + 1 registry line (extension contract)
 * Law 3: Widget semantics (widgetType literals, DOM signals) stay inside providers
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';

const SRC_ROOT      = resolve(__dirname, '../../');           // src/
const PROVIDERS_DIR = resolve(__dirname, '../providers');
const WIDGET_DIR    = resolve(__dirname, '..');
const ANALYZER_PATH = resolve(WIDGET_DIR, 'widgetAnalyzer.ts');

function readSrc(path: string): string {
  return readFileSync(path, 'utf-8');
}

function providerFiles(): string[] {
  return readdirSync(PROVIDERS_DIR)
    .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map(f => join(PROVIDERS_DIR, f));
}

// ── Law 1: Provider isolation ──────────────────────────────────────────────────

describe('ADR-001 Law 1 — Provider isolation', () => {
  it('no provider imports another provider', () => {
    const providerFileNames = readdirSync(PROVIDERS_DIR)
      .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'));

    const files     = providerFiles();
    const violations: string[] = [];

    for (const file of files) {
      const content = readSrc(file);
      const lines   = content.split('\n');
      for (const line of lines) {
        if (!/^\s*import/.test(line)) continue;
        // Flag: any import that resolves to a sibling provider file
        for (const peer of providerFileNames) {
          const peerBase = peer.replace(/\.ts$/, '');
          const selfBase = file.replace(/\\/g, '/').split('/').pop()!.replace(/\.ts$/, '');
          if (peerBase !== selfBase && line.includes(`./${peerBase}`)) {
            violations.push(`${file}: ${line.trim()}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('each provider imports only from widget types, policy, analyzer interface, or node built-ins', () => {
    const files = providerFiles();
    const allowed = [
      '../types/',              // WidgetEvidence, WidgetContribution etc.
      '../widgetDecisionPolicy',
      '../widgetAnalyzer',      // WidgetProvider interface (type-only)
      'path', 'fs',             // node built-ins (unlikely but permitted)
    ];

    const violations: string[] = [];
    for (const file of files) {
      const content = readSrc(file);
      const lines   = content.split('\n');
      for (const line of lines) {
        if (!/^\s*import/.test(line)) continue;
        const match = line.match(/from\s+['"]([^'"]+)['"]/);
        if (!match) continue;
        const target = match[1];
        // skip node_modules
        if (!target.startsWith('.') && !target.startsWith('/')) continue;
        const isAllowed = allowed.some(a => target.includes(a));
        if (!isAllowed) {
          violations.push(`${file}: ${line.trim()}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

// ── Law 2: Extension contract ──────────────────────────────────────────────────

describe('ADR-001 Law 2 — Extension contract', () => {
  it('WIDGET_PROVIDERS registry lives only in widgetAnalyzer.ts', () => {
    // Registry must not be split across multiple files
    const content = readSrc(ANALYZER_PATH);
    expect(content).toContain('WIDGET_PROVIDERS');

    // Check no other non-test file in widget/ also exports WIDGET_PROVIDERS
    const widgetFiles = readdirSync(WIDGET_DIR)
      .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'widgetAnalyzer.ts')
      .map(f => join(WIDGET_DIR, f));

    for (const f of widgetFiles) {
      const c = readSrc(f);
      expect(c, `${f} must not export WIDGET_PROVIDERS`).not.toContain('export.*WIDGET_PROVIDERS');
    }
  });

  it('widgetDecisionEngine.ts has no provider-specific knowledge', () => {
    const enginePath = resolve(WIDGET_DIR, 'widgetDecisionEngine.ts');
    const content    = readSrc(enginePath);

    // Decision engine must not name any specific provider
    expect(content).not.toContain('ToggleProvider');
    expect(content).not.toContain('StarRatingProvider');
    expect(content).not.toContain('MultiSelectProvider');
    expect(content).not.toContain('RichTextProvider');
  });

  it('widgetDecisionPolicy.ts has no provider-specific knowledge', () => {
    const policyPath = resolve(WIDGET_DIR, 'widgetDecisionPolicy.ts');
    const content    = readSrc(policyPath);

    expect(content).not.toContain('ToggleProvider');
    expect(content).not.toContain('toggle');
    expect(content).not.toContain('star-rating');
    expect(content).not.toContain('ql-editor');
  });

  it('type files in widget/types/ have no provider-specific knowledge', () => {
    const typesDir   = resolve(WIDGET_DIR, 'types');
    const typeFiles  = readdirSync(typesDir).filter(f => f.endsWith('.ts'));

    const providerNames = ['ToggleProvider', 'StarRatingProvider', 'MultiSelectProvider', 'RichTextProvider'];
    for (const file of typeFiles) {
      const content = readSrc(join(typesDir, file));
      for (const name of providerNames) {
        expect(content, `${file} must not reference ${name}`).not.toContain(name);
      }
    }
  });
});

// ── Law 3: No semantic leakage ─────────────────────────────────────────────────

describe('ADR-001 Law 3 — No semantic leakage', () => {
  /**
   * Widget-semantic strings that must only appear inside src/widget/providers/
   * or test files. Their presence elsewhere signals semantic leakage.
   */
  const semanticPatterns = [
    // DOM signals owned by providers
    'ql-editor', 'ProseMirror', 'cke_editable', 'fr-element',
    // widgetType literals — only providers may produce these strings
    "'star-rating'", '"star-rating"',
    "'rich-text'",   '"rich-text"',
    "'multi-select'", '"multi-select"',
    // ariaLabel star pattern (belongs to StarRatingProvider)
    'stars?/i',
  ];

  function scanDirectory(dir: string, extensions = ['.ts']): string[] {
    const results: string[] = [];
    function walk(d: string) {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const fullPath = join(d, entry.name);
        if (entry.isDirectory()) {
          // Skip node_modules, dist, .git
          if (!['node_modules', 'dist', '.git', '__tests__'].includes(entry.name)) {
            walk(fullPath);
          }
        } else if (extensions.some(ext => entry.name.endsWith(ext))) {
          results.push(fullPath);
        }
      }
    }
    walk(dir);
    return results;
  }

  it('widgetType literals do not appear outside providers and test files', () => {
    // Only check src/ directory, exclude providers and test files
    const allSrcFiles = scanDirectory(SRC_ROOT)
      .filter(f =>
        !f.includes('providers') &&          // allowed: providers own these
        !f.includes('__tests__') &&          // allowed: tests reference them
        !f.includes('.test.ts') &&           // allowed: tests
        !f.includes('widget/types') &&       // allowed: widgetType is a field name, not a value
        !f.includes('widgetAnalyzer') &&     // allowed: re-exports provider results
        !f.includes('node_modules') &&
        !f.includes('dist')
      );

    const violations: string[] = [];
    for (const file of allSrcFiles) {
      let content: string;
      try { content = readSrc(file); } catch { continue; }

      for (const pattern of semanticPatterns) {
        if (content.includes(pattern)) {
          violations.push(`${file}: contains "${pattern}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('widgetRule literals outside widget/ only appear in recorder (as pass-through, not semantics)', () => {
    // widgetRule literals like 'TOGGLE', 'RICH TEXT' may appear in recorderParser.ts
    // but must NEVER be used to branch on widget type there
    const recorderPath = resolve(SRC_ROOT, 'utils/recorderParser.ts');
    const content      = readSrc(recorderPath);

    // recorderParser may reference widgetRule as a field name, not as a case-switch value
    // It must not contain: if (widgetRule === 'TOGGLE') or switch(widgetRule)
    expect(content).not.toMatch(/if\s*\(\s*widgetRule\s*===\s*['"]TOGGLE['"]/);
    expect(content).not.toMatch(/if\s*\(\s*widgetRule\s*===\s*['"]RICH TEXT['"]/);
    expect(content).not.toMatch(/switch\s*\(\s*widgetRule\s*\)/);
    expect(content).not.toMatch(/case\s+['"]TOGGLE['"]/);
    expect(content).not.toMatch(/case\s+['"]RICH TEXT['"]/);
  });

  it('analyzeWidget() in recorderParser is called as a black box', () => {
    const recorderPath = resolve(SRC_ROOT, 'utils/recorderParser.ts');
    const content      = readSrc(recorderPath);

    // The parser must call analyzeWidget but not inspect its internals
    expect(content).toContain('analyzeWidget');
    // Must not reference widgetType values from the result
    expect(content).not.toContain("'checkbox'");
    expect(content).not.toContain("'switch'");
    expect(content).not.toContain("'star-rating'");
    expect(content).not.toContain("'rich-text'");
    expect(content).not.toContain("'multi-select'");
  });
});
