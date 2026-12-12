const snapshot = globalThis.RADAR_SNAPSHOT;
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const icon = name => '<svg class="icon" aria-hidden="true"><use href="#' + name + '"></use></svg>';
const escaped = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const clock = new Intl.DateTimeFormat('zh-SG', {
  timeZone: 'Asia/Singapore', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const types = {
  official: { name: '官方', icon: 'shield', className: 'official' },
  forecast: { name: '预测', icon: 'chart', className: 'forecast-type' },
  community: { name: '未验证', icon: 'chat', className: 'community' }
};
const base = { watches: [snapshot.target], sources: {}, events: [], evidence: {}, attempts: {} };

let state = base;
let connected = false;
let filter = 'all';
let selected = snapshot.target.id;
let activeEvent;
let draftText = '';
let scanRunning = false;
let toastTimer;
let etag = '';
let initialized = false;
let lastAlertRead = localStorage.getItem('radar-alert-read') || '';
let generation = 0;

class MonitorUnavailable extends Error {
  constructor() {
    super('当前页面未连接监测后台。请在终端运行 npm start 后打开本地监测台。');
  }
}

function toast(message) {
  const area = $('#toast');
  clearTimeout(toastTimer);
  area.textContent = message;
  area.hidden = false;
  toastTimer = setTimeout(() => { area.hidden = true; }, 4200);
}

function prettyDate(date) {
  const [year, month, day] = date.split('-');
  return year + ' 年 ' + Number(month) + ' 月 ' + Number(day) + ' 日';
}

function shortDate(date) {
  return date.slice(5).replace('-', '/');
}

function checkedTime(date) {
  return date ? clock.format(new Date(date)) : '';
}

function safeLink(url) {
  try {
    const target = new URL(url);
    return target.protocol === 'https:' ? escaped(target.href) : '#';
  } catch {
    return '#';
  }
}

async function api(path, options = {}) {
  if (globalThis.RADAR_HOSTED) return globalThis.RADAR_HOSTED.request(path, options);
  if (location.protocol === 'file:') throw new MonitorUnavailable();
  const response = await fetch(path, {
    signal: AbortSignal.timeout(18000), mode: 'same-origin', referrerPolicy: 'same-origin', ...options,
    headers: { 'content-type': 'application/json', ...options.headers }
  }).catch(error => {
    if (error.name === 'TimeoutError') throw new Error('监测后台响应超时，请稍后重试。');
    throw new MonitorUnavailable();
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new MonitorUnavailable();
  const value = await response.json().catch(() => { throw new MonitorUnavailable(); });
  if (!response.ok) throw new Error(value?.error || '监测后台暂时无法完成请求，请稍后重试。');
  if (!Array.isArray(value?.watches) || !Array.isArray(value?.events) || !value.sources) throw new MonitorUnavailable();
  return value;
}

function renderHeader() {
  const watch = state.watches.find(item => item.id === selected) || snapshot.target;
  const flagship = state.catalog?.flagship ?? snapshot.sources.official.flagship;
  const data = state.catalog?.models ?? [flagship];
  const listed = data.some(item => item.id === selected);
  const basic = selected === snapshot.target.id;
  const canVerify = Boolean(state.catalog) || basic;
  const estimate = state.forecast ?? snapshot.sources.forecast;
  const source = state.sources.official;
  $('#model-name').textContent = watch.name;
  $('#hero-status').textContent = listed ? '目录已收录' : canVerify ? '待官方确认' : '等待核验';
  $('.hero-status').classList.toggle('listed', listed);
  $('#flagship').textContent = flagship.name;
  $('#estimate-label').textContent = basic ? '第三方参考时间' : 'OpenAI 模型 ID';
  $('#hero-estimate').textContent = basic ? prettyDate(estimate.date) : watch.id;
  $('#hero-description').textContent = listed ? '已在 OpenAI 公开模型目录匹配到该版本。'
    : !canVerify ? '等待 OpenAI 公开目录的首次扫描。'
    : basic ? '公开目录暂未收录，发布日期待确认。' : '已核对公开目录，暂未匹配到该模型 ID。';
  const failed = Object.values(state.sources).some(item => item.status === 'error');
  $('#connection').textContent = connected ? failed ? '来源核验异常' : state.hosted ? '网页监测在线' : '监测服务在线' : '数据快照';
  $('#connection-dot').classList.toggle('warn', !connected || failed);
  const cadence = seconds => seconds % 60 === 0 ? seconds / 60 + ' 分钟' : seconds + ' 秒';
  $('#interval').textContent = connected ? '官方目录每 ' + cadence(state.interval) : '监测服务未连接';
  if (connected && state.intervals) {
    $('#interval').title = '预测每 ' + cadence(state.intervals.forecast) + '，市场每 ' + cadence(state.intervals.market);
  }
  $('#scan-time').textContent = source?.checkedAt ? '目录核验于 ' + checkedTime(source.checkedAt) + ' SGT'
    : '资料核对于 ' + snapshot.date.replaceAll('-', '/');
  $('#scan-status').textContent = connected ? state.checking || scanRunning ? '正在扫描'
    : failed ? '部分来源暂不可用' : state.hosted ? '网页打开时自动扫描' : state.lastScan ? '自动扫描已开启' : '等待首次扫描' : '公开来源快照';
  const count = state.events.filter(event => event.time > lastAlertRead).length;
  $('#unread').hidden = !count;
  $('#unread').textContent = count || '';
}

function renderWatch() {
  $('#watch-list').innerHTML = state.watches.map(watch =>
    '<div class="watch-item"><button type="button" class="watch-link ' + (watch.id === selected ? 'selected' : '') +
    '" data-watch="' + escaped(watch.id) + '" aria-pressed="' + (watch.id === selected) +
    '"><span class="dot"></span><span>' + escaped(watch.name) + '</span></button>' +
    (watch.id === snapshot.target.id ? '' : '<button type="button" class="icon-button" data-remove="' + escaped(watch.id) +
      '" aria-label="移除 ' + escaped(watch.name) + '">' + icon('close') + '</button>') + '</div>'
  ).join('');
}

function modelSignals() {
  const live = state.events.filter(event => !event.model || event.model === selected).map(event => ({
    type: event.source === 'market' ? 'forecast' : event.source, title: event.title, description: event.summary,
    source: snapshot.sources[event.source].name, date: checkedTime(event.time), url: event.url
  }));
  const check = state.sources.official;
  const officialSignal = state.catalog && {
    type: 'official', source: 'OpenAI · API 目录', url: snapshot.sources.official.url,
    date: checkedTime(check.checkedAt),
    title: '公开目录旗舰为 ' + state.catalog.flagship.name,
    description: state.catalog.models.some(model => model.id === selected)
      ? '公开目录已匹配模型 ID ' + selected + '。'
      : '公开目录暂未匹配模型 ID ' + selected + '。'
  };
  const seeds = selected === snapshot.target.id ? snapshot.signals.filter(signal =>
    !(state.catalog && signal.type === 'official') &&
    !(state.market && signal.source === snapshot.sources.market.name) &&
    !(state.forecast && signal.source === snapshot.sources.forecast.name)
  ) : [];
  const estimate = state.sources.forecast;
  if (state.forecast && selected === snapshot.target.id) {
    seeds.push({
      type: 'forecast', source: snapshot.sources.forecast.name, date: checkedTime(estimate.checkedAt),
      title: '第三方参考日为 ' + prettyDate(state.forecast.date),
      description: '按旗舰发布间隔估计，窗口为 ' + state.forecast.start + ' 至 ' + state.forecast.end + '。',
      url: snapshot.sources.forecast.url
    });
  }
  if (state.market && selected === snapshot.target.id) {
    const best = state.market[0];
    seeds.push({
      type: 'forecast', source: snapshot.sources.market.name, date: checkedTime(state.sources.market.checkedAt),
      title: best ? '预测市场领先合约 · ' + best.label : '预测市场已无开放合约',
      description: best ? 'Astra 6.3+ 合约的最新 Yes 报价为 ' + (best.price * 100).toFixed(1) + '¢。'
        : '具体结果与结算规则见来源。',
      url: snapshot.sources.market.url
    });
  }
  return [...live, ...(officialSignal ? [officialSignal] : []), ...seeds];
}

function renderSignals() {
  const candidates = modelSignals();
  const visible = filter === 'all' ? candidates : candidates.filter(signal => signal.type === filter);
  $('#signal-list').innerHTML = visible.length ? visible.map(signal => {
    const type = types[signal.type];
    return '<a class="signal ' + type.className + '" href="' + safeLink(signal.url) +
      '" target="_blank" rel="noopener noreferrer"><span class="signal-icon">' + icon(type.icon) +
      '</span><div><h3>' + escaped(signal.title) + '</h3><p>' + escaped(signal.description) +
      '</p><div class="signal-meta"><span class="tag">' + type.name + '</span><span>' + escaped(signal.source) +
      '</span></div></div><span class="signal-end">' + escaped(signal.date) + icon('arrow') + '</span></a>';
  }).join('') : '<p class="empty">这个模型目前没有符合筛选条件的信号。</p>';
  for (const button of $$('[data-filter]')) {
    const active = button.dataset.filter === filter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active);
  }
}

function renderForecast() {
  const data = state.forecast ?? snapshot.sources.forecast;
  const forecastBody = $('#forecast-body');
  const basic = selected === snapshot.target.id;
  $('.forecast .card-header p').textContent = basic ? 'LLM Countdown · 旗舰发布节奏推算' : '当前关注模型';
  if (!basic) {
    forecastBody.innerHTML = '<p class="empty">暂无该模型的发布预测。</p>';
    return;
  }
  const interval = Date.parse(data.end) - Date.parse(data.start);
  const midpoint = interval ? (Date.parse(data.date) - Date.parse(data.start)) / interval * 100 : 50;
  forecastBody.innerHTML =
    '<div class="forecast-summary"><div><small>第三方参考日</small><strong>' + escaped(prettyDate(data.date)) +
    '</strong></div><span class="tag">节奏推算</span></div>' +
    '<div class="forecast-axis" role="img" aria-label="预测窗口 ' + escaped(data.start + ' 至 ' + data.end) +
    '"><div class="axis-line"></div><span class="axis-dot" style="left:' + midpoint + '%"></span>' +
    '<span class="axis-label start">' + shortDate(data.start) + '</span><span class="axis-label center" style="left:' +
    Math.min(Math.max(midpoint, 17), 83) + '%">' + shortDate(data.date) + '</span><span class="axis-label end">' +
    shortDate(data.end) + '</span></div>' +
    '<p class="forecast-note">根据过往旗舰发布间隔估算，样本有限。官方档期仍待公布。</p>' +
    '<a class="forecast-link" href="' + safeLink(snapshot.sources.forecast.url) +
    '" target="_blank" rel="noopener noreferrer">查看预测依据' + icon('arrow') + '</a>' +
    (state.market ? marketChart() : '');
}

function marketChart() {
  const rows = state.market.map(row => {
    const cents = row.price * 100;
    return '<div class="market-row"><span>' + escaped(row.label) +
      '</span><div class="market-bar" aria-hidden="true"><i style="width:' + cents + '%"></i></div><b>' +
      cents.toFixed(1) + '¢</b></div>';
  });
  return '<div class="market"><a href="' + safeLink(snapshot.sources.market.url) +
    '" target="_blank" rel="noopener noreferrer"><strong>预测市场</strong><span>Polymarket ' + icon('arrow') +
    '</span></a>' + (rows.length ? rows.join('') : '<p>该事件暂无开放合约。</p>') +
    '<p>Astra 6.3+ 单份 Yes 合约报价 · 日期沿用合约口径</p></div>';
}

function renderEvents() {
  $('#event-list').innerHTML = state.events.length ? state.events.map(event =>
    '<div class="entry"><div><p>' + escaped(event.title) + '</p><small>' + checkedTime(event.time) +
    (state.attempts[event.id] ? ' · Webhook ' + ({
      sent: '已发送', pending: '待发送', error: '发送失败'
    }[state.attempts[event.id].status]) : '') + '</small></div><button type="button" class="button" data-event="' +
    escaped(event.id) + '">查看文案</button></div>'
  ).join('') : '<p class="empty">暂未检测到新变动。发现变动后会在这里留下记录。</p>';

  const event = state.events.find(item => item.id === activeEvent) || state.events[0];
  const estimate = state.forecast ?? snapshot.sources.forecast;
  const formal = (state.catalog?.flagship ?? snapshot.sources.official.flagship).name;
  const listed = state.catalog?.models.some(model => model.id === snapshot.target.id);
  draftText = event?.draft ?? (
    '【模型雷达】GPT-6.3 Astra 更新\n\n' +
    (listed ? 'OpenAI 公开模型目录已收录 GPT-6.3 Astra。' : 'OpenAI 公开模型目录首列为 ' + formal +
      '，暂未收录 GPT-6.3 Astra。LLM Countdown 的参考时间为 ' + prettyDate(estimate.date) +
      '，这是基于过往发布节奏的第三方推算。') +
    '\n\n官方目录：' + snapshot.sources.official.url + '\n预测来源：' + snapshot.sources.forecast.url
  );
  $('#draft').innerHTML = '<header><span>' + (event ? '变动文案草稿' : '当前简报草稿') +
    '</span><button type="button" class="button" data-copy>' + icon('copy') +
    '复制文案</button></header><pre>' + escaped(draftText) + '</pre>';
}

function renderEvidence() {
  const jobs = Object.entries(state.evidence);
  if (state.hosted) {
    $('.operations #evidence .card-header p').textContent = 'OpenAI 目录发生变化时生成核验快照';
    const images = jobs.filter(([, item]) => typeof item.png === 'string' &&
      /^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(item.png));
    const rows = images.map(([key, item]) =>
      '<div class="entry"><div><p>' + escaped(item.title) + '</p><small>目录核验快照 · ' +
      escaped(checkedTime(item.checkedAt)) + ' SGT' + (item.count > 1 ? ' · 共 ' + item.count + ' 项' : '') +
      '</small></div><a class="button" href="' + item.png + '" download="model-radar-' +
      escaped(key.replace(/[^a-z0-9-]/gi, '').slice(0, 31)) + '.png">下载 PNG</a></div>'
    ).join('');
    $('#evidence-list').innerHTML = (rows ? '<div class="evidence-entries">' + rows + '</div>'
      : '<p class="empty">待首次发现旗舰或关注模型的目录变化。</p>') +
      (state.evidenceError ? '<p class="forecast-note">' + escaped(state.evidenceError) + '</p>' : '') +
      '<p class="forecast-note">当前浏览器保存最近 20 张。可下载重要证据留档。</p>';
    return;
  }
  const sources = Object.keys(snapshot.sources);
  const message = (key, item) => {
    if (item?.status === 'ready') return '<a class="button" href="' + escaped(item.path) +
      '" target="_blank" rel="noopener">查看截图' + icon('arrow') + '</a>';
    if (item?.status === 'error') return '<button type="button" class="button" data-retry="' + key + '">重试截图</button>';
    return '<span class="tag">' + (item?.status === 'pending' ? '截图中' : '待核验') + '</span>';
  };
  const row = (key, item) => {
    const event = state.events.find(entry => entry.id === key);
    const name = event?.title ?? snapshot.sources[item?.source ?? key]?.name ?? '';
    const hint = item?.capturedAt ? (item.apiSnapshot ? 'API 报价快照 · ' : '页面截图 · ') + checkedTime(item.capturedAt) + ' SGT'
      : item?.status === 'error' ? '截图失败 · ' + item.error : '';
    return '<div class="entry"><div><p>' + escaped(name) + '</p><small>' + escaped(hint) + '</small></div>' + message(key, item) + '</div>';
  };
  $('#evidence-list').innerHTML = connected && state.chrome ?
    '<div class="evidence-entries">' + jobs.filter(([key]) => !sources.includes(key)).reverse().map(
      ([key, item]) => row(key, item)
    ).join('') + sources.map(key => row(key, state.evidence[key])).join('') + '</div>' +
    (state.maxChangeShots === undefined ? '' : '<p class="forecast-note">变动截图 ' +
      state.changeShots + ' / ' + state.maxChangeShots +
      (state.changeShots >= state.maxChangeShots ? ' · 已达上限，继续记录变动和文案' : ' · 每张上限 2 MiB') + '</p>')
    : '<p class="empty">' + (connected ? '配置 Chrome 后，服务会在来源核验成功时保存截图。' : '截图由本地监测服务生成。') + '</p>';
}

function render() {
  renderHeader();
  renderWatch();
  renderSignals();
  renderForecast();
  renderEvents();
  renderEvidence();
}

function notifyButton() {
  const button = $('#notify span');
  if (typeof Notification === 'undefined') {
    button.textContent = '通知记录';
    return;
  }
  button.textContent = Notification.permission === 'granted' ? '桌面通知已开启' : '开启桌面通知';
}

function notifyChanges(events) {
  const last = localStorage.getItem('radar-notified');
  const newest = events[0]?.time;
  if (!newest) {
    if (!last) localStorage.setItem('radar-notified', '1970-01-01T00:00:00.000Z');
    return;
  }
  if (last && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    for (const event of events.filter(item => item.time > last).reverse()) {
      try { new Notification(event.title, { body: event.summary, tag: event.id }); } catch { break; }
    }
  }
  if (!last || newest > last) localStorage.setItem('radar-notified', newest);
}

function hydrate(value) {
  const signature = JSON.stringify(value);
  if (!connected || signature !== etag) {
    connected = true;
    state = value;
    etag = signature;
    if (!state.watches.some(item => item.id === selected)) selected = snapshot.target.id;
    notifyChanges(state.events);
    if (location.hash === '#alerts' && state.events[0]) markRead();
    render();
  }
}

async function poll() {
  if (scanRunning || location.protocol === 'file:') return;
  const start = generation;
  try {
    const value = await api('/api/state');
    if (start === generation) hydrate(value);
  } catch {
    if (start === generation && (connected || !initialized)) {
      connected = false;
      render();
    }
  } finally {
    initialized = true;
  }
}

function markRead() {
  if (state.events[0]) {
    lastAlertRead = state.events[0].time;
    localStorage.setItem('radar-alert-read', lastAlertRead);
  }
}

function syncPage() {
  const hash = location.hash || '#overview';
  const selectedLink = $('.nav-link[href="' + (['#overview', '#signals', '#alerts', '#evidence'].includes(hash) ? hash : '#overview') + '"]');
  $$('.nav-link').forEach(link => {
    link.classList.toggle('active', link === selectedLink);
    if (link === selectedLink) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
  $('#crumb-page').textContent = selectedLink.childNodes[1]?.textContent.trim() || selectedLink.textContent.trim();
  $('#sidebar').classList.remove('open');
  $('#menu-button').setAttribute('aria-expanded', 'false');
  if (hash === '#alerts') {
    markRead();
    renderHeader();
  }
}

$('#menu-button').addEventListener('click', () => {
  const open = $('#sidebar').classList.toggle('open');
  $('#menu-button').setAttribute('aria-expanded', String(open));
});
window.addEventListener('hashchange', syncPage);
$('.nav').addEventListener('click', event => {
  if (event.target.closest('a')?.hash === location.hash) syncPage();
});
$('#watch-list').addEventListener('click', async event => {
  const watch = event.target.closest('[data-watch]')?.dataset.watch;
  const remove = event.target.closest('[data-remove]')?.dataset.remove;
  if (watch) {
    selected = watch;
    filter = 'all';
    location.hash = '#overview';
    $('#overview').scrollIntoView();
    syncPage();
    render();
  }
  if (remove) {
    generation++;
    try { hydrate(await api('/api/watches/' + encodeURIComponent(remove), { method: 'DELETE' })); }
    catch (error) { toast(error.message); }
  }
});
$('.filters').addEventListener('click', event => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  filter = button.dataset.filter;
  renderSignals();
});
$('#refresh').addEventListener('click', async event => {
  const button = event.currentTarget;
  const feedback = $('#scan-feedback');
  const status = $('#scan-result');
  const serviceLink = $('#scan-service-link');
  scanRunning = true;
  generation++;
  button.disabled = true;
  button.classList.add('spin');
  button.querySelector('span').textContent = '扫描中';
  feedback.hidden = false;
  feedback.classList.remove('has-error');
  serviceLink.hidden = true;
  status.textContent = '正在核验公开来源…';
  renderHeader();
  try {
    const result = await api('/api/scan', { method: 'POST', body: '{}' });
    hydrate(result);
    const report = result.report;
    status.textContent = report?.attempted
      ? '扫描结束，核验成功 ' + report.succeeded + ' / ' + report.attempted + ' 个来源。'
      : '来源刚刚查过。本次复用了近期结果。';
    feedback.classList.toggle('has-error', report?.succeeded < report?.attempted);
  } catch (error) {
    status.textContent = error.message;
    feedback.classList.add('has-error');
    if (error instanceof MonitorUnavailable) {
      connected = false;
      serviceLink.hidden = false;
    }
  } finally {
    scanRunning = false;
    button.disabled = false;
    button.classList.remove('spin');
    button.querySelector('span').textContent = '立即扫描';
    renderHeader();
  }
});
$('#notify').addEventListener('click', async () => {
  if (typeof Notification === 'undefined' || Notification.permission === 'granted') {
    location.hash = '#alerts';
    return;
  }
  if (Notification.permission === 'denied') {
    toast('通知权限已被浏览器拒绝，可在站点设置中开启。');
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    notifyButton();
    toast(permission === 'granted' ? '桌面通知已开启，保持此页面打开即可接收。' : '桌面通知权限暂未开启。');
  } catch {
    toast('当前浏览器环境无法开启桌面通知。');
  }
});
function openWatch(input = {}) {
  $('#watch-form').reset();
  $('#form-error').textContent = '';
  $('#watch-service-link').hidden = true;
  $('#watch-id').value = input.id || '';
  $('#watch-name').value = input.name || '';
  $('#watch-dialog').showModal();
}

$('#add-watch').addEventListener('click', () => openWatch());
$('#close-dialog').addEventListener('click', () => $('#watch-dialog').close());
$('#watch-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  const input = Object.fromEntries(new FormData(event.currentTarget));
  button.disabled = true;
  $('#form-error').textContent = '';
  const serviceLink = $('#watch-service-link');
  serviceLink.hidden = true;
  generation++;
  try {
    const value = await api('/api/watches', { method: 'POST', body: JSON.stringify(input) });
    selected = input.id.trim().toLowerCase();
    hydrate(value);
    render();
    $('#watch-dialog').close();
    location.hash = '#overview';
    toast('已关注 ' + (input.name.trim() || selected));
  } catch (error) {
    $('#form-error').textContent = error.message;
    if (error instanceof MonitorUnavailable) {
      const local = new URL('http://127.0.0.1:4173/');
      local.searchParams.set('watch', input.id);
      if (input.name.trim()) local.searchParams.set('name', input.name);
      serviceLink.href = local.href;
      serviceLink.hidden = false;
    }
  } finally {
    button.disabled = false;
  }
});
$('#event-list').addEventListener('click', event => {
  const button = event.target.closest('[data-event]');
  if (!button) return;
  activeEvent = button.dataset.event;
  markRead();
  renderHeader();
  renderEvents();
});
$('#draft').addEventListener('click', async event => {
  if (!event.target.closest('[data-copy]')) return;
  try {
    await navigator.clipboard.writeText(draftText);
    toast('文案已复制。');
  } catch {
    const selection = getSelection();
    const range = document.createRange();
    range.selectNodeContents($('#draft pre'));
    selection.removeAllRanges();
    selection.addRange(range);
    toast('已选中文案，可以手动复制。');
  }
});
$('#evidence-list').addEventListener('click', async event => {
  const button = event.target.closest('[data-retry]');
  if (!button) return;
  button.disabled = true;
  generation++;
  try { hydrate(await api('/api/evidence/' + button.dataset.retry, { method: 'POST', body: '{}' })); }
  catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});

render();
syncPage();
notifyButton();
void poll();
if (location.protocol !== 'file:') setInterval(poll, globalThis.RADAR_HOSTED ? 60000 : 5000);
const prefill = new URLSearchParams(location.search);
const prefillId = prefill.get('watch');
if (prefillId && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(prefillId)) {
  openWatch({ id: prefillId, name: (prefill.get('name') || '').slice(0, 80) });
  const url = new URL(location.href);
  url.searchParams.delete('watch');
  url.searchParams.delete('name');
  history.replaceState(null, '', url);
}
