// Writes public settings with reserved addresses for a test build. Usage: node native/windows/tests/test-settings.mjs OUTPUT_JSON
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const source = readFileSync(new URL('../../../src/config/env.ts', import.meta.url), 'utf8');
const names = [...source.split('export const PUBLIC_ENV_NAMES = [')[1].split('] as const')[0].matchAll(/"(VITE_[A-Z0-9_]+)"/g)].map(match => match[1]);
const defaults = JSON.parse(readFileSync(new URL('../../../src/config/http-defaults.json', import.meta.url), 'utf8'));
/** @type {Record<string, string>} */
const settings = {};
for (const name of names) {
  const words = name.toLowerCase().replaceAll('_', '-');
  if (name in defaults) settings[name] = String(defaults[name]);
  else if (name.includes('_URL')) settings[name] = `${name.includes('_WS_URL') ? 'wss' : 'https'}://${words}.example.test`;
  else if (name.includes('_TIMEOUT_MS')) settings[name] = '5000';
  else if (name === 'VITE_SIGN_UP') settings[name] = 'open';
  else if (name.includes('_CLIENT_')) settings[name] = words.replaceAll('-', '');
  else settings[name] = words;
}
for (const [label, region] of [['US', 'us-east-1'], ['EU', 'eu-central-1']]) {
  settings[`VITE_AWS_REGION_${label}`] = region;
  settings[`VITE_COGNITO_USER_POOL_ID_${label}`] = `${region}_testpool`;
  settings[`VITE_COGNITO_IDENTITY_POOL_ID_${label}`] = `${region}:00000000-0000-0000-0000-000000000001`;
}
settings.VITE_STRIPE_PUBLISHABLE_KEY = 'pk_test_testKey';
const output = process.argv[2];
if (!output) throw new Error('Usage: node native/windows/tests/test-settings.mjs OUTPUT_JSON');
mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
writeFileSync(output, JSON.stringify(settings, null, 2));
