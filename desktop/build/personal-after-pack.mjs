import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import asar from '@electron/asar';

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') throw new Error('The personal installer targets Windows only');
  const appDir = path.resolve(context.appOutDir);
  const exe = await stat(path.join(appDir, 'Chronum.exe'));
  const archivePath = path.join(appDir, 'resources', 'app.asar');
  const archive = await stat(archivePath);
  const entries = new Set((await asar.listPackage(archivePath)).map((entry) => String(entry).replaceAll('\\', '/').replace(/^\/+/, '')));
  const requiredRuntimeFiles = [
    'node_modules/electron-updater/out/main.js',
    'node_modules/fs-extra/lib/index.js',
    'node_modules/graceful-fs/graceful-fs.js',
    'node_modules/jsonfile/index.js',
    'node_modules/universalify/index.js',
  ];
  const missingRuntimeFiles = requiredRuntimeFiles.filter((file) => !entries.has(file));
  if (missingRuntimeFiles.length) {
    throw new Error(`Chronum runtime dependencies are missing from app.asar: ${missingRuntimeFiles.join(', ')}`);
  }
  const escapedDir = appDir.replaceAll('$', () => '$$');
  await writeFile(path.join(context.outDir, 'personal-payload.nsh'), [
    '; Generated from the actual packaged files; never checked in.',
    '!define APP_BUILD_DIR "' + escapedDir + '"',
    '!define CHRONOMANCER_EXE_BYTES ' + exe.size,
    '!define CHRONOMANCER_ASAR_BYTES ' + archive.size,
    '',
  ].join('\n'));
}
