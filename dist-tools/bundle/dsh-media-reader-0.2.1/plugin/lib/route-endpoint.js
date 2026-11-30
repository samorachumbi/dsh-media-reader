/**
 * GET /media-reader/route — whether the model the composer is using can accept an image.
 *
 * Why this endpoint exists: the client half has to decide, synchronously, whether to CLAIM a dropped file
 * (preventDefault + stopPropagation, so the harness never turns it into an attachment) or to let it through (so a
 * vision route keeps the real image block). Getting that wrong in one direction is cosmetic — a vision route gets
 * text instead of pixels. Getting it wrong in the other direction breaks sending: on a text-only route the harness
 * attaches the image, the adapter refuses it, and the user cannot send the message at all.
 *
 * So the browser asks once per provider/model, caches the answer, and treats "unknown" as "claim".
 */
import { resolveRouteModality } from './route.js'

const ROUTE = '/media-reader/route'
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/u

function json(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  })
  res.end(JSON.stringify(payload))
}

export function registerRouteEndpoint(ctx) {
  const webServer = ctx.get('webServer')
  if (webServer === undefined) return

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: ROUTE,
    handler: async (req, res) => {
      try {
        const host = String(req.headers.host ?? '')
        if (!LOOPBACK.test(host)) return json(res, 403, { ok: false, error: 'forbidden host' })
        if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
        const url = new URL(req.url ?? ROUTE, `http://${host}`)
        const verdict = await resolveRouteModality(
          ctx,
          String(url.searchParams.get('provider') ?? ''),
          String(url.searchParams.get('model') ?? '')
        )
        // canSeeImages: null means "unknown", and the client treats unknown as claim. Never invent a boolean.
        return json(res, 200, { ok: true, ...verdict })
      } catch (error) {
        return json(res, 500, { ok: false, error: String(error?.message ?? error).slice(0, 200) })
      }
    }
  }), 'media-reader: route modality endpoint')
}
