// The Vercel dashboard uses cached public observations and per-browser preferences.
globalThis.RADAR_HOSTED = (() => {
  const { target, sources } = globalThis.RADAR_SNAPSHOT;
  const intervals = { official: 60, forecast: 1800, market: 300 };
  const keys = Object.keys(intervals);
  const storageKey = 'radar-hosted-state-v1';
  const maxEvidence = 20;
  const maxImageLength = 128 * 1024;
  let querying;

  function load() {
    const raw = localStorage.getItem(storageKey);
    return (raw && JSON.parse(raw)) || {
      watches: [target], sources: {}, events: [], attempts: {}, evidence: {},
      hosted: true, interval: intervals.official, intervals, chrome: false
    };
  }

  function save(state) {
    localStorage.setItem(storageKey, JSON.stringify(state));
    return state;
  }

  function note(state, source, observation, title, summary, model) {
    const { url } = sources[source];
    state.events.unshift({
      id: crypto.randomUUID(), time: observation.checkedAt, sha256: observation.sha256,
      source, title, summary, model, url, draft: '【模型雷达】' + title + '\n\n' + summary + '\n\n来源：' + url
    });
  }

  function captureCatalog(state, observation, previous, changes) {
    const { checkedAt, sha256, value } = observation;
    try {
      const canvas = document.createElement('canvas');
      const visible = changes.slice(0, 8);
      canvas.width = 1080;
      canvas.height = 450 + 32 * visible.length;
      const context = canvas.getContext('2d');
      context.fillStyle = '#f1f6f1';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#fff';
      context.fillRect(32, 32, 1016, canvas.height - 64);

      function line(content, y, font, color = '#163e31') {
        context.font = font;
        context.fillStyle = color;
        context.fillText(content, 66, y, 940);
      }

      line('模型雷达 · OpenAI 模型目录核验快照', 91, 'bold 30px system-ui');
      line('根据 OpenAI 公开目录的 API 核验结果生成', 124, '17px system-ui');
      const when = new Intl.DateTimeFormat('zh-SG', {
        timeZone: 'Asia/Singapore', dateStyle: 'medium', timeStyle: 'medium'
      }).format(new Date(checkedAt));
      line('核验时间（SGT） ' + when, 172, '19px system-ui');
      line('核验前旗舰  ' + previous.flagship.name + ' / ' + previous.flagship.id, 212, '19px system-ui');
      line('核验后旗舰  ' + value.flagship.name + ' / ' + value.flagship.id, 242, '19px system-ui');
      line('本次目录变动', 294, 'bold 19px system-ui');
      visible.forEach((change, index) => line(change, 325 + index * 32, '19px system-ui'));
      const footer = 325 + visible.length * 32;
      if (changes.length > visible.length) line('另有 ' + (changes.length - visible.length) + ' 项，详见通知记录。', footer, '16px system-ui');
      line('目录来源  ' + sources.official.url, footer + 35, '16px monospace');
      line('响应 SHA-256  ' + sha256, footer + 64, '16px monospace');

      let png = canvas.toDataURL('image/png');
      for (const scale of [0.85, 0.7]) {
        if (png.length <= maxImageLength) break;
        const scaled = document.createElement('canvas');
        scaled.width = Math.round(canvas.width * scale);
        scaled.height = Math.round(canvas.height * scale);
        scaled.getContext('2d').drawImage(canvas, 0, 0, scaled.width, scaled.height);
        png = scaled.toDataURL('image/png');
      }
      if (!png.startsWith('data:image/png;base64,') || png.length > maxImageLength) throw new Error();
      const key = checkedAt + ':' + sha256;
      const image = { checkedAt, png, title: changes[0], count: changes.length };
      const sorted = Object.entries({ ...state.evidence, [key]: image })
        .sort((a, b) => b[1].checkedAt.localeCompare(a[1].checkedAt));
      state.evidence = Object.fromEntries(sorted.slice(0, maxEvidence));
      delete state.evidenceError;
      return true;
    } catch {
      state.evidenceError = '这次核验结果已记录，浏览器未能生成 PNG。';
    }
  }

  function merge(state, source, observation) {
    const value = observation.value;
    if (source === 'official') {
      const previous = state.catalog;
      const changes = [];
      if (previous && previous.flagship.id !== value.flagship.id) {
        note(state, source, observation, 'OpenAI 目录旗舰变更', '目录首列更新为 ' + value.flagship.name + '。');
        changes.push('目录首列：' + previous.flagship.id + ' → ' + value.flagship.id);
      }
      for (const watch of state.watches) {
        const exists = catalog => catalog.models.some(model => model.id === watch.id);
        if (previous && exists(previous) !== exists(value)) {
          const action = exists(value) ? ' 出现在公开目录' : ' 从公开目录移除';
          changes.push(watch.id + action);
          note(state, source, observation, watch.name + action,
            '此次核验的模型 ID 为 ' + watch.id + '。账户访问权限以官方说明为准。', watch.id);
        }
      }
      state.catalog = value;
      if (changes.length) return captureCatalog(state, observation, previous, changes);
    } else if (source === 'forecast') {
      if (state.forecast && ['date', 'start', 'end'].some(key => state.forecast[key] !== value[key])) {
        note(state, source, observation, target.name + ' 发布预测更新',
          'LLM Countdown 的参考日为 ' + value.date + '，窗口为 ' + value.start + ' 至 ' + value.end + '。', target.id);
      }
      state.forecast = value;
    } else {
      const prior = state.marketNotice;
      const best = value[0] ?? null;
      if (prior !== undefined && (best?.id !== prior?.id || (best && Math.abs(best.price - prior.price) >= 0.15))) {
        note(state, source, observation, 'Astra 6.3+ 预测市场变动',
          best ? '“' + best.label + '”的 Yes 报价为 ' + (best.price * 100).toFixed(1) + '¢。' : '该事件已无开放合约。',
          target.id);
        state.marketNotice = best;
      }
      if (state.marketNotice === undefined) state.marketNotice = best;
      state.market = value;
    }
  }

  async function scan(manual) {
    const initial = load();
    const now = Date.now();
    const due = keys.filter(source => {
      const last = Date.parse(initial.sources[source]?.attemptedAt) || 0;
      return now - last >= (manual ? 60 : intervals[source]) * 1000;
    });
    if (!due.length) return { ...initial, report: { attempted: 0, succeeded: 0 } };
    const results = await Promise.allSettled(due.map(async source => {
      const response = await fetch('/api/live?source=' + source, { signal: AbortSignal.timeout(18000), mode: 'same-origin' });
      if (response.status === 404) throw new Error('Vercel 数据接口尚未部署');
      if (!response.ok) throw new Error('暂时无法读取来源');
      const result = await response.json();
      if (result.source !== source || !result.checkedAt || !result.value) throw new Error('数据接口响应无效');
      return result;
    }));
    const state = load();
    const attemptedAt = new Date(now).toISOString();
    let succeeded = 0;
    let captured;
    const previousEvidence = state.evidence;
    for (const [index, source] of due.entries()) {
      const result = results[index];
      const previous = state.sources[source];
      if (result.status === 'fulfilled') succeeded++;
      if (previous?.attemptedAt > attemptedAt) continue;
      if (result.status === 'rejected') {
        state.sources[source] = { ...previous, status: 'error', attemptedAt, error: result.reason.message };
        continue;
      }
      const { value: _, ...metadata } = result.value;
      if (!previous?.checkedAt || previous.checkedAt < result.value.checkedAt) {
        captured = merge(state, source, result.value) || captured;
      }
      state.sources[source] = { ...metadata, status: 'ok', attemptedAt };
    }
    state.lastScan = new Date().toISOString();
    state.events.sort((a, b) => b.time.localeCompare(a.time));
    state.events = state.events.slice(0, 100);
    try {
      save(state);
    } catch (error) {
      if (!captured || error.name !== 'QuotaExceededError') throw error;
      state.evidence = previousEvidence;
      state.evidenceError = '浏览器存储已满，这次核验保留了通知和文案。';
      save(state);
    }
    return { ...state, report: { attempted: due.length, succeeded } };
  }

  return {
    async request(path, options) {
      if (path === '/api/state' || path === '/api/scan') {
        if (!querying) querying = scan(path === '/api/scan').finally(() => { querying = undefined; });
        return querying;
      }
      const state = load();
      if (path === '/api/watches' && options.method === 'POST') {
        const input = JSON.parse(options.body);
        const id = input.id.trim().toLowerCase();
        const name = input.name.trim();
        if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) || name.length > 80) throw new Error('请输入有效的 OpenAI 模型 ID');
        if (!state.watches.some(watch => watch.id === id)) state.watches.push({ id, name: name || id });
        return save(state);
      }
      const id = path.match(/^\/api\/watches\/([a-z0-9][a-z0-9._-]{0,79})$/)?.[1];
      if (id && id !== target.id && options.method === 'DELETE') {
        state.watches = state.watches.filter(watch => watch.id !== id);
        return save(state);
      }
      throw new Error('此功能需要常驻监测后台');
    }
  };
})();
