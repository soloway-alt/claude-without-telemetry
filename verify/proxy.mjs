// Local logging HTTPS proxy used to audit which endpoints Claude Code contacts.
//
// What it records, per request:
//   - method, host, path (query values dropped), request size, response status or error;
//   - for telemetry endpoints, event names (only if they look like identifiers) and field names;
//   - for model requests, the model, the names of built-in tools, the number of MCP tools
//     and the system prompt length.
// It never records headers, tokens, cookies, prompt text, field values or responses.
//
// Each run gets a new throwaway certificate authority in a temporary folder. It is trusted only
// by the processes run.mjs starts (Claude Code and its child processes, via NODE_EXTRA_CA_CERTS),
// never by your operating system, and close() deletes it.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const OPENSSL = process.env.OPENSSL || 'openssl';

function openssl(args) {
  const r = spawnSync(OPENSSL, args, { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    throw new Error(`openssl ${args[0]} failed: ${r.error?.message || r.stderr}\n` +
      'Install OpenSSL, or set OPENSSL to its full path (Git for Windows ships one in "C:\\Program Files\\Git\\usr\\bin\\openssl.exe").');
  }
}

const cleanPath = p => {
  const [a, q] = p.split('?');
  return q ? a + '?' + q.split('&').map(kv => kv.split('=')[0] + '=…').join('&') : a;
};

function decode(buf, enc) {
  try {
    if (enc === 'gzip') return zlib.gunzipSync(buf);
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
    if (enc === 'deflate') return zlib.inflateSync(buf);
    if (enc === 'zstd' && zlib.zstdDecompressSync) return zlib.zstdDecompressSync(buf);
  } catch { return null; }
  return buf;
}

const asName = v => (typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,80}$/.test(v) ? v : '(other)');

function summarize(host, p, body) {
  if (!body?.length) return undefined;
  let j;
  try { j = JSON.parse(body.toString('utf8')); } catch { return { nonJsonBytes: body.length }; }
  const count = (items, nameOf) => {
    const events = {}, fields = new Set();
    for (const e of items) {
      if (!e || typeof e !== 'object') continue;
      const n = asName(nameOf(e)); events[n] = (events[n] || 0) + 1;
      Object.keys(e).forEach(k => fields.add(k));
    }
    return { events, fields: [...fields] };
  };
  if (p.includes('event_logging')) {
    const evs = Array.isArray(j?.events) ? j.events : Array.isArray(j) ? j : [];
    return count(evs.map(e => e?.event_data || e), d => d.event_name);
  }
  if (host.includes('datadoghq')) return count(Array.isArray(j) ? j : [j], e => e.message);
  if (p.startsWith('/v1/messages')) {
    const sys = Array.isArray(j.system) ? j.system.map(b => b?.text || '').join('') : String(j.system || '');
    const names = (j.tools || []).map(t => t?.name).filter(n => typeof n === 'string');
    return { model: asName(j.model), tools: names.filter(n => !n.startsWith('mcp__')), mcpTools: names.filter(n => n.startsWith('mcp__')).length, systemChars: sys.length };
  }
  return { topKeys: Object.keys(j || {}).slice(0, 30) };
}

const SUMMARIZE = /event_logging|datadoghq|\/eval|metrics|feedback|transcript|sentry|landfill|\/v1\/messages/;

export async function startProxy(logFile) {
  // A fresh certificate authority for this run only.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-without-telemetry-ca-'));
  const caKey = path.join(dir, 'ca.key'), caCert = path.join(dir, 'ca.crt'), leafKey = path.join(dir, 'leaf.key');
  openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCert, '-days', '1',
    '-subj', '/CN=claude-without-telemetry local audit CA']);
  openssl(['genrsa', '-out', leafKey, '2048']);
  const contexts = new Map();
  const contextFor = host => {
    if (!contexts.has(host)) {
      const base = path.join(dir, host.replace(/[^A-Za-z0-9.-]/g, '_'));
      fs.writeFileSync(base + '.cnf', `subjectAltName=${net.isIP(host) ? 'IP' : 'DNS'}:${host}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`);
      openssl(['req', '-new', '-key', leafKey, '-subj', `/CN=${host}`, '-out', base + '.csr']);
      openssl(['x509', '-req', '-in', base + '.csr', '-CA', caCert, '-CAkey', caKey, '-set_serial',
        '0x' + crypto.randomBytes(8).toString('hex'), '-days', '1', '-out', base + '.crt', '-extfile', base + '.cnf']);
      contexts.set(host, tls.createSecureContext({ key: fs.readFileSync(leafKey), cert: fs.readFileSync(base + '.crt') }));
    }
    return contexts.get(host);
  };

  const out = fs.createWriteStream(logFile);
  const log = o => out.write(JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
  let nextId = 0, open = 0;

  // Every request is logged as soon as its headers arrive, so a request the client drops
  // halfway (for example at exit) still shows up.
  const handle = (scheme, host, port) => (req, res) => {
    const id = ++nextId;
    let settled = false, responded = false, up = null;
    const settle = () => { if (!settled) { settled = true; open--; } };
    open++;
    log({ id, phase: 'start', m: req.method, host, path: cleanPath(req.url) });
    // The exchange is over when the client side closes: after the response, or earlier if
    // Claude Code gives up on the request (for example when it exits).
    res.on('close', () => { settle(); up?.destroy(); });
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('close', () => { if (!req.complete) log({ id, phase: 'aborted' }); });
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const rec = { id, phase: 'body', reqBytes: body.length };
      if (SUMMARIZE.test(host + req.url)) {
        try { rec.summary = summarize(host, req.url, decode(body, req.headers['content-encoding'])); } catch { rec.summary = { unreadable: true }; }
      }
      log(rec);
      const headers = { ...req.headers }; delete headers['proxy-connection'];
      if (settled) return; // the client already went away; nothing to forward
      up = (scheme === 'https' ? https : http).request({ host, port, method: req.method, path: req.url, headers, servername: host }, ur => {
        responded = true;
        log({ id, phase: 'response', status: ur.statusCode });
        ur.on('error', () => {});
        res.writeHead(ur.statusCode, ur.headers); ur.pipe(res);
      });
      up.on('error', e => {
        if (!responded) log({ id, phase: 'error', err: settled ? 'client closed before the response' : e.code || e.message });
        try { res.writeHead(502); res.end(); } catch {}
      });
      up.end(body);
    });
  };

  const server = http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url); } catch { res.writeHead(400); res.end(); return; }
    handle('http', u.hostname, u.port || 80)(Object.assign(req, { url: u.pathname + u.search }), res);
  });
  server.on('connect', (req, sock, head) => {
    sock.on('error', () => {});
    const i = req.url.lastIndexOf(':');
    const host = req.url.slice(0, i).replace(/^\[|\]$/g, '');
    const port = +req.url.slice(i + 1) || 443;
    sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');

    const route = first => {
      if (!first?.length) return;
      sock.unshift(first);
      // Plain HTTP inside CONNECT (for example OTLP http/json over HTTP_PROXY) should not be wrapped in TLS.
      const isPlainHttp = /^(?:GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH|TRACE) /.test(first.subarray(0, 10).toString('latin1'));
      let stream = sock;
      if (!isPlainHttp) {
        let secure = false;
        try { stream = new tls.TLSSocket(sock, { isServer: true, secureContext: contextFor(host), ALPNProtocols: ['http/1.1'] }); }
        catch (e) { log({ m: 'TLS', host, handshake: true, err: e.message }); sock.destroy(); return; }
        stream.on('secure', () => { secure = true; });
        // A failure before the handshake completes means this connection was not inspected.
        stream.on('error', e => log({ m: 'TLS', host, handshake: !secure, err: e.code || e.message }));
      }
      const inner = http.createServer(handle(isPlainHttp ? 'http' : 'https', host, port));
      inner.on('upgrade', (r, s2, h2) => { // WebSocket: logged, then passed through untouched
        log({ id: ++nextId, phase: 'start', m: 'UPGRADE', host, path: cleanPath(r.url) });
        const send = () => {
          let raw = `${r.method} ${r.url} HTTP/1.1\r\n`;
          for (let k = 0; k < r.rawHeaders.length; k += 2) raw += `${r.rawHeaders[k]}: ${r.rawHeaders[k + 1]}\r\n`;
          up.write(raw + '\r\n'); if (h2?.length) up.write(h2); s2.pipe(up); up.pipe(s2);
        };
        const up = isPlainHttp ? net.connect({ host, port }, send) : tls.connect({ host, port, servername: host }, send);
        up.on('error', () => s2.destroy()); s2.on('error', () => up.destroy());
      });
      inner.emit('connection', stream);
    };

    if (head?.length) route(head);
    else {
      const onEnd = () => sock.end();
      const onReadable = () => {
        const first = sock.read();
        if (!first?.length) return;
        sock.off('readable', onReadable);
        sock.off('end', onEnd);
        route(first);
      };
      sock.on('readable', onReadable);
      sock.once('end', onEnd);
    }
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    port: server.address().port,
    caCert,
    // Waits (up to 10 s) for requests still in flight, flushes the log, deletes the CA.
    async close() {
      const until = Date.now() + 10000;
      while (open > 0 && Date.now() < until) await new Promise(r => setTimeout(r, 100));
      if (open > 0) log({ m: 'NOTE', note: `${open} request(s) still open when the log was closed` });
      await new Promise(r => out.end(r));
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
