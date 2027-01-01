import { Cause, Data, Effect, Exit, Layer, Option, Tracer } from 'effect'
import { Router } from 'effect/ui'
import { HtmlServer } from 'effect/ui/html'

import { LibraryServer } from '../app/data/library-queries.ts'
import { App, appProps } from '../app/root.ts'
import { AppRoute } from '../app/routes.ts'
import developmentTemplate from '../index.html?raw'

interface AppEnv {
  ASSETS: Fetcher
}

export interface WorkerTracing {
  readonly startSpan: (name: string) => {
    readonly end: () => void
    readonly setAttribute?: (key: string, value: boolean | number | string) => unknown
    readonly setStatus: (status: TracingSpanStatus) => void
  }
}

export function workerTracerLayer(tracing: WorkerTracing) {
  return Layer.succeed(
    Tracer.Tracer,
    Tracer.make({
      span(options) {
        const native = new Tracer.NativeSpan(options)
        const workerSpan = tracing.startSpan(options.name)
        const end = native.end.bind(native)
        native.end = (endTime, exit) => {
          end(endTime, exit)
          for (const [key, value] of native.attributes) {
            if (
              typeof value === 'boolean' ||
              typeof value === 'number' ||
              typeof value === 'string'
            ) {
              workerSpan.setAttribute?.(key, value)
            }
          }
          if (Exit.isSuccess(exit)) {
            workerSpan.setStatus({ code: 'ok' })
          } else if (!Cause.hasInterruptsOnly(exit.cause)) {
            workerSpan.setStatus({ code: 'error' })
          }
          workerSpan.end()
        }
        return native
      },
    }),
  )
}

class DocumentLoadError extends Data.TaggedError('DocumentLoadError')<{
  readonly cause: unknown
}> {}

let cachedDocument: Promise<string> | undefined

function getDocument(url: URL, assets: Fetcher) {
  if (import.meta.env.DEV) {
    return Promise.resolve(
      developmentTemplate.replace(
        '</head>',
        '<script type="module" src="/@vite/client"></script></head>',
      ),
    )
  }

  if (!cachedDocument) {
    cachedDocument = assets
      .fetch(new URL('/index.html', url))
      .then((response) => {
        if (!response.ok) {
          throw new Error(`Unable to load the built HTML template (${response.status})`)
        }
        return response.text()
      })
      .catch((error) => {
        cachedDocument = undefined
        throw error
      })
  }
  return cachedDocument
}

export function handleRequest(request: Request, assets: Fetcher) {
  const url = new URL(request.url)
  return Effect.gen(function* () {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
    }

    const requestPath = url.pathname + url.search
    const resolved = AppRoute.resolve(requestPath)
    if (Option.isNone(resolved)) {
      return new Response('Not Found', { status: 404 })
    }

    const { invalid, notFound, redirected, route } = resolved.value
    if (redirected || invalid.length > 0) {
      const target = new URL(AppRoute.print(route), url)
      return Response.redirect(target, invalid.length > 0 ? 302 : 301)
    }

    const status = notFound ? 404 : 200
    const template = yield* Effect.tryPromise({
      try: () => getDocument(url, assets),
      catch: (cause) => new DocumentLoadError({ cause }),
    })
    const page = yield* HtmlServer.renderToHtml(App, appProps, { budget: 0 }).pipe(
      Effect.provide(
        Layer.mergeAll(Router.static({ routes: AppRoute, url: requestPath }), LibraryServer),
      ),
      Effect.withSpan('site-by-site.render', {
        attributes: { route: route._tag },
      }),
    )

    return new Response(request.method === 'HEAD' ? null : HtmlServer.document(template, page), {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
      },
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logError('Site by Site request failed', cause).pipe(
        Effect.as(new Response('Internal Server Error', { status: 500 })),
      ),
    ),
    Effect.annotateLogs({ path: url.pathname }),
  )
}

export default {
  fetch(request: Request, env: AppEnv, ctx: ExecutionContext) {
    const { tracing } = ctx
    const requestTracing = tracing?.getActiveSpan()?.isTraced ? tracing : undefined
    const effect = handleRequest(request, env.ASSETS)
    return Effect.runPromise(
      requestTracing ? Effect.provide(effect, workerTracerLayer(requestTracing)) : effect,
    )
  },
} satisfies ExportedHandler<AppEnv>
