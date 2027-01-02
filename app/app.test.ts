import 'fake-indexeddb/auto'
import { Deferred, Effect, Layer, PubSub, Stream } from 'effect'
import { Router } from 'effect/ui'
import { Html, type HtmlHead, HtmlServer } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay, TestFiles } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'
import { assert, describe, expect, it, vi } from 'vite-plus/test'

import {
  CollectionQuery,
  CollectionsQuery,
  ComparisonQuery,
  LibraryServer,
  LibrarySync,
  RankingQuery,
  RenameCollection,
  makeLibraryLayer,
} from './data/library-queries.ts'
import { LocalLibrary } from './data/local-library.ts'
import type { CollectionSummary, RankingSnapshot } from './domain/library.ts'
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

function makeTestDbLayer() {
  return LocalLibrary.layer({
    databaseName: `site-by-site-ui-${crypto.randomUUID()}`,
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
    throw new Error('Timed out waiting for async IndexedDB query to settle')
  })
}

const sampleCollection: CollectionSummary = {
  id: 'col-1',
  name: 'Reference sites',
  sourceType: 'paste',
  websiteCount: 2,
  availableCount: 2,
  unavailableCount: 0,
  comparisonCount: 1,
  undoActionId: null,
  revision: 'revision-1',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}

const sampleRanking: RankingSnapshot = {
  collection: sampleCollection,
  ranking: [
    {
      id: 'site-1',
      collectionId: 'col-1',
      inputUrl: 'https://alpha.test',
      normalizedUrl: 'https://alpha.test/',
      domain: 'alpha.test',
      title: null,
      status: 'ready',
      rating: 1020,
      comparisons: 1,
      wins: 1,
      losses: 0,
      skips: 0,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ],
}

describe('Site by Site Effect UI app', () => {
  it.each([
    ['/', 'home-body', '#ffffff', 'Site by Site · Rank website inspiration'],
    ['/collections/demo-id', 'workspace-body', '#ffffff', 'Collection · Site by Site'],
    ['/collections/demo-id/compare', 'comparison-body', '#111111', 'Compare · Site by Site'],
    ['/collections/demo-id/ranking', 'workspace-body', '#ffffff', 'Ranking · Site by Site'],
  ])(
    'renders SSR shell with budget: 0, zero leaked queries, and matching head for %s',
    async (url, expectedBodyClass, expectedThemeColor, expectedTitle) => {
      const rendered = await Effect.runPromise(
        HtmlServer.renderToHtml(App, appProps, { budget: 0 }).pipe(
          Effect.provide(Layer.mergeAll(Router.static({ routes: AppRoute, url }), LibraryServer)),
        ),
      )

      const serialized = JSON.parse(HtmlServer.serializeState(rendered.state)) as Record<
        string,
        unknown
      >
      expect(serialized['~query']).toEqual({})
      expect(rendered.htmlAttributes).toContain('lang="en"')
      expect(rendered.bodyAttributes).toContain(`class="${expectedBodyClass}"`)
      expect(rendered.head).toContain(`<title data-eui>${expectedTitle}</title>`)
      expect(rendered.head).toContain(`name="theme-color" content="${expectedThemeColor}"`)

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
              makeLibraryLayer(makeTestDbLayer()),
            ),
          ),
        ),
      )

      expect(clientHead.html.lang).toBe('en')
      expect(clientHead.body.class).toContain(expectedBodyClass)
      expect(clientHead.title).toBe(expectedTitle)
    },
  )

  it('prefetches collection and ranking queries on link intent and serves navigation from cache', async () => {
    const fetchCollections = vi.fn(() => Effect.succeed([sampleCollection]))
    const fetchCollection = vi.fn(() => Effect.succeed(sampleCollection))
    const fetchRanking = vi.fn(() => Effect.succeed(sampleRanking))
    const fetchComparison = vi.fn(() =>
      Effect.succeed({ collection: sampleCollection, pair: null }),
    )

    const testLayers = Layer.mergeAll(
      makeLibraryLayer(LocalLibrary.server),
      TestHost.layer(),
      noopHtmlHost,
      Router.memory({ routes: AppRoute, url: '/' }),
      CollectionsQuery.toLayer(fetchCollections),
      CollectionQuery.toLayer(fetchCollection),
      RankingQuery.toLayer(fetchRanking),
      ComparisonQuery.toLayer(fetchComparison),
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps)
        const router = yield* Router.Router

        yield* play.expect(Locator.text('Reference sites')).toExist()
        expect(fetchCollections).toHaveBeenCalledTimes(1)
        expect(fetchCollection).toHaveBeenCalledTimes(0)

        // Hover/focus intent prefetches CollectionQuery before clicking.
        yield* router.intent(collectionHref('col-1'))
        yield* TestHost.settle
        expect(fetchCollection).toHaveBeenCalledTimes(1)

        // Navigating to the collection reuses the prefetched entry without refetching.
        yield* router.navigate(collectionHref('col-1'))
        yield* play.expect(HtmlLocator.role('heading', { name: 'Reference sites' })).toExist()
        expect(fetchCollection).toHaveBeenCalledTimes(1)

        // Intent on Ranking prefetches RankingQuery before navigation.
        yield* router.intent(rankingHref('col-1'))
        yield* TestHost.settle
        expect(fetchRanking).toHaveBeenCalledTimes(1)

        yield* router.navigate(rankingHref('col-1'))
        yield* play.expect(Locator.text('alpha.test')).toExist()
        expect(fetchRanking).toHaveBeenCalledTimes(1)
      }).pipe(Effect.scoped, Effect.provide(testLayers)),
    )
  })

  it('applies optimistic rename immediately while RenameCollection is in flight', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<CollectionSummary | null>()
        const layers = Layer.mergeAll(
          makeLibraryLayer(LocalLibrary.server),
          TestHost.layer(),
          noopHtmlHost,
          Router.memory({ routes: AppRoute, url: collectionHref('col-1') }),
          CollectionQuery.toLayer(() => Effect.succeed(sampleCollection)),
          RankingQuery.toLayer(() => Effect.succeed(sampleRanking)),
          RenameCollection.toLayer(() => Deferred.await(gate)),
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, appProps)

          yield* play.expect(HtmlLocator.role('heading', { name: 'Reference sites' })).toExist()

          const input = play.root.get(HtmlLocator.label('Collection name'))
          Locator.fire(input, 'input', {
            value: 'Favorite studios',
            composing: false,
            inputType: 'insertText',
            selectionStart: 16,
            selectionEnd: 16,
          })
          yield* TestHost.settle

          const [renameForm] = play.root.all(Locator.tag('form'))
          assert.isDefined(renameForm)
          Locator.fire(renameForm, 'submit', {
            fields: { name: 'Favorite studios' },
            entries: [['name', 'Favorite studios']],
          })
          yield* TestHost.settle

          // Heading updates optimistically before RenameCollection resolves!
          yield* play.expect(HtmlLocator.role('heading', { name: 'Favorite studios' })).toExist()

          yield* Deferred.succeed(gate, { ...sampleCollection, name: 'Favorite studios' })
          yield* TestHost.settle
          yield* play.expect(HtmlLocator.role('heading', { name: 'Favorite studios' })).toExist()
        }).pipe(Effect.scoped, Effect.provide(layers))
      }),
    )
  })

  it('exports a JSON backup through HtmlFiles.download verifiable via TestFiles', async () => {
    const dbLayer = makeTestDbLayer()
    const layers = Layer.mergeAll(
      TestHost.layer(),
      noopHtmlHost,
      TestFiles.layer,
      Router.memory({ routes: AppRoute, url: '/' }),
      makeLibraryLayer(dbLayer),
      dbLayer,
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        yield* library.createCollection({
          name: 'Exportable',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
          ],
        })

        const play = yield* HtmlPlay.make(App, appProps)
        yield* waitUntil(() => play.root.all(Locator.text('Exportable')).length > 0)

        yield* play.click(HtmlLocator.role('button', { name: 'Export backup' }))
        yield* waitUntil(() => true)
        yield* Effect.sleep('30 millis')
        yield* TestHost.settle

        const downloaded = yield* TestFiles.downloads
        expect(downloaded).toHaveLength(1)
        const [backup] = downloaded
        assert.isDefined(backup)
        expect(backup.name).toMatch(/^site-by-site-\d{4}-\d{2}-\d{2}\.json$/)
        const payload = JSON.parse(yield* Effect.promise(() => backup.text())) as {
          format: string
          collections: { name: string }[]
        }
        expect(payload.format).toBe('site-by-site-library')
        expect(payload.collections[0]?.name).toBe('Exportable')
      }).pipe(Effect.scoped, Effect.provide(layers)),
    )
  })

  it('creates a pasted collection on Home, navigates to Compare, records a vote, exports Ranking, and deletes it', async () => {
    const dbLayer = makeTestDbLayer()
    const layers = Layer.mergeAll(
      TestHost.layer(),
      noopHtmlHost,
      TestFiles.layer,
      Router.memory({ routes: AppRoute, url: '/' }),
      makeLibraryLayer(dbLayer),
      dbLayer,
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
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

        yield* play.click(HtmlLocator.role('button', { name: 'Left' }))
        yield* waitUntil(() => play.root.all(Locator.text('Choice saved')).length > 0)

        const collections = yield* library.listCollections
        expect(collections).toHaveLength(1)
        const [collection] = collections
        assert.isDefined(collection)
        const collectionId = collection.id
        expect(collection.comparisonCount).toBe(1)

        yield* router.navigate(collectionHref(collectionId))
        yield* waitUntil(() => play.root.all(Locator.text('Untitled collection')).length > 0)

        yield* router.navigate(rankingHref(collectionId))
        yield* waitUntil(() => play.root.all(Locator.tag('table')).length > 0)
        yield* play.expect(Locator.text('alpha.test')).toExist()
        yield* play.expect(Locator.text('beta.test')).toExist()

        yield* play.click(HtmlLocator.role('button', { name: 'Export ranking as Markdown' }))
        yield* play.click(HtmlLocator.role('button', { name: 'Export ranking as CSV' }))
        yield* TestHost.settle
        const downloads = yield* TestFiles.downloads
        expect(downloads.map((file) => file.name)).toEqual([
          'untitled-collection-ranking.md',
          'untitled-collection-ranking.csv',
        ])
        const [markdown, csv] = downloads
        assert.isDefined(markdown)
        assert.isDefined(csv)
        expect(yield* Effect.promise(() => markdown.text())).toContain('# Untitled collection')
        expect(yield* Effect.promise(() => csv.text())).toContain(
          'rank,domain,url,score,comparisons,wins,losses,skips,status',
        )

        yield* router.navigate(collectionHref(collectionId))
        // The native details disclosure is exercised in the browser suite.
        const deleteButton = HtmlLocator.role('button', { name: 'Delete collection', hidden: true })
        yield* waitUntil(() => play.root.all(deleteButton).length > 0)
        yield* play.click(deleteButton)
        yield* waitUntil(() => router.location().url === '/')
        expect(yield* library.listCollections).toEqual([])
      }).pipe(Effect.scoped, Effect.provide(layers)),
    )
  })

  it('refreshes active queries immediately when another tab broadcasts a library change', async () => {
    const dbLayer = makeTestDbLayer()
    const pubsub = await Effect.runPromise(PubSub.unbounded<void>())
    const syncLayer = Layer.succeed(LibrarySync, {
      notify: Effect.void,
      changes: Stream.fromPubSub(pubsub),
    })
    const layers = Layer.mergeAll(
      TestHost.layer(),
      noopHtmlHost,
      Router.memory({ routes: AppRoute, url: '/' }),
      dbLayer,
      makeLibraryLayer(dbLayer, syncLayer),
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const router = yield* Router.Router
        const created = yield* library.createCollection({
          name: 'Cross-tab test',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
          ],
        })
        const initialPair = yield* library.getNextPair(created.id)
        expect(initialPair).not.toBeNull()

        const play = yield* HtmlPlay.make(App, appProps)
        yield* router.navigate(compareHref(created.id))
        yield* waitUntil(() => play.root.all(Locator.text('0 comparisons')).length > 0)

        // Simulate another browser tab recording a choice directly in IndexedDB and broadcasting.
        yield* library.recordChoice({
          collectionId: created.id,
          pairId: initialPair!.id,
          choice: 'left',
        })
        yield* PubSub.publish(pubsub, undefined)

        yield* waitUntil(() => play.root.all(Locator.text('1 comparison')).length > 0)
      }).pipe(Effect.scoped, Effect.provide(layers)),
    )
  })

  it('renders missing collection states across collection, compare, and ranking routes', async () => {
    const urls = [
      collectionHref('missing-id'),
      compareHref('missing-id'),
      rankingHref('missing-id'),
    ]

    await Promise.all(
      urls.map((url) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(App, appProps)
            yield* waitUntil(() => play.root.all(Locator.text('Collection not found')).length > 0)
            yield* play.expect(HtmlLocator.role('link', { name: 'Return home' })).toExist()
          }).pipe(
            Effect.scoped,
            Effect.provide(
              Layer.mergeAll(
                TestHost.layer(),
                noopHtmlHost,
                Router.memory({ routes: AppRoute, url }),
                makeLibraryLayer(makeTestDbLayer()),
              ),
            ),
          ),
        ),
      ),
    )
  })
})
