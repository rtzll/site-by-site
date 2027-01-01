import { Clock, Context, DateTime, Effect, Layer, Queue, Random, Schema, Stream } from 'effect'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import { Command, Query } from 'effect/ui'
import { HtmlFiles } from 'effect/ui/html'

import {
  CollectionSummary,
  ComparisonSnapshot,
  ImportedUrl,
  LibraryError,
  LibraryRevision,
  LocalLibraryExport,
  RankingSnapshot,
  RestoreSummary,
  SourceType,
  VoteChoice,
} from '../domain/library.ts'
import { extractUrls } from '../utils/urls.ts'
import { demoCollectionName, demoWebsiteUrls } from './demo-websites.ts'
import { LocalLibrary } from './local-library.ts'

const LIBRARY_SYNC_CHANNEL = 'site-by-site-library'

export class LibrarySync extends Context.Service<
  LibrarySync,
  {
    readonly notify: Effect.Effect<void>
    readonly changes: Stream.Stream<void>
  }
>()('site-by-site/LibrarySync') {
  static readonly noop = Layer.succeed(LibrarySync, {
    notify: Effect.void,
    changes: Stream.never,
  })

  static readonly browser = Layer.effect(
    LibrarySync,
    Effect.gen(function* () {
      const tabId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? uuidV4Unsafe()
          : `${yield* Clock.currentTimeMillis}-${yield* Random.next}`

      const notify = Effect.sync(() => {
        if (typeof BroadcastChannel === 'undefined') {
          return
        }
        try {
          const channel = new BroadcastChannel(LIBRARY_SYNC_CHANNEL)
          // oxlint-disable-next-line unicorn/require-post-message-target-origin
          channel.postMessage({ sender: tabId })
          channel.close()
        } catch {
          // Ignore environments where BroadcastChannel is unavailable or restricted.
        }
      })

      const changes: Stream.Stream<void> = Stream.callback((queue) => {
        const onMessage = (event: MessageEvent<{ readonly sender?: string } | null>) => {
          if (event.data?.sender === tabId) {
            return
          }
          Queue.offerUnsafe(queue, undefined)
        }

        return Effect.gen(function* () {
          if (typeof BroadcastChannel === 'undefined') {
            return yield* Effect.never
          }
          const channel = new BroadcastChannel(LIBRARY_SYNC_CHANNEL)
          channel.addEventListener('message', onMessage)
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              channel.removeEventListener('message', onMessage)
              channel.close()
            }),
          )
          return yield* Effect.never
        })
      })

      return { notify, changes }
    }),
  )
}

const requestPersistentStorage = Effect.promise(async () => {
  try {
    await navigator.storage?.persist?.()
  } catch {
    // Persistence is a browser policy decision; the collection is already saved.
  }
})

// ---------------------------------------------------------------------------
// Queries — short staleTime keeps Router.prefetch warm while refreshing on
// reopen/visibility changes, paired with BroadcastChannel cross-tab sync
// ---------------------------------------------------------------------------

export class CollectionsQuery extends Query.Service<CollectionsQuery>()('library/Collections', {
  success: Schema.Array(CollectionSummary),
  error: LibraryError,
  staleTime: '1 second',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      return () => library.listCollections
    }),
  )
}

export class CollectionQuery extends Query.Service<CollectionQuery>()('library/Collection', {
  args: { collectionId: Schema.String },
  success: Schema.NullOr(CollectionSummary),
  error: LibraryError,
  staleTime: '1 second',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      return ({ collectionId }: { readonly collectionId: string }) =>
        library.getCollection(collectionId)
    }),
  )
}

export class RankingQuery extends Query.Service<RankingQuery>()('library/Ranking', {
  args: { collectionId: Schema.String },
  success: RankingSnapshot,
  error: LibraryError,
  staleTime: '1 second',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      return ({ collectionId }: { readonly collectionId: string }) =>
        Effect.gen(function* () {
          const collection = yield* library.getCollection(collectionId)
          const ranking = collection ? yield* library.getRanking(collectionId) : []
          return { collection, ranking }
        })
    }),
  )
}

export class ComparisonQuery extends Query.Service<ComparisonQuery>()('library/Comparison', {
  args: { collectionId: Schema.String },
  success: ComparisonSnapshot,
  error: LibraryError,
  staleTime: '1 second',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      return ({ collectionId }: { readonly collectionId: string }) =>
        Effect.gen(function* () {
          const collection = yield* library.getCollection(collectionId)
          const pair = collection ? yield* library.getNextPair(collection.id) : null
          return { collection, pair }
        })
    }),
  )
}

// ---------------------------------------------------------------------------
// Mutation Commands — declarative cache invalidation, optimistic updates, writes
// ---------------------------------------------------------------------------

export class CreateCollection extends Command.Service<CreateCollection>()(
  'library/CreateCollection',
  {
    args: {
      name: Schema.optional(Schema.String),
      sourceType: SourceType,
      websites: Schema.Array(ImportedUrl),
    },
    group: ['sourceType'],
    success: CollectionSummary,
    error: LibraryError,
    invalidates: () => [CollectionsQuery],
    writes: (created) => [CollectionQuery.set({ collectionId: created.id }, created)],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        name,
        sourceType,
        websites,
      }: {
        readonly name?: string | undefined
        readonly sourceType: SourceType
        readonly websites: readonly ImportedUrl[]
      }) =>
        library
          .createCollection({
            ...(name !== undefined ? { name } : {}),
            sourceType,
            websites,
          })
          .pipe(
            Effect.tap(() => sync.notify),
            Effect.tap(() => requestPersistentStorage),
          )
    }),
  )
}

export class OpenDemoCollection extends Command.Service<OpenDemoCollection>()(
  'library/OpenDemoCollection',
  {
    success: CollectionSummary,
    error: LibraryError,
    invalidates: () => [CollectionsQuery],
    writes: (demo) => [CollectionQuery.set({ collectionId: demo.id }, demo)],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return () =>
        Effect.gen(function* () {
          const collections = yield* library.listCollections
          const existing = collections.find((saved) => saved.sourceType === 'demo')
          const demo =
            existing ??
            (yield* library.createCollection({
              name: demoCollectionName,
              sourceType: 'demo',
              websites: extractUrls(demoWebsiteUrls.join('\n')),
            }))
          if (!existing) {
            yield* sync.notify
          }
          yield* requestPersistentStorage
          return demo
        })
    }),
  )
}

export class ExportBackup extends Command.Service<ExportBackup>()('library/ExportBackup', {
  success: Schema.Void,
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const clock = yield* Clock.Clock
      return () =>
        Effect.gen(function* () {
          const backup = yield* library.exportData
          const timestamp = yield* clock.currentTimeMillis
          const filename = `site-by-site-${DateTime.formatIso(DateTime.makeUnsafe(timestamp)).slice(0, 10)}.json`
          const json = yield* Schema.encodeEffect(
            Schema.fromJsonString(Schema.Unknown, { space: 2 }),
          )(backup).pipe(Effect.orDie)
          yield* HtmlFiles.download(new File([json], filename, { type: 'application/json' }))
        })
    }),
  )
}

export class RestoreBackup extends Command.Service<RestoreBackup>()('library/RestoreBackup', {
  args: { backup: LocalLibraryExport, expected: LibraryRevision },
  success: RestoreSummary,
  error: LibraryError,
  invalidates: () => [CollectionsQuery, CollectionQuery, RankingQuery, ComparisonQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        backup,
        expected,
      }: {
        readonly backup: LocalLibraryExport
        readonly expected: LibraryRevision
      }) =>
        library.restoreData(backup, expected).pipe(
          Effect.tap(() => sync.notify),
          Effect.tap(() => requestPersistentStorage),
        )
    }),
  )
}

export class RenameCollection extends Command.Service<RenameCollection>()(
  'library/RenameCollection',
  {
    args: { collectionId: Schema.String, name: Schema.String },
    success: Schema.NullOr(CollectionSummary),
    error: LibraryError,
    optimistic: ({ collectionId, name }) => [
      CollectionQuery.patch({ collectionId }, (current) => {
        const trimmed = name.trim().slice(0, 80)
        return current && trimmed ? { ...current, name: trimmed } : current
      }),
    ],
    invalidates: ({ collectionId }) => [
      CollectionsQuery,
      CollectionQuery.entry({ collectionId }),
      RankingQuery.entry({ collectionId }),
      ComparisonQuery.entry({ collectionId }),
    ],
    writes: (updated, { collectionId }) => [CollectionQuery.set({ collectionId }, updated)],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({ collectionId, name }: { readonly collectionId: string; readonly name: string }) =>
        library.renameCollection(collectionId, name).pipe(Effect.tap(() => sync.notify))
    }),
  )
}

export class DeleteCollection extends Command.Service<DeleteCollection>()(
  'library/DeleteCollection',
  {
    args: { collectionId: Schema.String },
    success: Schema.Array(CollectionSummary),
    error: LibraryError,
    optimistic: ({ collectionId }) => [
      CollectionsQuery.patch({}, (collections) =>
        collections.filter((collection) => collection.id !== collectionId),
      ),
    ],
    invalidates: ({ collectionId }) => [
      CollectionsQuery,
      CollectionQuery.entry({ collectionId }),
      RankingQuery.entry({ collectionId }),
      ComparisonQuery.entry({ collectionId }),
    ],
    writes: (collections, { collectionId }) => [
      CollectionQuery.set({ collectionId }, null),
      CollectionsQuery.set({}, collections),
    ],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({ collectionId }: { readonly collectionId: string }) =>
        Effect.gen(function* () {
          const deleted = yield* library.deleteCollection(collectionId)
          if (deleted) {
            yield* sync.notify
          }
          return yield* library.listCollections
        })
    }),
  )
}

export class AddWebsites extends Command.Service<AddWebsites>()('library/AddWebsites', {
  args: { collectionId: Schema.String, websites: Schema.Array(ImportedUrl) },
  success: Schema.NullOr(CollectionSummary),
  error: LibraryError,
  invalidates: ({ collectionId }) => [
    CollectionsQuery,
    CollectionQuery.entry({ collectionId }),
    RankingQuery.entry({ collectionId }),
    ComparisonQuery.entry({ collectionId }),
  ],
  writes: (updated, { collectionId }) => [CollectionQuery.set({ collectionId }, updated)],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        collectionId,
        websites,
      }: {
        readonly collectionId: string
        readonly websites: readonly ImportedUrl[]
      }) => library.addWebsites(collectionId, websites).pipe(Effect.tap(() => sync.notify))
    }),
  )
}

export class SubmitChoice extends Command.Service<SubmitChoice>()('library/SubmitChoice', {
  args: {
    collectionId: Schema.String,
    pairId: Schema.String,
    choice: VoteChoice,
  },
  success: ComparisonSnapshot,
  error: LibraryError,
  invalidates: ({ collectionId }) => [
    CollectionsQuery,
    CollectionQuery.entry({ collectionId }),
    RankingQuery.entry({ collectionId }),
    ComparisonQuery.entry({ collectionId }),
  ],
  writes: (snapshot, { collectionId }) => [
    ComparisonQuery.set({ collectionId }, snapshot),
    CollectionQuery.set({ collectionId }, snapshot.collection),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        collectionId,
        pairId,
        choice,
      }: {
        readonly collectionId: string
        readonly pairId: string
        readonly choice: VoteChoice
      }) =>
        Effect.gen(function* () {
          yield* library.recordChoice({ collectionId, pairId, choice })
          yield* sync.notify
          yield* Effect.sleep('120 millis')
          const pair = yield* library.getNextPair(collectionId)
          const collection = yield* library.getCollection(collectionId)
          return { collection, pair }
        })
    }),
  )
}

export class MarkSiteUnavailable extends Command.Service<MarkSiteUnavailable>()(
  'library/MarkSiteUnavailable',
  {
    args: {
      collectionId: Schema.String,
      pairId: Schema.String,
      websiteId: Schema.String,
    },
    success: ComparisonSnapshot,
    error: LibraryError,
    invalidates: ({ collectionId }) => [
      CollectionsQuery,
      CollectionQuery.entry({ collectionId }),
      RankingQuery.entry({ collectionId }),
      ComparisonQuery.entry({ collectionId }),
    ],
    writes: (snapshot, { collectionId }) => [
      ComparisonQuery.set({ collectionId }, snapshot),
      CollectionQuery.set({ collectionId }, snapshot.collection),
    ],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        collectionId,
        pairId,
        websiteId,
      }: {
        readonly collectionId: string
        readonly pairId: string
        readonly websiteId: string
      }) =>
        Effect.gen(function* () {
          const pair = yield* library.markSiteUnavailable({ collectionId, pairId, websiteId })
          yield* sync.notify
          const collection = yield* library.getCollection(collectionId)
          return { collection, pair }
        })
    }),
  )
}

export class RestoreSite extends Command.Service<RestoreSite>()('library/RestoreSite', {
  args: { collectionId: Schema.String, websiteId: Schema.String },
  group: ['websiteId'],
  success: Schema.NullOr(CollectionSummary),
  error: LibraryError,
  invalidates: ({ collectionId }) => [
    CollectionsQuery,
    CollectionQuery.entry({ collectionId }),
    RankingQuery.entry({ collectionId }),
    ComparisonQuery.entry({ collectionId }),
  ],
  writes: (updated, { collectionId }) => [CollectionQuery.set({ collectionId }, updated)],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        collectionId,
        websiteId,
      }: {
        readonly collectionId: string
        readonly websiteId: string
      }) => library.restoreSite({ collectionId, websiteId }).pipe(Effect.tap(() => sync.notify))
    }),
  )
}

export class RemoveSite extends Command.Service<RemoveSite>()('library/RemoveSite', {
  args: { collectionId: Schema.String, websiteId: Schema.String },
  group: ['websiteId'],
  success: Schema.NullOr(CollectionSummary),
  error: LibraryError,
  invalidates: ({ collectionId }) => [
    CollectionsQuery,
    CollectionQuery.entry({ collectionId }),
    RankingQuery.entry({ collectionId }),
    ComparisonQuery.entry({ collectionId }),
  ],
  writes: (updated, { collectionId }) => [CollectionQuery.set({ collectionId }, updated)],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        collectionId,
        websiteId,
      }: {
        readonly collectionId: string
        readonly websiteId: string
      }) => library.removeSite({ collectionId, websiteId }).pipe(Effect.tap(() => sync.notify))
    }),
  )
}

export class UndoLastAction extends Command.Service<UndoLastAction>()('library/UndoLastAction', {
  args: { collectionId: Schema.String, actionId: Schema.String },
  success: ComparisonSnapshot,
  error: LibraryError,
  invalidates: ({ collectionId }) => [
    CollectionsQuery,
    CollectionQuery.entry({ collectionId }),
    RankingQuery.entry({ collectionId }),
    ComparisonQuery.entry({ collectionId }),
  ],
  writes: (snapshot, { collectionId }) => [
    ComparisonQuery.set({ collectionId }, snapshot),
    CollectionQuery.set({ collectionId }, snapshot.collection),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* LocalLibrary
      const sync = yield* LibrarySync
      return ({
        collectionId,
        actionId,
      }: {
        readonly collectionId: string
        readonly actionId: string
      }) =>
        Effect.gen(function* () {
          const pair = yield* library.undoLastAction(collectionId, actionId)
          yield* sync.notify
          const collection = yield* library.getCollection(collectionId)
          return { collection, pair }
        })
    }),
  )
}

export class SyncCrossTabLibrary extends Command.Service<SyncCrossTabLibrary>()(
  'library/SyncCrossTabLibrary',
  {
    mode: 'switch',
    success: Schema.Void,
    invalidates: () => [CollectionsQuery, CollectionQuery, RankingQuery, ComparisonQuery],
  },
) {
  static readonly layer = this.toLayer(() => Effect.void)
}

export class RefreshComparison extends Command.Service<RefreshComparison>()(
  'library/RefreshComparison',
  {
    args: { collectionId: Schema.String },
    mode: 'switch',
    success: Schema.Void,
    invalidates: ({ collectionId }) => [
      ComparisonQuery.entry({ collectionId }),
      CollectionQuery.entry({ collectionId }),
    ],
  },
) {
  static readonly layer = this.toLayer(() => Effect.void)
}

// ---------------------------------------------------------------------------
// Composed Layers (client, server, test)
// ---------------------------------------------------------------------------

const LibraryHandlers = Layer.mergeAll(
  CollectionsQuery.layer,
  CollectionQuery.layer,
  RankingQuery.layer,
  ComparisonQuery.layer,
  CreateCollection.layer,
  OpenDemoCollection.layer,
  ExportBackup.layer,
  RestoreBackup.layer,
  RenameCollection.layer,
  DeleteCollection.layer,
  AddWebsites.layer,
  SubmitChoice.layer,
  MarkSiteUnavailable.layer,
  RestoreSite.layer,
  RemoveSite.layer,
  UndoLastAction.layer,
  SyncCrossTabLibrary.layer,
  RefreshComparison.layer,
)

export const LibraryLive = LibraryHandlers.pipe(
  Layer.provide(LocalLibrary.live),
  Layer.provideMerge(LibrarySync.browser),
)

// On the server, IndexedDB does not exist. Queries stay pending while SSR renders
// with `budget: 0`, so the initial shell renders immediately with zero local data
// and hydrates straight into client-side IndexedDB queries.
export const LibraryServer = Layer.mergeAll(
  CollectionsQuery.toLayer(() => Effect.never),
  CollectionQuery.toLayer(() => Effect.never),
  RankingQuery.toLayer(() => Effect.never),
  ComparisonQuery.toLayer(() => Effect.never),
  SyncCrossTabLibrary.layer,
  RefreshComparison.layer,
  Layer.mergeAll(
    CreateCollection.layer,
    OpenDemoCollection.layer,
    ExportBackup.layer,
    RestoreBackup.layer,
    RenameCollection.layer,
    DeleteCollection.layer,
    AddWebsites.layer,
    SubmitChoice.layer,
    MarkSiteUnavailable.layer,
    RestoreSite.layer,
    RemoveSite.layer,
    UndoLastAction.layer,
  ).pipe(Layer.provide(LocalLibrary.server)),
).pipe(Layer.provideMerge(LibrarySync.noop))

export function makeLibraryLayer(
  localLibraryLayer: Layer.Layer<LocalLibrary>,
  syncLayer: Layer.Layer<LibrarySync> = LibrarySync.noop,
) {
  return LibraryHandlers.pipe(Layer.provide(localLibraryLayer), Layer.provideMerge(syncLayer))
}
