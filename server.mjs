import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import './snapshot.js';

const snapshot = globalThis.RADAR_SNAPSHOT;
const root = fileURLToPath(new URL('.', import.meta.url));
const data = resolve(process.env.RADAR_DATA_DIR || join(root, 'data'));
const evidence = join(data, 'evidence');
const db = join(data, 'radar.json');
const port = Number(process.env.PORT || 4173);
const publicOrigin = process.env.RADAR_PUBLIC_ORIGIN ? new URL(process.env.RADAR_PUBLIC_ORIGIN).origin : null;
const origins = new Set(['localhost', '127.0.0.1', '[::1]'].map(host => new URL('http://' + host + ':' + port).origin));
if (publicOrigin) origins.add(publicOrigin);
function setting(name, fallback, min, max) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + ' must be an integer between ' + min + ' and ' + max + '.');
  }
  return value;
}
const intervals = {
  official: setting('RADAR_INTERVAL_SECONDS', 60, 30, 86400),
  forecast: setting('RADAR_FORECAST_INTERVAL_SECONDS', 1800, 30, 86400),
  market: setting('RADAR_MARKET_INTERVAL_SECONDS', 300, 30, 86400)
};
const maxChangeShots = setting('RADAR_MAX_CHANGE_SCREENSHOTS', 100, 0, 10000);
const maxShotBytes = 2 * 1024 * 1024;

const official = snapshot.sources.official;
const forecast = snapshot.sources.forecast;
const market = snapshot.sources.market;
const chrome = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  join(homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
  '/opt/homebrew/bin/chromium'
].find(path => path && existsSync(path));
const webhook = process.env.RADAR_WEBHOOK_URL ? new URL(process.env.RADAR_WEBHOOK_URL) : null;
if (webhook && webhook.protocol !== 'https:') throw new Error('RADAR_WEBHOOK_URL must use HTTPS.');

await mkdir(evidence, { recursive: true });
let state;
try {
  state = JSON.parse(await readFile(db, 'utf8'));
  if (state.version !== 1) throw new Error('Unsupported data format.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = {
    version: 1, watches: [snapshot.target], sources: {}, catalog: null,
    forecast: null, events: [], attempts: {}, evidence: {}, lastScan: null
  };
}
let queue = Promise.resolve();
let scanning;
let scanTimer;
let capturing = false;
let delivering = false;

function update(change) {
  const task = queue.then(async () => {
    const next = structuredClone(state);
    change(next);
    await writeFile(db + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 });
    await rename(db + '.tmp', db);
    state = next;
  });
  queue = task.catch(error => console.error('Storage:', error.message));
  return task;
}

function digest(raw) {
  return createHash('sha256').update(raw).digest('hex');
}

async function download(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(12000),
    headers: { 'user-agent': 'ModelRadar/0.1 (public release tracker)' }
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.text();
}

function readCatalog(markdown) {
  const models = [...markdown.matchAll(/^- \[([^\]]+)\]\(\/api\/docs\/models\/([a-z0-9.-]+)\.md\)/gim)]
    .map(([, name, id]) => ({ name, id }));
  const flagship = markdown.split(/\r?\n## Flagship models\r?\n/i)[1]?.split(/\r?\n## /)[0];
  const primaryId = flagship?.match(/\/api\/docs\/models\/([a-z0-9.-]+)\.md\)/i)?.[1];
  if (!primaryId || models.length < 5) throw new Error('无法识别模型目录格式');
  return { models, flagship: models.find(model => model.id === primaryId) };
}

function readForecast(html) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dates = [...html.matchAll(
    /<h2>\s*([A-Z][a-z]{2} \d{1,2}, \d{4})\s*(?:–|&ndash;|—|-)\s*([A-Z][a-z]{2} \d{1,2}, \d{4})\s*<\/h2>\s*<p>Working estimate:\s*([A-Z][a-z]{2} \d{1,2}, \d{4})/g
  )][0];
  if (!dates || !html.includes(snapshot.target.name)) throw new Error('无法识别发布时间预测');
  const [start, end, date] = dates.slice(1).map(value => {
    const [month, day, year] = value.replace(',', '').split(' ');
    return year + '-' + String(months.indexOf(month) + 1).padStart(2, '0') + '-' + day.padStart(2, '0');
  });
  if (![start, date, end].every(value => Number.isFinite(Date.parse(value))) || !(start <= date && date <= end)) {
    throw new Error('预测日期范围无效');
  }
  return { start, date, end };
}

function readMarket(raw) {
  const event = JSON.parse(raw);
  if (!Array.isArray(event.markets) || !event.markets.length) throw new Error('无法识别预测市场格式');
  const open = event.markets.filter(contract => contract.active && !contract.closed);
  const contracts = open.map(contract => {
    const yes = JSON.parse(contract.outcomes).indexOf('Yes');
    const rawPrice = JSON.parse(contract.outcomePrices)[yes];
    const price = typeof rawPrice === 'string' && rawPrice.trim() ? Number(rawPrice) : NaN;
    const day = contract.groupItemTitle?.match(/^December (\d{1,2})$/i)?.[1];
    const label = day ? '12 月 ' + day + ' 日' : contract.groupItemTitle === 'No release by December 31'
      ? '年底前未发布' : contract.groupItemTitle;
    return { id: contract.slug, label, price };
  }).filter(row => row.id && row.label && row.price >= 0 && row.price <= 1)
    .sort((left, right) => right.price - left.price);
  if (open.length && !contracts.length) throw new Error('预测市场未返回可读报价');
  return contracts.slice(0, 3);
}

function storeMarket(next, value, time) {
  const prior = next.marketNotice;
  const best = value[0] ?? null;
  next.market = value;
  if (prior === undefined) {
    next.marketNotice = best;
    return;
  }
  if (prior?.id === best?.id && (!best || Math.abs(best.price - prior.price) < 0.15)) return;
  next.marketNotice = best;
  const title = best ? 'Astra 6.3+ 预测市场报价变动' : 'Astra 6.3+ 预测市场已无开放合约';
  const details = best
    ? 'Polymarket 开放合约中，“' + best.label + '”当前报价最高，Yes 报价 ' +
      (best.price * 100).toFixed(1) + '¢。合约覆盖 Astra 6.3 及后续版本，以市场结算条件为准。'
    : 'Polymarket 该事件中已无开放合约，结算结果见来源页面。';
  createEvent(next, 'market', title, details, time, snapshot.target.id);
}

async function checkSource(url, parse) {
  const raw = await download(url);
  return { value: parse(raw), sha256: digest(raw), checkedAt: new Date().toISOString() };
}

function evidenceJob(next, source, contracts) {
  const job = { status: 'pending', source, url: snapshot.sources[source].url };
  if (source === 'market') {
    job.apiSnapshot = {
      contracts, checkedAt: next.sources.market.checkedAt, sha256: next.sources.market.sha256
    };
  }
  return job;
}

function changeShots(store) {
  return Object.entries(store.evidence).filter(([key, job]) =>
    !Object.hasOwn(intervals, key) && ['ready', 'pending'].includes(job.status)).length;
}

function createEvent(next, source, title, summary, time, model) {
  const origin = snapshot.sources[source];
  const id = randomUUID();
  next.events.unshift({
    id, source, model, title, summary, time, url: origin.url,
    sha256: next.sources[source].sha256,
    draft: '【模型雷达】' + title + '\n\n' + summary + '\n\n来源：' + origin.url
  });
  if (chrome && changeShots(next) < maxChangeShots) next.evidence[id] = evidenceJob(next, source, next.market);
  if (webhook) next.attempts[id] = { count: 0, after: time, status: 'pending' };
}

const readers = {
  official: () => checkSource(official.url + '.md', readCatalog),
  forecast: () => checkSource(forecast.url, readForecast),
  market: () => checkSource(market.api, readMarket)
};

function dueAt(source, manual = false) {
  const delay = manual ? Math.min(60, intervals[source]) : intervals[source];
  return (Date.parse(state.sources[source]?.attemptedAt) || 0) + delay * 1000;
}

async function performScan(sources, attemptedAt) {
  const results = await Promise.allSettled(sources.map(source => readers[source]()));
  await update(next => {
    next.lastScan = new Date().toISOString();
    for (const [index, source] of sources.entries()) {
      const result = results[index];
      if (result.status === 'rejected') {
        next.sources[source] = {
          ...next.sources[source], attemptedAt, status: 'error',
          error: result.reason.name === 'TimeoutError' ? '来源请求超时' : result.reason.message
        };
        continue;
      }
      const { value, checkedAt, sha256 } = result.value;
      next.sources[source] = { attemptedAt, checkedAt, sha256, status: 'ok' };
      const existing = next.evidence[source];
      if (chrome && (!existing || (source === 'market' && existing.status === 'error' && !existing.apiSnapshot))) {
        next.evidence[source] = evidenceJob(next, source, value);
      }
      if (source === 'official') {
        const before = next.catalog?.models ?? [official.flagship];
        if ((next.catalog?.flagship ?? official.flagship).id !== value.flagship.id) {
          createEvent(next, source, 'OpenAI 目录旗舰变更',
            '目录首列更新为 ' + value.flagship.name + '。具体开放范围以官方发布信息为准。', checkedAt);
        }
        for (const watch of next.watches) {
          const previous = before.some(model => model.id === watch.id);
          const current = value.models.some(model => model.id === watch.id);
          if (previous === current || (!next.catalog && watch.id !== snapshot.target.id)) continue;
          createEvent(next, source, watch.name + (current ? ' 出现在 OpenAI 公开模型目录' : ' 从 OpenAI 公开模型目录移除'),
            '本次复查' + (current ? '匹配到' : '未匹配到') + '模型 ID ' + watch.id + '。API 实际访问权限以账户为准。',
            checkedAt, watch.id);
        }
        next.catalog = value;
      } else if (source === 'forecast') {
        const before = next.forecast ?? forecast;
        if (['date', 'start', 'end'].some(key => before[key] !== value[key])) {
          createEvent(next, source, snapshot.target.name + ' 发布预测更新',
            'LLM Countdown 将参考日更新为 ' + value.date + '，估计窗口为 ' + value.start + ' 至 ' + value.end + '。这是第三方推算，官方档期请以发布公告为准。',
            checkedAt, snapshot.target.id);
        }
        next.forecast = value;
      } else {
        storeMarket(next, value, checkedAt);
      }
    }
    next.events.sort((left, right) => right.time.localeCompare(left.time));
  });
  void capturePending().catch(error => console.error('Capture:', error.message));
  void deliverPending().catch(error => console.error('Delivery:', error.message));
  return { attempted: results.length, succeeded: results.filter(result => result.status === 'fulfilled').length };
}

function scheduleScan(minDelay = 250) {
  clearTimeout(scanTimer);
  const earliest = Math.min(...Object.keys(readers).map(source => dueAt(source)));
  scanTimer = setTimeout(backgroundScan, Math.max(minDelay, earliest - Date.now()));
}

async function scan(manual = false) {
  if (scanning) {
    if (!manual) return scanning;
    await scanning;
    if (scanning) return scanning;
  }
  const now = Date.now();
  const sources = Object.keys(readers).filter(source => dueAt(source, manual) <= now);
  if (!sources.length) {
    scheduleScan();
    return { attempted: 0, succeeded: 0 };
  }
  clearTimeout(scanTimer);
  scanning = performScan(sources, new Date(now).toISOString())
    .then(result => { scheduleScan(); return result; })
    .catch(error => { scheduleScan(30000); throw error; })
    .finally(() => { scanning = null; });
  return scanning;
}

function marketEvidence({ contracts, checkedAt, sha256 }) {
  const escape = value => String(value).replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char]));
  const rows = contracts.map(row => '<tr><td>' + escape(row.label) + '</td><td>' +
    (row.price * 100).toFixed(1) + '¢</td></tr>').join('');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>模型雷达 · 市场 API 取证</title>' +
    '<style>body{background:#eef4ee;color:#183b2e;font:22px/1.6 system-ui,sans-serif;margin:64px}' +
    'main{background:#fff;border:1px solid #d6e4db;border-radius:18px;padding:32px 42px}' +
    'h1{margin-bottom:0}p{overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;margin:30px 0}' +
    'th,td{text-align:left;border-bottom:1px solid #d6e4db;padding:12px}</style><main>' +
    '<h1>Polymarket · API 报价快照</h1><p>Astra 6.3+ · 模型雷达从公开 API 核验的开放合约报价</p>' +
    '<table><thead><tr><th>合约</th><th>Yes 报价</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="2">暂无开放合约</td></tr>') + '</tbody></table><p>核验时间（UTC） ' +
    escape(checkedAt) + '<br>接口 ' + escape(market.api) + '<br>响应 SHA-256 ' + escape(sha256) +
    '</p></main></html>';
}

async function capture(key, job) {
  const profile = await mkdtemp(join(tmpdir(), 'model-radar-chrome-'));
  const output = join(evidence, key + '.pending.png');
  try {
    let url = job.url;
    if (job.apiSnapshot) {
      const local = join(profile, 'market.html');
      await writeFile(local, marketEvidence(job.apiSnapshot));
      url = pathToFileURL(local).href;
    } else {
      await download(url);
    }
    await new Promise((done, reject) => {
      const child = spawn(chrome, [
        '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--hide-scrollbars', '--window-size=1440,1080', '--timeout=12000',
        '--user-data-dir=' + profile, '--screenshot=' + output, url
      ], { stdio: 'ignore' });
      const timeout = setTimeout(() => child.kill('SIGKILL'), 25000);
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.once('exit', code => {
        clearTimeout(timeout);
        if (code === 0) done();
        else reject(new Error('Chrome 截图退出码 ' + code));
      });
    });
    const { size } = await stat(output);
    if (size < 100) throw new Error('截图文件为空');
    if (size > maxShotBytes) throw new Error('截图超过 2 MiB 上限');
    await rename(output, join(evidence, key + '.png'));
  } finally {
    await rm(output, { force: true }).catch(() => {});
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

async function capturePending() {
  if (!chrome || capturing) return;
  capturing = true;
  try {
    while (true) {
      const item = Object.entries(state.evidence).find(([, job]) => job.status === 'pending');
      if (!item) break;
      const [key, job] = item;
      let result;
      try {
        await capture(key, job);
        result = { status: 'ready', capturedAt: new Date().toISOString(), path: '/evidence/' + key + '.png' };
      } catch (error) {
        result = { status: 'error', error: error.message };
      }
      await update(next => { next.evidence[key] = { ...job, ...result }; });
    }
  } finally {
    capturing = false;
  }
}

async function deliverPending() {
  if (!webhook || delivering) return;
  delivering = true;
  try {
    while (true) {
      const event = state.events.find(({ id }) =>
        state.attempts[id]?.status === 'pending' && Date.parse(state.attempts[id].after) <= Date.now());
      if (!event) break;
      const count = state.attempts[event.id].count + 1;
      let status = 'sent';
      try {
        const response = await fetch(webhook, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { 'content-type': 'application/json', 'idempotency-key': event.id },
          body: JSON.stringify({ text: event.draft, event })
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
      } catch {
        status = count >= 5 ? 'error' : 'pending';
      }
      const after = new Date(Date.now() + 60000 * 2 ** (count - 1)).toISOString();
      await update(next => { next.attempts[event.id] = { count, status, after }; });
    }
  } finally {
    delivering = false;
  }
}

function payload() {
  return {
    ...state, interval: intervals.official, intervals, changeShots: changeShots(state), maxChangeShots,
    checking: Boolean(scanning), chrome: Boolean(chrome), webhook: Boolean(webhook)
  };
}

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/snapshot.js', ['snapshot.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/assets/observatory.jpg', ['assets/observatory.jpg', 'image/jpeg']]
]);

function json(response, code, value) {
  response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function body(request) {
  let value = '';
  for await (const part of request) {
    value += part;
    if (value.length > 2048) throw new Error('请求过大');
  }
  return JSON.parse(value);
}

const server = http.createServer(async (request, response) => {
  response.setHeader('x-content-type-options', 'nosniff');
  try {
    const host = request.headers.host;
    const requestOrigin = ['http://', 'https://'].map(scheme => scheme + host).find(origin => origins.has(origin));
    if (!requestOrigin) return json(response, 403, { error: '主机名未配置' });
    const { pathname } = new URL(request.url, requestOrigin);
    if (request.method === 'GET' && pathname === '/api/state') return json(response, 200, payload());

    if (request.method === 'POST' || request.method === 'DELETE') {
      const origin = request.headers.origin;
      const site = request.headers['sec-fetch-site'];
      // Privacy settings can serialize Origin as "null" on a same-origin POST.
      const sameOriginWithHiddenOrigin = origin === 'null' && site === 'same-origin';
      if (site === 'cross-site' || site === 'same-site'
        || (origin && origin !== requestOrigin && !sameOriginWithHiddenOrigin)) {
        return json(response, 403, { error: '后台拒绝了跨来源操作。请直接打开本地监测台后重试。' });
      }
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return json(response, 415, { error: '扫描请求格式有误。请刷新监测台后重试。' });
      }
      if (request.method === 'POST' && pathname === '/api/scan') {
        const report = await scan(true);
        return json(response, 200, { ...payload(), report });
      }
      if (request.method === 'POST' && pathname === '/api/watches') {
        const input = await body(request).catch(() => null);
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        const name = typeof input?.name === 'string' ? input.name.trim() : '';
        if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) || name.length > 80) {
          return json(response, 400, { error: '请输入有效的 OpenAI 模型 ID' });
        }
        await update(next => {
          if (!next.watches.some(watch => watch.id === id)) next.watches.push({ id, name: name || id });
        });
        return json(response, 200, payload());
      }
      const watch = pathname.match(/^\/api\/watches\/([a-z0-9][a-z0-9._-]{0,79})$/)?.[1];
      if (request.method === 'DELETE' && watch && watch !== snapshot.target.id) {
        await update(next => { next.watches = next.watches.filter(item => item.id !== watch); });
        return json(response, 200, payload());
      }
      const key = pathname.match(/^\/api\/evidence\/([a-f0-9-]{36}|official|forecast|market)$/)?.[1];
      if (request.method === 'POST' && key && chrome && state.evidence[key]?.status === 'error') {
        await update(next => {
          if (Object.hasOwn(intervals, key) || changeShots(next) < maxChangeShots) {
            next.evidence[key] = { ...next.evidence[key], status: 'pending' };
          }
        });
        if (state.evidence[key].status === 'error') return json(response, 409, { error: '变动截图已达存储上限' });
        void capturePending().catch(error => console.error('Capture:', error.message));
        return json(response, 200, payload());
      }
    }

    if (request.method === 'GET') {
      if (pathname === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      const entry = files.get(pathname);
      if (entry) {
        const [file, mime] = entry;
        response.writeHead(200, { 'content-type': mime, 'cache-control': 'no-cache' });
        response.end(await readFile(join(root, file)));
        return;
      }
      const file = basename(pathname);
      const key = file.replace(/\.png$/, '');
      if (pathname === '/evidence/' + file && file === key + '.png' && Object.hasOwn(state.evidence, key)
        && state.evidence[key].status === 'ready') {
        const bytes = await readFile(join(evidence, file));
        response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
        response.end(bytes);
        return;
      }
    }
    json(response, 404, { error: '页面不存在' });
  } catch (error) {
    console.error(error.message);
    if (response.headersSent) response.destroy();
    else json(response, 500, { error: '本地服务暂时无法完成请求' });
  }
});

function backgroundScan() {
  void scan().catch(error => console.error('Scan:', error.message));
}

server.listen(port, process.env.RADAR_HOST || '127.0.0.1', () => {
  console.log('Model Radar is listening on port ' + port);
  backgroundScan();
  void capturePending().catch(error => console.error('Capture:', error.message));
  void deliverPending().catch(error => console.error('Delivery:', error.message));
});
