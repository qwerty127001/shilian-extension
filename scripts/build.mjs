import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild, context as esbuildContext } from 'esbuild';
import { build as viteBuild } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const watch = process.argv.includes('--watch');

const workerOptions = [
  {
    entryPoints: [resolve(root, 'src/background.ts')],
    outfile: resolve(dist, 'background.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome116'],
    sourcemap: false,
    minify: false,
    legalComments: 'none',
    logLevel: 'warning',
  },
  {
    entryPoints: [resolve(root, 'src/scanner.ts')],
    outfile: resolve(dist, 'scanner.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome116'],
    sourcemap: false,
    minify: false,
    legalComments: 'none',
    logLevel: 'warning',
  },
];

async function buildWorkers() {
  await mkdir(dist, { recursive: true });
  await Promise.all(workerOptions.map((options) => esbuild(options)));
}

async function runVite() {
  await viteBuild({
    root,
    configFile: resolve(root, 'vite.config.ts'),
    logLevel: 'warn',
  });
}

async function fullBuild() {
  await rm(dist, { recursive: true, force: true });
  await runVite();
  await buildWorkers();

  const required = [
    'manifest.json',
    'background.js',
    'scanner.js',
    'app.html',
    'popup.html',
    'icons/icon16.png',
    'icons/icon32.png',
    'icons/icon48.png',
    'icons/icon128.png',
  ];
  const missing = required.filter((file) => !existsSync(resolve(dist, file)));
  if (missing.length) {
    throw new Error(`构建产物缺失: ${missing.join(', ')}`);
  }

  const manifest = JSON.parse(await readFile(resolve(dist, 'manifest.json'), 'utf8'));
  const sizes = await Promise.all(
    ['background.js', 'scanner.js'].map(async (file) => {
      const info = await stat(resolve(dist, file));
      return `${file} ${(info.size / 1024).toFixed(1)} KB`;
    }),
  );
  console.log(`\n✓ ${manifest.name} v${manifest.version} 构建完成`);
  console.log(`  dist: ${dist}`);
  console.log(`  ${sizes.join(' · ')}`);
}

async function watchMode() {
  // Start from a clean, complete build so dist is immediately loadable in Chrome.
  await fullBuild();

  const contexts = await Promise.all(workerOptions.map((options) => esbuildContext(options)));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  console.log('  watching background.ts / scanner.ts …');

  // Vite's build watcher without emptyOutDir (set through SHILIAN_WATCH).
  const viteCli = resolve(root, 'node_modules/vite/bin/vite.js');
  const child = spawn(process.execPath, [viteCli, 'build', '--watch'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, SHILIAN_WATCH: '1' },
  });

  const stop = async () => {
    child.kill();
    await Promise.all(contexts.map((ctx) => ctx.dispose()));
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

try {
  if (watch) {
    await watchMode();
  } else {
    await fullBuild();
  }
} catch (error) {
  console.error('\n构建失败:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
