#!/usr/bin/env node
// k6 Script Bundler - Bundles scripts with dependencies for ConfigMap deployment
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const SCRIPTS_DIR = __dirname;
const DIST_DIR = path.join(SCRIPTS_DIR, 'dist');

// Script endpoints to bundle
const ENDPOINTS = [
  { service: 'auth', endpoint: 'me' },
  { service: 'auth', endpoint: 'loadtest-signup' },
  { service: 'auth', endpoint: 'loadtest-login' },
  { service: 'queue', endpoint: 'enter' },
  { service: 'queue', endpoint: 'status' },
  { service: 'queue', endpoint: 'flow' },
  { service: 'seat', endpoint: 'booking-options-off' },
  { service: 'seat', endpoint: 'seat-groups' },
  { service: 'seat', endpoint: 'section-blocks' },
  { service: 'seat', endpoint: 'blocks' },
  { service: 'seat', endpoint: 'seat-holds' },
  { service: 'seat', endpoint: 'flow' },
  { service: 'recommendation', endpoint: 'seat-entry' },
  { service: 'recommendation', endpoint: 'blocks' },
  { service: 'recommendation', endpoint: 'assign' },
  { service: 'recommendation', endpoint: 'flow' },
  { service: 'order', endpoint: 'sheet' },
  { service: 'order', endpoint: 'create' },
  { service: 'order', endpoint: 'payment' },
  { service: 'order', endpoint: 'flow' },
];

// k6 built-in modules that should be marked as external
const K6_EXTERNALS = [
  'k6',
  'k6/http',
  'k6/data',
  'k6/metrics',
  'k6/execution',
];

async function buildScript(service, endpoint) {
  const inputFile = path.join(SCRIPTS_DIR, service, `${endpoint}.js`);
  const outputDir = path.join(DIST_DIR, service);
  const outputFile = path.join(outputDir, `${endpoint}.js`);

  // Check if input file exists
  if (!fs.existsSync(inputFile)) {
    console.log(`  [SKIP] ${service}/${endpoint}.js (not found)`);
    return false;
  }

  // Create output directory
  fs.mkdirSync(outputDir, { recursive: true });

  try {
    await esbuild.build({
      entryPoints: [inputFile],
      outfile: outputFile,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2020',
      external: K6_EXTERNALS,
      minify: false, // Keep readable for debugging
      sourcemap: false,
      banner: {
        js: `// Bundled k6 script: ${service}/${endpoint}\n// Generated: ${new Date().toISOString()}\n`,
      },
    });
    console.log(`  [OK] ${service}/${endpoint}.js`);
    return true;
  } catch (error) {
    console.error(`  [FAIL] ${service}/${endpoint}.js:`, error.message);
    return false;
  }
}

async function main() {
  console.log('Building k6 scripts...\n');

  // Clean dist directory
  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true });
  }
  fs.mkdirSync(DIST_DIR, { recursive: true });

  let success = 0;
  let failed = 0;
  let skipped = 0;

  for (const { service, endpoint } of ENDPOINTS) {
    const result = await buildScript(service, endpoint);
    if (result === true) success++;
    else if (result === false) skipped++;
    else failed++;
  }

  console.log(`\nDone: ${success} built, ${skipped} skipped, ${failed} failed`);
  console.log(`Output: ${DIST_DIR}`);

  process.exit(failed > 0 ? 1 : 0);
}

main();
