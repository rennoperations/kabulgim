import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverEntry = path.join(rootDir, 'server', 'index.ts');
const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');

const serverProc = spawn(process.execPath, [serverEntry], {
  cwd: rootDir,
  stdio: 'inherit'
});

const viteProc = spawn(process.execPath, [viteBin], {
  cwd: rootDir,
  stdio: 'inherit'
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (!serverProc.killed) serverProc.kill();
  if (!viteProc.killed) viteProc.kill();
  setTimeout(() => process.exit(code), 120);
}

serverProc.on('exit', (code) => {
  if (!shuttingDown) shutdown(code ?? 0);
});

viteProc.on('exit', (code) => {
  if (!shuttingDown) shutdown(code ?? 0);
});

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
