import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolvePreviewFirebaseConfigFromEnv } from '../src/utils/previewIsolation';

function start() {
  if (['.env', '.env.local', '.env.development', '.env.development.local'].some(file => existsSync(file))) {
    throw Error('Use a checkout without dotenv files. Configure staging in the Cloud environment.');
  }
  const project = process.env.PREVIEW_FIREBASE_PROJECT_ID?.trim() || '';
  if (!/^[a-z][a-z0-9-]{3,28}[a-z0-9]$/.test(project) || !project.includes('-staging') || project.startsWith('demo-')) {
    throw Error('Set PREVIEW_FIREBASE_PROJECT_ID to a dedicated Firebase project containing -staging.');
  }
  // Never inherit production credentials, emulator overrides or delivery switches.
  const env = {
    PATH: process.env.PATH, PORT: '4175', TEJAS_STAGE: 'staging',
    FORCE_PREVIEW_ISOLATION: 'true', NOTIFICATION_DRY_RUN: 'true',
    PREVIEW_FIREBASE_PROJECT_ID: project,
    PREVIEW_FIREBASE_AUTH_DOMAIN: project + '.firebaseapp.com',
    PREVIEW_FIREBASE_APP_ID: process.env.PREVIEW_FIREBASE_APP_ID?.trim(),
    PREVIEW_FIREBASE_API_KEY: process.env.PREVIEW_FIREBASE_API_KEY?.trim(),
  };
  if (!/^1:\d+:web:[a-f0-9]+$/i.test(env.PREVIEW_FIREBASE_APP_ID || '') ||
      !/^AIza[\w-]{35}$/.test(env.PREVIEW_FIREBASE_API_KEY || '')) {
    throw Error('Check PREVIEW_FIREBASE_APP_ID and PREVIEW_FIREBASE_API_KEY in the staging Web app settings.');
  }
  resolvePreviewFirebaseConfigFromEnv(env);
  if (process.argv.includes('--check')) return;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], { env, stdio: 'inherit' });
  child.once('exit', code => { process.exitCode = code ?? 1; });
}
try { start(); } catch (err) {
  console.error(err instanceof Error ? err.message : 'Staging configuration rejected.');
  process.exitCode = 1;
}
