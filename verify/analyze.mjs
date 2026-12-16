// Summarize runs recorded by run.mjs and give each one a verdict.
//
//   node verify/analyze.mjs <label> [<label> ...] [--list]
//
// --list also prints every non-telemetry endpoint, with account and server ids masked,
// so the output is safe to share.
//
// Verdicts:
//   telemetry sent       at least one telemetry request was seen
//   no telemetry seen    none was seen, and the run was valid
//   INCONCLUSIVE         none was seen, but the run cannot prove it (the reasons are printed)
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { fileURLToPath } from 'node:url';

const logs = path.join(path.dirname(fileURLToPath(import.meta.url)), 'logs');
const args = process.argv.slice(2);
const list = args.includes('--list');
const labels = args.filter(a => a !== '--list');
if (!labels.length) { console.error('usage: node verify/analyze.mjs <label> [<label> ...] [--list]'); process.exit(2); }

// Telemetry: requests whose only purpose is reporting about you or your usage.
const telemetryKind = r => {
  const hp = r.host + r.path;
  if (/\/event_logging\//.test(hp)) return 'analytics';
  if (/^browser-intake-.*datadoghq\.(com|eu)$/.test(r.host) || /sentry\.io$/.test(r.host) || /\/landfill\//.test(hp)) return 'error-reports';
  if (/datadoghq\.(com|eu)$/.test(r.host)) return 'datadog';
  if (/\/api\/eval(?:-authed)?\//.test(hp)) return 'feature-flags';
  if (/claude_cli_feedback|shared_session_transcripts/.test(hp)) return 'feedback';
  if (/bun\.report$/.test(r.host)) return 'crash-reports';
  if (/\/claude_code\/metrics/.test(hp)) return 'usage-metrics';
  return null;
};
// Hosts with a known, non-telemetry purpose (see the README). Any other host makes the run
// INCONCLUSIVE until you have checked what it is: it could be a telemetry endpoint this script
// does not know yet.
const EXPECTED_HOSTS = new Set(['api.anthropic.com', 'mcp-proxy.anthropic.com']);
const KNOWN_OTHER_HOSTS = new Set(['registry.npmjs.org', 'downloads.claude.ai']);
const isKnownOther = q => KNOWN_OTHER_HOSTS.has(q.host)
  || (q.host === 'platform.claude.com' && /^\/(?:v1\/)?oauth\//.test(q.path));
const mask = p => p.split('?')[0]
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
  .replace(/mcpsrv_[A-Za-z0-9]+/g, ':server');

// Name the addresses of known hosts (used for direct runs without the proxy).
const KNOWN = ['api.anthropic.com', 'mcp-proxy.anthropic.com', 'claude.ai', 'platform.claude.com', 'http-intake.logs.us5.datadoghq.com', 'browser-intake-us5-datadoghq.com'];
const hostOf = {};
for (const h of KNOWN) {
  const ips = [...await dns.resolve4(h).catch(() => []), ...await dns.resolve6(h).catch(() => [])];
  for (const ip of ips) hostOf[ip] = hostOf[ip] ? `${hostOf[ip]}, ${h}` : h;
}
const addrOf = l => l.replace(/:\d+$/, '');
const portOf = l => +l.slice(l.lastIndexOf(':') + 1);
const isLoopback = a => a === '127.0.0.1' || a === '::1';

const readText = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const readJson = f => { try { return JSON.parse(readText(f)); } catch { return null; } };

// Proxy-independent check written by watch-connections.ps1 (run.mjs --watch).
function watcher(label) {
  const text = readText(path.join(logs, `conn-${label}.txt`));
  if (text === null) return null;
  const lines = text.trim().split(/\r?\n/);
  const failed = lines.find(l => l.startsWith('WATCHER FAILED'));
  const polls = +(lines.at(-1).match(/polls=(\d+)/)?.[1] ?? 0);
  return { failed, polls, summary: lines.at(-1), remote: lines.filter(l => /:\d+$/.test(l)) };
}

for (const label of labels) {
  const meta = readJson(path.join(logs, `meta-${label}.json`));
  const watch = watcher(label);
  const debug = readText(path.join(logs, `debug-${label}.txt`));
  const debugLines = debug === null ? null : debug.split('\n').filter(l => /cc-plugin-telemetry|event_logging|datadoghq/i.test(l)).length;
  const problems = [];
  if (!meta) problems.push('run metadata missing');
  else if (meta.exit !== 0) problems.push(`Claude Code exited with code ${meta.exit}`);
  if (meta?.watch && !watch) problems.push('the run used --watch, but the connection list is missing');
  if (watch?.failed) problems.push(watch.failed.toLowerCase());
  else if (watch && watch.polls < 10) problems.push(`connection watcher polled only ${watch.polls} times`);
  else if (watch && !watch.remote.length) problems.push('the connection watcher saw no connection at all');

  const netText = readText(path.join(logs, `net-${label}.jsonl`));
  if (netText === null) {
    if (!meta && !watch) { console.log(`\n${label}: no logs found`); continue; }
    // Direct run: only the connection list is available.
    console.log(`\n${label}: direct run without the proxy${watch ? ` (${watch.summary})` : ''}`);
    if (!watch) problems.push('no connection list: run it with --watch');
    for (const l of watch?.remote ?? []) console.log(`  connected to ${l}  ${hostOf[addrOf(l)] ?? '(unknown host)'}`);
    const unknown = (watch?.remote ?? []).filter(l => !hostOf[addrOf(l)]);
    if (unknown.length) problems.push(`addresses that DNS does not match to a known host now: ${unknown.join(', ')}`);
    const toDatadog = (watch?.remote ?? []).some(l => /datadoghq/.test(hostOf[addrOf(l)] ?? ''));
    if (debugLines !== null) console.log(`  debug log lines about telemetry: ${debugLines}`);
    if (toDatadog) console.log('  RESULT: telemetry sent (connection to Datadog)');
    else if (problems.length) console.log(`  RESULT: INCONCLUSIVE (${problems.join('; ')})`);
    else console.log('  RESULT: no Datadog connection (analytics share a host with model traffic: use the proxy to see them)');
    continue;
  }

  // Merge the proxy's records by request id.
  const reqs = new Map(), tlsFailures = {};
  let unreadable = 0, notes = [];
  for (const line of netText.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { unreadable++; continue; }
    if (r.m === 'TLS') { if (r.handshake) tlsFailures[r.host] = (tlsFailures[r.host] || 0) + 1; continue; }
    if (r.m === 'NOTE') { notes.push(r.note); continue; }
    if (r.id === undefined) continue;
    if (!reqs.has(r.id)) reqs.set(r.id, {});
    const q = reqs.get(r.id);
    if (r.phase === 'start') Object.assign(q, { m: r.m, host: r.host, path: r.path || '' });
    else if (r.phase === 'body') Object.assign(q, { reqBytes: r.reqBytes, summary: r.summary });
    else if (r.phase === 'response') q.status = r.status;
    else if (r.phase === 'error') q.err = r.err;
    else if (r.phase === 'aborted') q.aborted = true;
  }
  if (unreadable) problems.push(`${unreadable} unreadable log line(s)`);
  for (const n of notes) problems.push(n);
  const tlsText = Object.entries(tlsFailures).map(([h, n]) => `${h} x${n}`).join(', ');
  if (tlsText) problems.push(`TLS handshake failed, so these connections were not inspected: ${tlsText}`);
  const isProxyConn = l => isLoopback(addrOf(l)) && (meta?.proxyPort == null || portOf(l) === meta.proxyPort);
  if (watch && !watch.failed) {
    const bypass = watch.remote.filter(l => !isProxyConn(l));
    if (bypass.length) problems.push(`connections bypassed the proxy: ${bypass.join(', ')}`);
  }

  const tel = {}, other = {}, otherHosts = new Set(), unexpectedHosts = new Set();
  let modelCalls = 0, modelOk = 0, firstWithTools = null;
  for (const q of reqs.values()) {
    if (!q.host) continue;
    const kind = telemetryKind(q);
    if (kind) {
      const t = tel[kind] ??= { requests: 0, kb: 0, events: 0 };
      t.requests++; t.kb += (q.reqBytes || 0) / 1024;
      t.events += Object.values(q.summary?.events || {}).reduce((a, b) => a + b, 0);
      continue;
    }
    if (!EXPECTED_HOSTS.has(q.host)) {
      otherHosts.add(q.host);
      if (!isKnownOther(q)) unexpectedHosts.add(q.host);
    }
    const key = `${q.m} ${q.host}${mask(q.path)}${q.status ? ` -> ${q.status}` : q.err ? ` -> ${q.err}` : q.aborted ? ' -> aborted' : ''}`;
    other[key] = (other[key] || 0) + 1;
    if (q.path.startsWith('/v1/messages')) {
      modelCalls++;
      if (q.status === 200) { modelOk++; if (q.summary?.tools?.length && !firstWithTools) firstWithTools = q; }
    }
  }
  if (!modelOk) problems.push(modelCalls ? 'no model request succeeded' : 'no model request was seen');
  const unexpected = [...unexpectedHosts];
  if (unexpected.length) problems.push(`requests to hosts this script does not know: ${unexpected.sort().join(', ')} (check what they are with --list)`);

  const telText = Object.entries(tel).map(([k, v]) => `${k}: ${v.requests} req${v.events ? `, ${v.events} events` : ''}, ${v.kb.toFixed(0)} KB`).join(' | ') || 'none';
  const s = firstWithTools?.summary;
  console.log(`\n${label}: ${reqs.size} requests, ${modelCalls} model calls${meta ? `, ${meta.seconds.toFixed(0)} s` : ''}`);
  console.log(`  telemetry: ${telText}`);
  if (s) console.log(`  model ${s.model}: ${s.tools.length} built-in tools (PowerShell ${s.tools.includes('PowerShell') ? 'yes' : 'no'}, advisor ${s.tools.some(t => /advisor/i.test(t)) ? 'yes' : 'no'}), ${s.mcpTools} MCP tools, system prompt ${s.systemChars} chars`);
  if (debugLines !== null) console.log(`  debug log lines about telemetry: ${debugLines}`);
  if (watch && !watch.failed) {
    const bypass = watch.remote.filter(l => !isProxyConn(l));
    console.log(`  connections bypassing the proxy: ${bypass.length ? bypass.join(', ') : 'none'} (${watch.summary})`);
  }
  console.log(`  other hosts: ${otherHosts.size ? [...otherHosts].sort().join(', ') : 'none'}`);
  if (list) for (const [k, v] of Object.entries(other).sort()) console.log(`    ${v}x ${k}`);
  if (Object.keys(tel).length) console.log('  RESULT: telemetry sent');
  else if (problems.length) console.log(`  RESULT: INCONCLUSIVE (${problems.join('; ')})`);
  else console.log('  RESULT: no telemetry seen');
}
