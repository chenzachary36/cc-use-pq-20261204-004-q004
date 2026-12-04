import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

for (const folder of ['bin', 'model', 'vault', 'custody', 'release', 'examples', 'test']) {
  for (const file of readdirSync(folder)) {
    if (!file.endsWith('.mjs')) continue;
    const child = spawnSync(process.execPath, ['--check', folder + '/' + file], { stdio: 'inherit' });
    if (child.status !== 0) process.exit(child.status ?? 1);
  }
}
