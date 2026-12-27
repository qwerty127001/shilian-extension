import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const manifestPath = resolve(dist, 'manifest.json');

if (!existsSync(manifestPath)) {
  console.error('未找到 dist/manifest.json，请先执行 npm run build');
  process.exit(1);
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const releaseDir = resolve(root, 'release');
await mkdir(releaseDir, { recursive: true });
const zipName = `shilian-extension-v${manifest.version}.zip`;
const zipPath = resolve(releaseDir, zipName);

const zip = new AdmZip();
zip.addLocalFolder(dist, '');
zip.writeZip(zipPath);

const content = await readFile(zipPath);
const sha256 = createHash('sha256').update(content).digest('hex');
const info = await stat(zipPath);
const digestPath = resolve(releaseDir, `${zipName}.sha256`);
await writeFile(digestPath, `${sha256}  ${zipName}\n`, 'utf8');

console.log(`✓ 发布包: ${zipPath}`);
console.log(`  大小: ${(info.size / 1024 / 1024).toFixed(2)} MB`);
console.log(`  SHA-256: ${sha256}`);
