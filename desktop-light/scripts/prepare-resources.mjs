import { mkdir, copyFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const lightRoot = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(lightRoot, '..');
const desktopRoot = path.join(repoRoot, 'desktop');
const scannerScript = path.join(desktopRoot, 'scripts', 'prepare-fs.mjs');
const scannerRun = spawnSync(process.execPath, [scannerScript], { cwd: desktopRoot, stdio: 'inherit' });
if (scannerRun.status !== 0) throw new Error('Could not prepare the pinned Foxhole scanner resource');

const tauri = path.join(lightRoot, 'src-tauri');
const iconDir = path.join(tauri, 'icons');
const resourceDir = path.join(tauri, 'resources');
const fontsDir = path.join(lightRoot, 'public', 'fonts');
await Promise.all([mkdir(iconDir, { recursive: true }), mkdir(resourceDir, { recursive: true }), mkdir(fontsDir, { recursive: true })]);

const copies = [
  [path.join(desktopRoot, 'resources', 'fs.exe'), path.join(resourceDir, 'fs.exe')],
  [path.join(desktopRoot, 'licenses', 'foxhole-stockpiles-LICENSE.txt'), path.join(resourceDir, 'foxhole-stockpiles-LICENSE.txt')],
  [path.join(desktopRoot, 'resources', 'chronomancer.ico'), path.join(iconDir, 'icon.ico')],
  [path.join(desktopRoot, 'public', 'chronomancer-icon.png'), path.join(iconDir, '128x128.png')],
  [path.join(desktopRoot, 'public', 'chronomancer-icon.png'), path.join(iconDir, '32x32.png')],
  [path.join(desktopRoot, 'public', 'chronomancer-icon.png'), path.join(lightRoot, 'public', 'chronum-icon.png')],
  [path.join(repoRoot, 'frontend', 'public', 'fonts', 'chronum-display.woff2'), path.join(fontsDir, 'chronum-display.woff2')],
];
for (const [source, destination] of copies) {
  await stat(source);
  await copyFile(source, destination);
}
console.log('Prepared verified scanner, Chronum identity assets, and display font for the Light bundle');
