import 'fake-indexeddb/auto'
import { Router } from '@effect/ui'
import { Html, type HtmlHead, HtmlServer } from '@effect/ui/html'
import { HtmlLocator, HtmlPlay } from '@effect/ui/html/testing'
import { Locator, TestHost } from '@effect/ui/testing'
import { Effect, Layer } from 'effect'
import { describe, expect, it } from 'vite-plus/test'

import { LocalLibraryServer, makeLocalLibraryLayer } from './data/library-service.ts'
import { openLocalLibrary } from './data/local-library.ts'
import { App, appProps } from './root.ts'
import { AppRoute, collectionHref, compareHref, rankingHref } from './routes.ts'

const noopHtmlHost = Layer.succeed(Html.Host, {
  blur: () => undefined,
  focus: () => undefined,
  measure: () => ({ bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0, x: 0, y: 0 }),
  requestSubmit: () => false,
  scrollIntoView: () => undefined,
  select: () => undefined,
  showPicker: () => false,
})

async function makeTestLibrary() {
  return openLocalLibrary({
    databaseName: `site-by-site-ui-${crypto.randomUUID()}`,
    random: () => 0,
  })
}

function waitUntil(check: () => boolean) {
  return Effect.gen(function* () {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      yield* TestHost.settle
      if (check()) {
        return
      }
      yield* Effect.sleep('10 millis')
    }
    throw new Error('Timed out waiting for IndexedDB command to settle')
  })
}

describe('Site by Site Effect UI app', () => {
  it.each([
    ['/', 'home-body', '#ffffff', 'Site by Site · Rank website inspiration'],
    ['/collections/demo-id', 'workspace-body', '#ffffff', 'Collection · Site by Site'],
    ['/collections/demo-id/compare', 'comparison-body', '#111111', 'Compare · Site by Site'],
    ['/collections/demo-id/ranking', 'workspace-body', '#ffffff', 'Ranking · Site by Site'],
  ])(
    'maintains SSR head and document attributes for %s',
    async (url, expectedBodyClass, expectedThemeColor, expectedTitle) => {
      const rendered = await Effect.runPromise(
        HtmlServer.renderToHtml(App, appProps).pipe(
          Effect.provide(
            Layer.mergeAll(Router.static({ routes: AppRoute, url }), LocalLibraryServer),
          ),
        ),
      )

      expect(rendered.htmlAttributes).toContain('lang="en"')
      expect(rendered.bodyAttributes).toContain(`class="${expectedBodyClass}"`)
      expect(rendered.head).toContain(`<title data-eui>${expectedTitle}</title>`)
      expect(rendered.head).toContain(`name="theme-color" content="${expectedThemeColor}"`)

      const library = await makeTestLibrary()
      const clientHead = await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, appProps)
          return play.root.head<HtmlHead.HtmlHead>()
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              noopHtmlHost,
              Router.memory({ routes: AppRoute, url }),
              makeLocalLibraryLayer(library),
            ),
          ),
        ),
      )

      expect(clientHead.html.lang).toBe('en')
      expect(clientHead.body.class).toContain(expectedBodyClass)
      expect(clientHead.title).toBe(expectedTitle)
    },
  )

  it('creates a pasted collection on Home, navigates to Compare, records a vote, and shows Ranking', async () => {
    const library = await makeTestLibrary()
    const layers = Layer.mergeAll(
      TestHost.layer(),
      noopHtmlHost,
      Router.memory({ routes: AppRoute, url: '/' }),
      makeLocalLibraryLayer(library),
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps)
        const router = yield* Router.Router

        yield* play.expect(Locator.text('Compare websites side by side.')).toExist()
        yield* waitUntil(
          () =>
            play.root.get(HtmlLocator.role('button', { name: 'Start comparing' })).attrs
              ?.disabled === undefined,
        )

        const textarea = play.root.get(Locator.tag('textarea'))
        Locator.fire(textarea, 'input', {
          value: 'https://alpha.test\nhttps://beta.test',
          composing: false,
          inputType: 'insertText',
          selectionStart: 37,
          selectionEnd: 37,
        })
        yield* TestHost.settle

        const form = play.root.get(Locator.tag('form'))
        Locator.fire(form, 'submit', {
          fields: { urls: 'https://alpha.test\nhttps://beta.test' },
          entries: [['urls', 'https://alpha.test\nhttps://beta.test']],
        })
        yield* waitUntil(() => /^\/collections\/[^/]+\/compare$/.test(router.location().url))
        yield* waitUntil(
          () => play.root.all(HtmlLocator.role('button', { name: 'Left' })).length > 0,
        )

        expect(router.location().url).toMatch(/^\/collections\/[^/]+\/compare$/)
        yield* play.expect(HtmlLocator.role('button', { name: 'Left' })).toExist()

        yield* play.click(HtmlLocator.role('button', { name: 'Left' }))
        yield* waitUntil(() => play.root.all(Locator.text('Choice saved')).length > 0)

        yield* play.expect(Locator.text('Choice saved')).toExist()

        const collections = yield* Effect.promise(() => library.listCollections())
        expect(collections).toHaveLength(1)
        const collectionId = collections[0]!.id
        expect(collections[0]!.comparisonCount).toBe(1)

        yield* router.navigate(collectionHref(collectionId))
        yield* waitUntil(() => play.root.all(Locator.text('Untitled collection')).length > 0)
        yield* play.expect(Locator.text('Untitled collection')).toExist()

        yield* router.navigate(rankingHref(collectionId))
        yield* waitUntil(() => play.root.all(Locator.tag('table')).length > 0)
        yield* play.expect(Locator.tag('table')).toExist()
        yield* play.expect(Locator.text('alpha.test')).toExist()
        yield* play.expect(Locator.text('beta.test')).toExist()
      }).pipe(Effect.scoped, Effect.provide(layers)),
    )
  })

  it('opens the bundled demo collection without duplicating it', async () => {
    const library = await makeTestLibrary()
    const layers = Layer.mergeAll(
      TestHost.layer(),
      noopHtmlHost,
      Router.memory({ routes: AppRoute, url: '/' }),
      makeLocalLibraryLayer(library),
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps)
        const router = yield* Router.Router

        yield* waitUntil(
          () =>
            play.root.get(HtmlLocator.role('button', { name: 'Open demo' })).attrs?.disabled ===
            undefined,
        )
        yield* play.click(HtmlLocator.role('button', { name: 'Open demo' }))
        yield* waitUntil(() => /^\/collections\/[^/]+\/compare$/.test(router.location().url))
        expect(router.location().url).toMatch(/^\/collections\/[^/]+\/compare$/)

        yield* router.navigate('/')
        yield* waitUntil(() => play.root.all(Locator.text('Personal sites demo')).length > 0)
        yield* play.expect(Locator.text('Personal sites demo')).toExist()

        yield* play.click(HtmlLocator.role('button', { name: 'Open demo' }))
        yield* waitUntil(() => /^\/collections\/[^/]+\/compare$/.test(router.location().url))

        const collections = yield* Effect.promise(() => library.listCollections())
        expect(collections).toHaveLength(1)
        expect(collections[0]!.websiteCount).toBe(34)
      }).pipe(Effect.scoped, Effect.provide(layers)),
    )
  })

  it('renders missing collection states across collection, compare, and ranking routes', async () => {
    const library = await makeTestLibrary()

    for (const url of [
      collectionHref('missing-id'),
      compareHref('missing-id'),
      rankingHref('missing-id'),
    ]) {
      const layers = Layer.mergeAll(
        TestHost.layer(),
        noopHtmlHost,
        Router.memory({ routes: AppRoute, url }),
        makeLocalLibraryLayer(library),
      )

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, appProps)
          yield* waitUntil(() => play.root.all(Locator.text('Collection not found')).length > 0)
          yield* play.expect(Locator.text('Collection not found')).toExist()
          yield* play.expect(HtmlLocator.role('link', { name: 'Return home' })).toExist()
        }).pipe(Effect.scoped, Effect.provide(layers)),
      )
    }
  })
})
