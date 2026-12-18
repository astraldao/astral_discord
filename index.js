import {existsSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadEnvFile} from 'node:process';
import {ensureReleaseDependencies} from './scripts/auto-update.js';
const source=dirname(fileURLToPath(import.meta.url));
process.chdir(process.env.ASTRAL_DATA_ROOT || source);
await ensureReleaseDependencies(source);
const env=resolve('.env');if(existsSync(env)) loadEnvFile(env);
if(process.argv.includes('--worker'))await import('./src/index.js');
else {const {supervise}=await import('./scripts/supervisor.js');await supervise();}
