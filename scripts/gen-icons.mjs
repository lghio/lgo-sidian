// Regenerate the existing bundle icons from the shared About logo.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve('@tauri-apps/cli/package.json')), 'tauri.js');
const source = fileURLToPath(new URL('../src/public/app-logo.svg', import.meta.url));
const out = fileURLToPath(new URL('../src-tauri/icons/', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'lgo-sidian-icons-'));
try {
  execFileSync(process.execPath, [cli, 'icon', source, '--output', temp], {
    cwd: temp,
    stdio: 'inherit',
  });
  for (const name of ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.ico']) {
    copyFileSync(join(temp, name), join(out, name));
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
