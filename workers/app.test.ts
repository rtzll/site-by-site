import { env } from 'cloudflare:workers'
import { Effect } from 'effect'
import { describe, expect, it } from 'vite-plus/test'

import { collectionHref, compareHref, homeHref, rankingHref } from '../app/routes.ts'
import { handleRequest, workerTracerLayer } from './app.ts'

const { ASSETS: assets } = env as unknown as { ASSETS: Fetcher }
const origin = 'https://site-by-site.test'

describe('worker SSR routes', () => {
  it('renders the browser-owned import shell on /', async () => {
    const response = await Effect.runPromise(
      handleRequest(new Request(new URL(homeHref(), origin)), assets),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('Compare websites side by side.')
    expect(html).toContain('Each choice builds a ranking stored only in this browser.')
    expect(html).not.toContain('class="app-header"')
    expect(html).not.toContain('—')
    expect(html).toContain('data-home-divider')
    expect(html).toContain('Drag the divider to inspect both sites')
    expect(html).toContain('studio.test')
    expect(html).toContain('fieldnotes.test')
    expect(html).toContain('>Demo<')
    expect(html).toContain('34 personal sites')
    expect(html).toContain('Library backup')
    expect(html).toContain('Restore backup')
    expect(html).toContain('https://rsms.me/inter/inter.css')
    expect(html).toContain('class="home-body"')
    expect(html).toContain('name="theme-color" content="#ffffff"')
    expect(html).toContain('href="/favicon.svg"')
    const image = 'https://site-by-site.christianrotzoll.com/social.jpg'
    expect(html).toContain(`property="og:image" content="${image}"`)
    expect(html).toContain(`name="twitter:image" content="${image}"`)
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
    expect(html).toContain('property="og:image:alt"')
    expect(html).toContain('<script type="application/json" id="state">')
  })

  it('renders collection views without knowing their contents', async () => {
    const collectionId = 'local-collection-id'
    await Promise.all(
      (
        [
          [collectionHref(collectionId), 'workspace-body', '#ffffff'],
          [compareHref(collectionId), 'comparison-body', '#111111'],
          [rankingHref(collectionId), 'workspace-body', '#ffffff'],
        ] as const
      ).map(async ([href, expectedBodyClass, expectedThemeColor]) => {
        const response = await Effect.runPromise(
          handleRequest(new Request(new URL(href, origin)), assets),
        )
        expect(response.status).toBe(200)
        const html = await response.text()
        expect(html).toContain('Opening your local library…')
        expect(html).not.toContain('property="og:image"')
        expect(html).toContain(`class="${expectedBodyClass}"`)
        expect(html).toContain(`name="theme-color" content="${expectedThemeColor}"`)
        expect(html).not.toContain('class="app-header"')
        expect(html).not.toMatch(/normalizedUrl|inputUrl|https:\/\/example\.com/)
      }),
    )
  })

  it('redirects /index.html permanently to /', async () => {
    const response = await Effect.runPromise(
      handleRequest(new Request(new URL('/index.html', origin)), assets),
    )
    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe(`${origin}/`)
  })

  it('returns 404 for unknown routes', async () => {
    const response = await Effect.runPromise(
      handleRequest(new Request(new URL('/missing-page', origin)), assets),
    )
    expect(response.status).toBe(404)
    expect(await response.text()).toContain('Page not found')
  })

  it('rejects POST requests so no server endpoint accepts imported URLs', async () => {
    const formData = new FormData()
    formData.set('urls', 'https://private.example')

    const response = await Effect.runPromise(
      handleRequest(
        new Request(new URL('/collections', origin), { method: 'POST', body: formData }),
        assets,
      ),
    )
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, HEAD')
  })

  it('supports HEAD requests with an empty body', async () => {
    const response = await Effect.runPromise(
      handleRequest(new Request(new URL('/', origin), { method: 'HEAD' }), assets),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })

  it('records and closes tracing spans for rendered routes', async () => {
    const events: string[] = []
    const attributes = new Map<string, Record<string, boolean | number | string>>()
    const tracing = {
      startSpan(name: string) {
        events.push(`start:${name}`)
        const spanAttributes: Record<string, boolean | number | string> = {}
        attributes.set(name, spanAttributes)
        return {
          setAttribute(key: string, value: boolean | number | string) {
            spanAttributes[key] = value
          },
          setStatus({ code }: TracingSpanStatus) {
            events.push(`${code}:${name}`)
          },
          end() {
            events.push(`end:${name}`)
          },
        }
      },
    }

    const response = await Effect.runPromise(
      handleRequest(new Request(new URL('/', origin)), assets).pipe(
        Effect.provide(workerTracerLayer(tracing)),
      ),
    )

    expect(response.status).toBe(200)
    expect(events).toEqual([
      'start:site-by-site.render',
      'ok:site-by-site.render',
      'end:site-by-site.render',
    ])
    expect(attributes.get('site-by-site.render')).toEqual({ route: 'Home' })
  })
})
