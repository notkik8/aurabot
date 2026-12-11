import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../src/store.js';

const store = new Store(process.env.DB_PATH || './data/aura.sqlite');
try {
  mkdirSync('backups', { recursive: true });
  const path = resolve(`backups/aura-${new Date().toISOString().replaceAll(':', '-')}.sqlite`);
  store.backup(path);
  console.info(`Копия базы: ${path}`);
} finally { store.close(); }
