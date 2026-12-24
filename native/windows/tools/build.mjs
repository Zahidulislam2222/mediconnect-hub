// Builds the Windows app: the connected website build (deploy/connected) inside a Tauri window, with that build's own content rules.
// Usage, from the repository root on Windows: node native/windows/tools/build.mjs PUBLIC_CONFIG_JSON NEW_RELEASE_NAME [--no-bundle] [--version=X.Y.Z]
// The version is the one of tauri.conf.json; another one is for the test of an update.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { documentHosts, pageFolder } from './settings.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const app = path.join(root, 'native', 'windows');
const [input, name, ...options] = process.argv.slice(2);
if (!input || !/^[a-z0-9][a-z0-9.-]*$/u.test(name ?? '') || options.some(option => option !== '--no-bundle' && !/^--version=\d+\.\d+\.\d+$/u.test(option))) {
  throw new Error('Usage: node native/windows/tools/build.mjs PUBLIC_CONFIG_JSON NEW_RELEASE_NAME [--no-bundle] [--version=X.Y.Z]');
}
const output = path.join(root, 'local-tests', name);
// Rust writes source paths into its error texts. The folders of the person who builds do not belong in a program for others.
const compilerOptions = [[homedir(), '~'], [root.replace(/[\\/]$/u, ''), '.']].map(([from, to]) => `--remap-path-prefix=${from}=${to}`).join('\u001f');
/** @param {string[]} args @param {string} cwd */
const run = (args, cwd) => {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: compilerOptions } });
  if (result.status !== 0) throw new Error(`Step failed: ${path.basename(args[0])}`);
};

run([path.join(root, 'deploy', 'connected', 'build-connected.mjs'), path.resolve(input), output], root);
const settings = JSON.parse(readFileSync(path.join(output, 'public-build-settings.json'), 'utf8'));
const override = path.join(output, 'tauri.override.json');
const version = options.find(option => option.startsWith('--version='))?.split('=')[1];
writeFileSync(override, JSON.stringify({
  ...(version ? { version } : {}),
  build: { frontendDist: pageFolder(path.join(app, 'src-tauri'), path.join(output, 'dist')) },
  app: { security: { csp: readFileSync(path.join(output, 'content-security-policy.txt'), 'utf8').trim() } },
  plugins: { mediconnect: { documentHosts: documentHosts(settings) } },
}, null, 2));
run([path.join(app, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'build', '--ci', '--config', override, ...options.filter(option => option === '--no-bundle'), '--', '--locked'], app);
