#!/usr/bin/env node
/**
 * obfuscate-dist.js — Hardens compiled output before packaging for customers.
 *
 * Walks a built `dist/` tree and obfuscates every *.js file IN PLACE using
 * javascript-obfuscator with a Node.js-SAFE configuration.
 *
 * Usage:
 *   node scripts/obfuscate-dist.js [--src <dir>] [--out <dir>] [--verbose]
 *
 *   --src   Source dist directory to read (default: dist)
 *   --out   Output directory (default: same as --src, i.e. in-place)
 *   --verbose  Log every file
 *
 * WHY these settings are SAFE for server code (do not "harden" them further
 * without re-testing the whole server boot — maximal settings break Node):
 *   - renameGlobals:false      → never rename top-level/global identifiers.
 *                                Renaming them breaks module.exports/require wiring.
 *   - renameProperties:false   → (default) never rename object properties.
 *                                Renaming would break Express, JSON API response
 *                                keys, data/*.json field names, and req/res props.
 *   - reservedStrings          → never encode require() target literals or
 *                                env-var names that are matched as strings.
 *   - controlFlowFlattening 0.5 / deadCodeInjection 0.2 → balanced: real
 *                                protection without the perf + size blowup that
 *                                threshold 1.0 causes on a 566-file tree.
 *   - target:'node'            → emit Node-compatible output (no browser globals).
 */

'use strict';

const fs = require('fs');
const path = require('path');
let JavaScriptObfuscator;
try {
  JavaScriptObfuscator = require('javascript-obfuscator');
} catch (e) {
  console.error('[obfuscate] javascript-obfuscator not installed. Run: npm install --save-dev javascript-obfuscator');
  process.exit(1);
}

// ── Parse args ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function argVal(flag, def) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
}
const SRC_DIR = path.resolve(argVal('--src', 'dist'));
const OUT_DIR = path.resolve(argVal('--out', SRC_DIR));
const VERBOSE = args.includes('--verbose');

if (!fs.existsSync(SRC_DIR)) {
  console.error(`[obfuscate] Source dir not found: ${SRC_DIR}. Run "npm run build" first.`);
  process.exit(1);
}

// ── Node-SAFE obfuscation options ───────────────────────────────────────────────
const OBFUSCATOR_OPTIONS = {
  compact: true,
  target: 'node',
  identifierNamesGenerator: 'hexadecimal',

  // SAFE invariants — do NOT enable these for Node server code:
  renameGlobals: false,
  renameProperties: false,

  // String protection
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.75,
  splitStrings: true,
  splitStringsChunkLength: 8,

  // Control-flow + dead code — balanced thresholds
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.5,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.2,

  // Tamper resistance
  selfDefending: true,
  debugProtection: false, // true can hang under some monitors/RDP; keep false

  // Never break logging or console-based diagnostics on the customer box
  disableConsoleOutput: false,

  // Protect literals that must stay resolvable. require() targets are kept
  // automatically, but we also guard env-var names matched as strings.
  reservedStrings: [
    'QA_SECRET_KEY', 'SESSION_SECRET', 'PLAYWRIGHT_BROWSERS_PATH',
    '__esModule',
  ],
  // Never touch sourcemap comments (we strip .map separately)
  sourceMap: false,
};

// ── Walk + obfuscate ────────────────────────────────────────────────────────────
let total = 0;
let done = 0;
let skipped = 0;
let failed = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walk(full);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.js.map') || entry.name.endsWith('.d.ts') || entry.name.endsWith('.d.ts.map')) {
        // Strip source maps + declarations from the shipped tree (they de-obfuscate).
        const rel = path.relative(SRC_DIR, full);
        const outPath = path.join(OUT_DIR, rel);
        // If out === src, just delete; if different, don't copy them over.
        if (OUT_DIR === SRC_DIR) {
          try { fs.unlinkSync(full); skipped++; } catch (_) {}
        } else {
          skipped++;
        }
        continue;
      }
      if (!entry.name.endsWith('.js')) {
        // Non-JS assets (json, html, css) copy through untouched when out!=src
        if (OUT_DIR !== SRC_DIR) {
          const rel = path.relative(SRC_DIR, full);
          const outPath = path.join(OUT_DIR, rel);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.copyFileSync(full, outPath);
        }
        continue;
      }
      total++;
      const rel = path.relative(SRC_DIR, full);
      const outPath = path.join(OUT_DIR, rel);
      try {
        const code = fs.readFileSync(full, 'utf8');
        const result = JavaScriptObfuscator.obfuscate(code, OBFUSCATOR_OPTIONS).getObfuscatedCode();
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, result, 'utf8');
        done++;
        if (VERBOSE) console.log(`  [ok] ${rel}`);
      } catch (err) {
        failed.push({ rel, msg: err.message });
        console.error(`  [FAIL] ${rel}: ${err.message}`);
      }
    }
  }
}

console.log(`[obfuscate] src=${SRC_DIR}`);
console.log(`[obfuscate] out=${OUT_DIR}`);
const t0 = Date.now();
walk(SRC_DIR);
const secs = ((Date.now() - t0) / 1000).toFixed(1);

console.log(`\n[obfuscate] Done in ${secs}s — obfuscated ${done}/${total} JS files, stripped ${skipped} map/decl files.`);
if (failed.length) {
  console.error(`[obfuscate] ${failed.length} FILE(S) FAILED — DO NOT SHIP THIS BUILD:`);
  failed.forEach(f => console.error(`   - ${f.rel}: ${f.msg}`));
  process.exit(2);
}
