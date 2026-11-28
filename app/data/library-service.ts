import { Command } from '@effect/ui'
import { HtmlFiles } from '@effect/ui/html'
import { Context, Effect, Layer, Schema } from 'effect'

import { extractUrls } from '../utils/urls.ts'
import { demoCollectionName, demoWebsiteUrls } from './demo-websites.ts'
import {
  openLocalLibrary,
  type CollectionSummary,
  type ComparisonPair,
  type LocalLibrary,
  type RestoreSummary,
  type SourceType,
  type VoteChoice,
  type WebsiteRecord,
} from './local-library.ts'

const SourceTypeSchema = Schema.Literals(['bookmarks', 'paste', 'demo'])
export const VoteChoiceSchema = Schema.Literals(['left', 'right', 'skip'])

const ImportedUrlSchema = Schema.Struct({
  inputUrl: Schema.String,
  normalizedUrl: Schema.String,
  domain: Schema.String,
})

export const BookmarkFolderSchema = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  urls: Schema.Array(Schema.String),
})

export const CollectionSummarySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  sourceType: SourceTypeSchema,
  websiteCount: Schema.Number,
  availableCount: Schema.Number,
  unavailableCount: Schema.Number,
  comparisonCount: Schema.Number,
  canUndoLastAction: Schema.Boolean,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

export const WebsiteRecordSchema = Schema.Struct({
  id: Schema.String,
  collectionId: Schema.String,
  inputUrl: Schema.String,
  normalizedUrl: Schema.String,
  domain: Schema.String,
  title: Schema.NullOr(Schema.String),
  status: Schema.Literals(['ready', 'unavailable']),
  rating: Schema.Number,
  comparisons: Schema.Number,
  wins: Schema.Number,
  losses: Schema.Number,
  skips: Schema.Number,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

const ComparisonWebsiteSchema = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  domain: Schema.String,
  title: Schema.NullOr(Schema.String),
})

export const ComparisonPairSchema = Schema.Struct({
  id: Schema.String,
  left: ComparisonWebsiteSchema,
  right: ComparisonWebsiteSchema,
})

const LibraryBackupCurrentPairSchema = Schema.Struct({
  id: Schema.String,
  leftWebsiteId: Schema.String,
  rightWebsiteId: Schema.String,
})

const LibraryBackupCollectionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  sourceType: SourceTypeSchema,
  currentPair: Schema.NullOr(LibraryBackupCurrentPairSchema),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

const LibraryBackupComparisonSchema = Schema.Struct({
  id: Schema.String,
  collectionId: Schema.String,
  pairKey: Schema.String,
  leftWebsiteId: Schema.String,
  rightWebsiteId: Schema.String,
  choice: VoteChoiceSchema,
  winnerWebsiteId: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
})

export const LocalLibraryExportSchema = Schema.Struct({
  format: Schema.Literal('site-by-site-library'),
  version: Schema.Literal(1),
  exportedAt: Schema.String,
  collections: Schema.Array(LibraryBackupCollectionSchema),
  websites: Schema.Array(WebsiteRecordSchema),
  comparisons: Schema.Array(LibraryBackupComparisonSchema),
})

const RestoreSummarySchema = Schema.Struct({
  collectionCount: Schema.Number,
  websiteCount: Schema.Number,
  comparisonCount: Schema.Number,
})

class LibraryError extends Schema.TaggedError<LibraryError>()('LibraryError', {
  message: Schema.String,
}) {}

function toLibraryError(cause: unknown, fallback: string): LibraryError {
  return new LibraryError({
    message: cause instanceof Error ? cause.message : fallback,
  })
}

function tryLibrary<A>(fallback: string, run: () => Promise<A>): Effect.Effect<A, LibraryError> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => toLibraryError(cause, fallback),
  })
}

const requestPersistentStorage = Effect.promise(async () => {
  try {
    await navigator.storage?.persist?.()
  } catch {
    // Persistence is a browser policy decision; the collection is already saved.
  }
})

class LocalLibraryService extends Context.Service<
  LocalLibraryService,
  { readonly open: Effect.Effect<LocalLibrary, LibraryError> }
>()('site-by-site/LocalLibraryService') {
  static readonly live = Layer.sync(LocalLibraryService, () => {
    let cached: Promise<LocalLibrary> | undefined
    return {
      open: tryLibrary('Your local library could not be opened.', () => {
        if (!cached) {
          cached = openLocalLibrary().catch((error) => {
            cached = undefined
            throw error
          })
        }
        return cached
      }),
    }
  })

  static readonly server = Layer.succeed(LocalLibraryService, {
    open: Effect.fail(
      new LibraryError({ message: 'Local library is only available in the browser.' }),
    ),
  })

  static fromInstance(library: LocalLibrary) {
    return Layer.succeed(LocalLibraryService, {
      open: Effect.succeed(library),
    })
  }
}

function withLibrary<A>(
  fallback: string,
  run: (library: LocalLibrary) => Promise<A>,
): Effect.Effect<A, LibraryError, LocalLibraryService> {
  return Effect.gen(function* () {
    const service = yield* LocalLibraryService
    const library = yield* service.open
    return yield* tryLibrary(fallback, () => run(library))
  })
}

export class LoadCollections extends Command.Service<LoadCollections>()('library/LoadCollections', {
  success: Schema.Array(CollectionSummarySchema),
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return () =>
        Effect.provideService(
          withLibrary('Your local library could not be opened.', (library) =>
            library.listCollections(),
          ),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class CreateCollection extends Command.Service<CreateCollection>()(
  'library/CreateCollection',
  {
    args: {
      name: Schema.optional(Schema.String),
      sourceType: SourceTypeSchema,
      websites: Schema.Array(ImportedUrlSchema),
    },
    success: CollectionSummarySchema,
    error: LibraryError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({
        name,
        sourceType,
        websites,
      }: {
        readonly name?: string | undefined
        readonly sourceType: SourceType
        readonly websites: readonly {
          readonly inputUrl: string
          readonly normalizedUrl: string
          readonly domain: string
        }[]
      }) =>
        Effect.provideService(
          withLibrary(
            sourceType === 'bookmarks'
              ? 'The bookmarks could not be saved.'
              : 'The collection could not be saved.',
            (library) =>
              library.createCollection({
                ...(name !== undefined ? { name } : {}),
                sourceType,
                websites: websites.map((website) => ({ ...website })),
              }),
          ).pipe(Effect.tap(() => requestPersistentStorage)),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class OpenDemoCollection extends Command.Service<OpenDemoCollection>()(
  'library/OpenDemoCollection',
  {
    success: CollectionSummarySchema,
    error: LibraryError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return () =>
        Effect.provideService(
          withLibrary('The demo collection could not be opened.', async (library) => {
            const collections = await library.listCollections()
            const existing = collections.find((saved) => saved.sourceType === 'demo')
            if (existing) {
              return existing
            }
            return library.createCollection({
              name: demoCollectionName,
              sourceType: 'demo',
              websites: extractUrls(demoWebsiteUrls.join('\n')),
            })
          }).pipe(Effect.tap(() => requestPersistentStorage)),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class ExportBackup extends Command.Service<ExportBackup>()('library/ExportBackup', {
  success: Schema.Void,
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return () =>
        Effect.gen(function* () {
          const backup = yield* Effect.provideService(
            withLibrary('The backup could not be exported.', (library) => library.exportData()),
            LocalLibraryService,
            service,
          )
          const filename = `site-by-site-${new Date().toISOString().slice(0, 10)}.json`
          yield* HtmlFiles.download(
            new File([JSON.stringify(backup, null, 2)], filename, { type: 'application/json' }),
          )
        })
    }),
  )
}

export class RestoreBackup extends Command.Service<RestoreBackup>()('library/RestoreBackup', {
  args: { backup: LocalLibraryExportSchema },
  success: Schema.Struct({
    summary: RestoreSummarySchema,
    collections: Schema.Array(CollectionSummarySchema),
  }),
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({ backup }: { readonly backup: typeof LocalLibraryExportSchema.Type }) =>
        Effect.provideService(
          withLibrary('The library could not be restored.', async (library) => {
            const summary: RestoreSummary = await library.restoreData(backup)
            const collections: CollectionSummary[] = await library.listCollections()
            return { summary, collections }
          }).pipe(Effect.tap(() => requestPersistentStorage)),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class LoadCollection extends Command.Service<LoadCollection>()('library/LoadCollection', {
  args: { collectionId: Schema.String },
  success: Schema.NullOr(CollectionSummarySchema),
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({ collectionId }: { readonly collectionId: string }) =>
        Effect.provideService(
          withLibrary('Your local library could not be opened.', (library) =>
            library.getCollection(collectionId),
          ),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class RenameCollection extends Command.Service<RenameCollection>()(
  'library/RenameCollection',
  {
    args: { collectionId: Schema.String, name: Schema.String },
    success: Schema.NullOr(CollectionSummarySchema),
    error: LibraryError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({ collectionId, name }: { readonly collectionId: string; readonly name: string }) =>
        Effect.provideService(
          withLibrary('The collection could not be renamed.', (library) =>
            library.renameCollection(collectionId, name),
          ),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class AddWebsites extends Command.Service<AddWebsites>()('library/AddWebsites', {
  args: { collectionId: Schema.String, websites: Schema.Array(ImportedUrlSchema) },
  success: Schema.NullOr(CollectionSummarySchema),
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({
        collectionId,
        websites,
      }: {
        readonly collectionId: string
        readonly websites: readonly {
          readonly inputUrl: string
          readonly normalizedUrl: string
          readonly domain: string
        }[]
      }) =>
        Effect.provideService(
          withLibrary('The websites could not be added.', (library) =>
            library.addWebsites(
              collectionId,
              websites.map((website) => ({ ...website })),
            ),
          ),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class LoadRanking extends Command.Service<LoadRanking>()('library/LoadRanking', {
  args: { collectionId: Schema.String },
  success: Schema.Struct({
    collection: Schema.NullOr(CollectionSummarySchema),
    ranking: Schema.Array(WebsiteRecordSchema),
  }),
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({ collectionId }: { readonly collectionId: string }) =>
        Effect.provideService(
          withLibrary('Your local library could not be opened.', async (library) => {
            const collection = await library.getCollection(collectionId)
            const ranking: WebsiteRecord[] = collection
              ? await library.getRanking(collectionId)
              : []
            return { collection, ranking }
          }),
          LocalLibraryService,
          service,
        )
    }),
  )
}

const ComparisonSnapshotSchema = Schema.Struct({
  collection: Schema.NullOr(CollectionSummarySchema),
  pair: Schema.NullOr(ComparisonPairSchema),
})

export class LoadComparison extends Command.Service<LoadComparison>()('library/LoadComparison', {
  args: { collectionId: Schema.String },
  success: ComparisonSnapshotSchema,
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({ collectionId }: { readonly collectionId: string }) =>
        Effect.provideService(
          withLibrary('Your local library could not be opened.', async (library) => {
            const collection = await library.getCollection(collectionId)
            const pair: ComparisonPair | null = collection
              ? await library.getNextPair(collection.id)
              : null
            return { collection, pair }
          }),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class SubmitChoice extends Command.Service<SubmitChoice>()('library/SubmitChoice', {
  args: {
    collectionId: Schema.String,
    pairId: Schema.String,
    choice: VoteChoiceSchema,
  },
  success: ComparisonSnapshotSchema,
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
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
          yield* Effect.provideService(
            withLibrary('That choice could not be saved.', (library) =>
              library.recordChoice({ collectionId, pairId, choice }),
            ),
            LocalLibraryService,
            service,
          )
          yield* Effect.sleep('120 millis')
          return yield* Effect.provideService(
            withLibrary('That choice could not be saved.', async (library) => {
              const pair = await library.getNextPair(collectionId)
              const collection = await library.getCollection(collectionId)
              return { collection, pair }
            }),
            LocalLibraryService,
            service,
          )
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
    success: ComparisonSnapshotSchema,
    error: LibraryError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({
        collectionId,
        pairId,
        websiteId,
      }: {
        readonly collectionId: string
        readonly pairId: string
        readonly websiteId: string
      }) =>
        Effect.provideService(
          withLibrary('That site could not be marked unavailable.', async (library) => {
            const pair = await library.markSiteUnavailable({ collectionId, pairId, websiteId })
            const collection = await library.getCollection(collectionId)
            return { collection, pair }
          }),
          LocalLibraryService,
          service,
        )
    }),
  )
}

export class UndoLastAction extends Command.Service<UndoLastAction>()('library/UndoLastAction', {
  args: { collectionId: Schema.String },
  success: ComparisonSnapshotSchema,
  error: LibraryError,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const service = yield* LocalLibraryService
      return ({ collectionId }: { readonly collectionId: string }) =>
        Effect.provideService(
          withLibrary('The last action could not be undone.', async (library) => {
            const pair = await library.undoLastAction(collectionId)
            const collection = await library.getCollection(collectionId)
            return { collection, pair }
          }),
          LocalLibraryService,
          service,
        )
    }),
  )
}

const LocalLibraryCommandsLayer = Layer.mergeAll(
  LoadCollections.layer,
  CreateCollection.layer,
  OpenDemoCollection.layer,
  ExportBackup.layer,
  RestoreBackup.layer,
  LoadCollection.layer,
  RenameCollection.layer,
  AddWebsites.layer,
  LoadRanking.layer,
  LoadComparison.layer,
  SubmitChoice.layer,
  MarkSiteUnavailable.layer,
  UndoLastAction.layer,
)

export const LocalLibraryLive = LocalLibraryCommandsLayer.pipe(
  Layer.provide(LocalLibraryService.live),
)

export const LocalLibraryServer = LocalLibraryCommandsLayer.pipe(
  Layer.provide(LocalLibraryService.server),
)

export function makeLocalLibraryLayer(library: LocalLibrary) {
  return LocalLibraryCommandsLayer.pipe(Layer.provide(LocalLibraryService.fromInstance(library)))
}
