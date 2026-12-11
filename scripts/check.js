import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { loadLexicon } from '../src/lexicon.js';

let failed = false;
for (const dir of ['src', 'scripts', 'test']) {
  for (const file of readdirSync(new URL(`../${dir}/`, import.meta.url))) {
    if (!file.endsWith('.js')) continue;
    const result = spawnSync(process.execPath, ['--check', `${dir}/${file}`], { stdio: 'inherit' });
    if (result.status !== 0) failed = true;
  }
}
try { console.info(`Словарь: ${loadLexicon().length} мемов, формат корректен.`); }
catch (error) { console.error(error.message); failed = true; }
process.exitCode = failed ? 1 : 0;
