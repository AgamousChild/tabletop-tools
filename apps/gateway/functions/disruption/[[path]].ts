/**
 * Serves Micah's tournament prep pages from R2 (bucket `tabletop-tools-brain`,
 * prefix `disruption/`). Content is uploaded out-of-band with
 * `wrangler r2 object put --remote`; per the Data Boundary, the GW-derived
 * images live only in R2 — this route is the only thing in the repo.
 */
interface Env {
  SITE_DOCS: R2Bucket
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  css: 'text/css',
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url)
  let key = url.pathname.replace(/^\/disruption\/?/, '')
  if (key === '' || key.endsWith('/')) key += 'index.html'
  const obj = await context.env.SITE_DOCS.get(`disruption/${key}`)
  if (!obj) return new Response('Not found', { status: 404 })
  const ext = key.split('.').pop() ?? ''
  const isAsset = key.startsWith('assets/')
  return new Response(obj.body, {
    headers: {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': isAsset ? 'public, max-age=86400' : 'no-cache',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  })
}
