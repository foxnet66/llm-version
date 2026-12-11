import { createHash } from 'node:crypto';
import './snapshot.js';

const snapshot = globalThis.RADAR_SNAPSHOT;
const { official, forecast, market } = snapshot.sources;

function digest(raw) {
  return createHash('sha256').update(raw).digest('hex');
}

export async function download(url) {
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

async function checkSource(url, parse) {
  const raw = await download(url);
  return { value: parse(raw), sha256: digest(raw), checkedAt: new Date().toISOString() };
}

export const readers = {
  official: () => checkSource(official.url + '.md', readCatalog),
  forecast: () => checkSource(forecast.url, readForecast),
  market: () => checkSource(market.api, readMarket)
};
