// Run Claude Code once, from a clean environment, through the logging proxy.
//
//   node verify/run.mjs <label> [options] [KEY=VALUE ...]
//
//   --bin <path>       Claude Code executable (default: $CLAUDE_BIN, else "claude")
//   --isolate          ignore your personal settings (passes --setting-sources project)
//   --settings <file>  settings file to load (for example config/settings.json)
//   --keep-env         keep your own CLAUDE*/DISABLE_*/... variables (to test your real setup)
//   --noproxy          connect directly, without the proxy (control run for --watch)
//   --watch            Windows only: also record every TCP connection of the Claude Code process tree
//   --prompt <text>    prompt (default "Reply OK")
//   --turns <n>        value for --max-turns (default 1)
//   --arg <value>      extra argument passed to Claude Code (repeatable)
//   KEY=VALUE          environment variable for this run only
//
// Output in verify/logs (keep these files private: they contain account ids and local paths):
//   net-<label>.jsonl  requests seen by the proxy     debug-<label>.txt  Claude Code's own debug log
//   meta-<label>.json  exit code and duration          conn-<label>.txt   connections (with --watch)
// Each run sends one short prompt, so it uses a little of your plan.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startProxy } from './proxy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const logs = path.join(here, 'logs');
const [label, ...rest] = process.argv.slice(2);
if (!label || label.startsWith('--') || !/^[\w.-]+$/.test(label)) {
  console.error('usage: node verify/run.mjs <label> [options] [KEY=VALUE ...]   (label: letters, digits, . _ -)');
  process.exit(2);
}

const o = { bin: process.env.CLAUDE_BIN || 'claude', prompt: 'Reply OK', turns: '1', args: [], vars: {} };
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a === '--bin') o.bin = rest[++i];
  else if (a === '--isolate') o.isolate = true;
  else if (a === '--settings') o.settings = path.resolve(rest[++i]);
  else if (a === '--keep-env') o.keepEnv = true;
  else if (a === '--noproxy') o.noproxy = true;
  else if (a === '--watch') o.watch = true;
  else if (a === '--prompt') o.prompt = rest[++i];
  else if (a === '--turns') o.turns = rest[++i];
  else if (a === '--arg') o.args.push(rest[++i]);
  else if (a.includes('=')) o.vars[a.slice(0, a.indexOf('='))] = a.slice(a.indexOf('=') + 1);
  else { console.error(`unknown option: ${a}`); process.exit(2); }
}

// Start from a clean environment so that nothing you already set changes the result.
// Proxy and TLS variables are always removed: they could route traffic around the proxy.
const NETWORK = /^(HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED|SSL_CERT_FILE|SSL_CERT_DIR)$/i;
const SETTINGS = /^(CLAUDE|ANTHROPIC|DISABLE_|DO_NOT_TRACK|OTEL_|BUN_|ENABLE_|MCP_)/i;
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!NETWORK.test(k) && (o.keepEnv || !SETTINGS.test(k))) env[k] = v;
Object.assign(env, o.vars);

fs.mkdirSync(logs, { recursive: true });
const file = kind => path.join(logs, `${kind}-${label}.${kind === 'net' ? 'jsonl' : kind === 'meta' ? 'json' : 'txt'}`);
for (const k of ['net', 'debug', 'pid', 'conn', 'meta']) fs.rmSync(file(k), { force: true });

let proxy = null;
if (!o.noproxy) {
  proxy = await startProxy(file('net'));
  env.HTTPS_PROXY = env.HTTP_PROXY = env.https_proxy = env.http_proxy = `http://127.0.0.1:${proxy.port}`;
  env.NODE_EXTRA_CA_CERTS = proxy.caCert;
}

let watcher = null;
if (o.watch) {
  if (process.platform !== 'win32') { console.error('--watch works on Windows only'); process.exit(2); }
  watcher = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'watch-connections.ps1'), file('pid'), file('conn')], { stdio: 'inherit' });
}

const args = ['-p', o.prompt, '--max-turns', o.turns, '--debug-file', file('debug'), ...o.args];
if (o.isolate) args.push('--setting-sources', 'project');
if (o.settings) args.push('--settings', o.settings);

const t0 = Date.now();
const finish = async (code, answer, error) => {
  if (watcher && watcher.exitCode === null) await new Promise(r => watcher.on('exit', r));
  await proxy?.close();
  fs.writeFileSync(file('meta'), JSON.stringify({ label, exit: code, seconds: (Date.now() - t0) / 1000, proxy: !o.noproxy, ...(proxy ? { proxyPort: proxy.port } : {}), watch: !!o.watch, error }, null, 1));
  console.log(`[${label}] exit=${code} ${((Date.now() - t0) / 1000).toFixed(1)}s answer=${JSON.stringify(answer.slice(0, 120))}${error ? ' error=' + JSON.stringify(error) : ''}`);
  process.exit(0);
};

const child = spawn(o.bin, args, { cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'] });
child.on('error', e => {
  console.error(`could not start "${o.bin}": ${e.message}\nPass the full path to the Claude Code executable with --bin (see the README).`);
  if (o.watch) fs.writeFileSync(file('pid'), '-1'); // lets the watcher stop
  finish(-1, '', e.message);
});
if (o.watch && child.pid) { // written atomically, so the watcher never reads a half-written file
  fs.writeFileSync(file('pid') + '.tmp', String(child.pid));
  fs.renameSync(file('pid') + '.tmp', file('pid'));
}
let stdout = '', stderr = '';
child.stdout.on('data', d => stdout += d);
child.stderr.on('data', d => stderr += d);
const timer = setTimeout(() => child.kill(), 5 * 60 * 1000);
process.on('SIGINT', () => child.kill()); // Ctrl+C: stop Claude Code, then clean up as usual
child.on('exit', code => { clearTimeout(timer); finish(code, stdout.trim(), stderr.trim().slice(0, 300) || undefined); });
