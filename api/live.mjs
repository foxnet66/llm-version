import { readers } from '../sources.mjs';

const intervals = { official: 60, forecast: 1800, market: 300 };

export async function GET(request) {
  const url = new URL(request.url);
  const source = url.searchParams.get('source');
  if (!Object.hasOwn(readers, source) || url.search !== '?source=' + source) {
    return Response.json({ error: '来源无效' }, { status: 400 });
  }
  try {
    const observation = await readers[source]();
    return Response.json({ source, interval: intervals[source], ...observation }, {
      headers: {
        'Cache-Control': 'public, max-age=0',
        'Vercel-CDN-Cache-Control': 'public, s-maxage=' + intervals[source]
      }
    });
  } catch (error) {
    console.error('Source check failed:', source, error.message);
    return Response.json({ source, error: '暂时无法读取来源' }, {
      status: 502, headers: { 'Vercel-CDN-Cache-Control': 'public, s-maxage=30' }
    });
  }
}
