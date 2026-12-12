import { Clock, Context, Effect, Layer, Random, type Scope } from 'effect'
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

import {
  ComparisonStaleError,
  LibraryChangedError,
  LibraryOpenError,
  StorageError,
  WebsiteMissingError,
  WebsiteNotInComparisonError,
  parseLocalLibraryExport,
  type BackupCollection,
  type BackupComparison,
  type BackupCurrentPair,
  type CollectionSummary,
  type ComparisonPair,
  type ImportedUrl,
  type LibraryError,
  type LibraryRevision,
  type LocalLibraryExport,
  type RestoreSummary,
  type SourceType,
  type VoteChoice,
  type WebsiteRecord,
} from '../domain/library.ts'
import { initialRating, updateElo } from '../services/elo.ts'
import { pairKey, selectPair } from '../services/pair-selector.ts'

export interface LocalLibraryApi {
  readonly createCollection: (input: {
    readonly name?: string | undefined
    readonly sourceType: SourceType
    readonly websites: readonly ImportedUrl[]
  }) => Effect.Effect<CollectionSummary, LibraryError>
  readonly addWebsites: (
    collectionId: string,
    websites: readonly ImportedUrl[],
  ) => Effect.Effect<CollectionSummary | null, LibraryError>
  readonly renameCollection: (
    collectionId: string,
    name: string,
  ) => Effect.Effect<CollectionSummary | null, LibraryError>
  readonly deleteCollection: (collectionId: string) => Effect.Effect<boolean, LibraryError>
  readonly listCollections: () => Effect.Effect<readonly CollectionSummary[], LibraryError>
  readonly getCollection: (
    collectionId: string,
  ) => Effect.Effect<CollectionSummary | null, LibraryError>
  readonly getNextPair: (collectionId: string) => Effect.Effect<ComparisonPair | null, LibraryError>
  readonly recordChoice: (input: {
    readonly collectionId: string
    readonly pairId: string
    readonly choice: VoteChoice
  }) => Effect.Effect<void, LibraryError>
  readonly markSiteUnavailable: (input: {
    readonly collectionId: string
    readonly pairId: string
    readonly websiteId: string
  }) => Effect.Effect<ComparisonPair | null, LibraryError>
  readonly restoreSite: (input: {
    readonly collectionId: string
    readonly websiteId: string
  }) => Effect.Effect<CollectionSummary | null, LibraryError>
  readonly removeSite: (input: {
    readonly collectionId: string
    readonly websiteId: string
  }) => Effect.Effect<CollectionSummary | null, LibraryError>
  readonly undoLastAction: (
    collectionId: string,
    actionId: string,
  ) => Effect.Effect<ComparisonPair | null, LibraryError>
  readonly getRanking: (
    collectionId: string,
  ) => Effect.Effect<readonly WebsiteRecord[], LibraryError>
  readonly exportData: () => Effect.Effect<LocalLibraryExport, LibraryError>
  readonly restoreData: (
    value: unknown,
    expected: LibraryRevision,
  ) => Effect.Effect<RestoreSummary, LibraryError>
}

interface StoredPair extends BackupCurrentPair {
  // Keep the original ID for exports, but never accept clicks from before a restore.
  readonly backupId?: string
}

interface CollectionRecord extends BackupCollection {
  // Local to this browser. Older records acquire their first revision on the next edit.
  readonly revision?: string
  readonly currentPair: StoredPair | null
  readonly lastComparisonAction?: LastComparisonAction | null
}

type LastComparisonAction =
  | {
      readonly kind: 'choice'
      readonly pair: StoredPair
      readonly comparisonId: string
      readonly websites: readonly [WebsiteRecord, WebsiteRecord]
    }
  | {
      readonly kind: 'unavailable'
      readonly actionId?: string
      readonly pair: StoredPair
      readonly websites: readonly [WebsiteRecord]
    }

function undoActionId(action: LastComparisonAction | null | undefined) {
  if (!action) {
    return null
  }
  // Exclusions saved before action IDs were added still have their original pair.
  return action.kind === 'choice' ? action.comparisonId : (action.actionId ?? action.pair.id)
}

function exportCollection(collection: CollectionRecord): BackupCollection {
  const { lastComparisonAction: _action, revision: _revision, currentPair, ...record } = collection
  if (!currentPair) {
    return { ...record, currentPair: null }
  }
  const { backupId, ...pair } = currentPair
  return { ...record, currentPair: { ...pair, id: backupId ?? pair.id } }
}

function matchesRevision(collections: readonly CollectionRecord[], expected: LibraryRevision) {
  const revisions = new Map(expected.map(({ id, revision }) => [id, revision]))
  return (
    collections.length === revisions.size &&
    collections.every(
      (collection) => revisions.get(collection.id) === (collection.revision ?? collection.id),
    )
  )
}

interface SiteBySiteDatabase extends DBSchema {
  collections: {
    key: string
    value: CollectionRecord
    indexes: { 'by-updated-at': number }
  }
  websites: {
    key: string
    value: WebsiteRecord
    indexes: {
      'by-collection': string
      'by-collection-url': [string, string]
    }
  }
  comparisons: {
    key: string
    value: BackupComparison
    indexes: {
      'by-collection': string
      'by-collection-created-at': [string, number]
    }
  }
}

export interface LocalLibraryOptions {
  readonly databaseName?: string | undefined
  readonly createId?: (() => string) | undefined
}

const defaultDatabaseName = 'site-by-site'

function openDatabase(databaseName: string) {
  return openDB<SiteBySiteDatabase>(databaseName, 1, {
    upgrade(db) {
      const collections = db.createObjectStore('collections', { keyPath: 'id' })
      collections.createIndex('by-updated-at', 'updatedAt')

      const websites = db.createObjectStore('websites', { keyPath: 'id' })
      websites.createIndex('by-collection', 'collectionId')
      websites.createIndex('by-collection-url', ['collectionId', 'normalizedUrl'], { unique: true })

      const comparisons = db.createObjectStore('comparisons', { keyPath: 'id' })
      comparisons.createIndex('by-collection', 'collectionId')
      comparisons.createIndex('by-collection-created-at', ['collectionId', 'createdAt'])
    },
    blocking(_currentVersion, _blockedVersion, event) {
      ;(event.target as IDBDatabase | null)?.close()
    },
  })
}

function tryStorage<A>(operation: string, run: () => Promise<A>): Effect.Effect<A, StorageError> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new StorageError({
        operation,
        reason: cause instanceof Error ? cause.message : `IndexedDB ${operation} failed.`,
      }),
  })
}

export function makeLocalLibrary(
  options: LocalLibraryOptions = {},
): Effect.Effect<LocalLibraryApi, never, Scope.Scope> {
  const databaseName = options.databaseName ?? defaultDatabaseName
  const createId = options.createId ?? (() => crypto.randomUUID())

  return Effect.gen(function* () {
    const clock = yield* Clock.Clock
    const random = yield* Random.Random

    let cachedPromise: Promise<IDBPDatabase<SiteBySiteDatabase>> | undefined
    let openedDatabase: IDBPDatabase<SiteBySiteDatabase> | undefined

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        openedDatabase?.close()
        openedDatabase = undefined
        cachedPromise = undefined
      }),
    )

    const getDatabase: Effect.Effect<
      IDBPDatabase<SiteBySiteDatabase>,
      LibraryOpenError
    > = Effect.tryPromise({
      try: async () => {
        if (!cachedPromise) {
          cachedPromise = openDatabase(databaseName)
            .then((db) => {
              openedDatabase = db
              return db
            })
            .catch((error) => {
              cachedPromise = undefined
              throw error
            })
        }
        return cachedPromise
      },
      catch: (cause) =>
        new LibraryOpenError({
          reason:
            cause instanceof Error ? cause.message : 'Your local library could not be opened.',
        }),
    })

    const nowMillis = () => clock.currentTimeMillis
    const nextRandom = () => Effect.sync(() => random.nextDoubleUnsafe())

    const summarize = (
      database: IDBPDatabase<SiteBySiteDatabase>,
      collection: CollectionRecord,
    ): Effect.Effect<CollectionSummary, StorageError> =>
      tryStorage('summarize', async () => {
        const transaction = database.transaction(['websites', 'comparisons'])
        const [websites, comparisonCount] = await Promise.all([
          transaction.objectStore('websites').index('by-collection').getAll(collection.id),
          transaction.objectStore('comparisons').index('by-collection').count(collection.id),
        ])
        await transaction.done
        const availableCount = websites.filter((website) => website.status === 'ready').length
        return {
          id: collection.id,
          revision: collection.revision ?? collection.id,
          name: collection.name,
          sourceType: collection.sourceType,
          websiteCount: websites.length,
          availableCount,
          unavailableCount: websites.length - availableCount,
          comparisonCount,
          undoActionId: undoActionId(collection.lastComparisonAction),
          createdAt: collection.createdAt,
          updatedAt: collection.updatedAt,
        }
      })

    const resolveCollectionName = (
      database: IDBPDatabase<SiteBySiteDatabase>,
      requestedName: string | undefined,
    ): Effect.Effect<string, StorageError> =>
      tryStorage('collectionName', async () => {
        const trimmedName = requestedName?.trim().slice(0, 80)
        if (trimmedName) {
          return trimmedName
        }
        const collections = await database.getAll('collections')
        const names = new Set(collections.map((collection) => collection.name))
        if (!names.has('Untitled collection')) {
          return 'Untitled collection'
        }
        let index = 2
        while (names.has(`Untitled collection ${index}`)) {
          index += 1
        }
        return `Untitled collection ${index}`
      })

    const getCollection = (collectionId: string) =>
      Effect.gen(function* () {
        const database = yield* getDatabase
        const record = yield* tryStorage('getCollection', () =>
          database.get('collections', collectionId),
        )
        return record ? yield* summarize(database, record) : null
      }).pipe(Effect.withSpan('library.getCollection'))

    const getNextPair = (
      collectionId: string,
    ): Effect.Effect<ComparisonPair | null, LibraryError> =>
      Effect.gen(function* () {
        const database = yield* getDatabase
        const timestamp = yield* nowMillis()
        const [selectionRoll, sideRoll] = yield* Effect.all([nextRandom(), nextRandom()])
        const rolls = [selectionRoll, sideRoll]
        let rollIndex = 0
        const deterministicRandom = () => rolls[rollIndex++] ?? 0.5

        return yield* tryStorage('getNextPair', async () => {
          const transaction = database.transaction(
            ['collections', 'websites', 'comparisons'],
            'readwrite',
          )
          const collectionStore = transaction.objectStore('collections')
          const websiteStore = transaction.objectStore('websites')
          const collection = await collectionStore.get(collectionId)
          if (!collection) {
            return null
          }

          if (collection.currentPair) {
            const pair = await hydratePair(collection.currentPair, websiteStore)
            if (pair) {
              await transaction.done
              return pair
            }
          }

          const allWebsites = await websiteStore.index('by-collection').getAll(collectionId)
          const websites = allWebsites.filter((website) => website.status === 'ready')
          const comparisons = await transaction
            .objectStore('comparisons')
            .index('by-collection')
            .getAll(collectionId)
          const recentPairKeys = new Set(
            comparisons
              .toSorted((left, right) => right.createdAt - left.createdAt)
              .slice(0, 12)
              .map((comparison) => comparison.pairKey),
          )
          const selected = selectPair(websites, recentPairKeys, deterministicRandom)
          if (!selected) {
            const cleared: CollectionRecord = { ...collection, currentPair: null }
            await collectionStore.put(cleared)
            await transaction.done
            return null
          }

          const nextPair: BackupCurrentPair = {
            id: createId(),
            leftWebsiteId: selected.leftWebsiteId,
            rightWebsiteId: selected.rightWebsiteId,
          }
          const updated: CollectionRecord = {
            ...collection,
            currentPair: nextPair,
            updatedAt: timestamp,
          }
          await collectionStore.put(updated)
          const pair = await hydratePair(nextPair, websiteStore)
          await transaction.done
          return pair
        })
      }).pipe(Effect.withSpan('library.getNextPair'))

    const api: LocalLibraryApi = {
      createCollection: (input) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const id = createId()
          const timestamp = yield* nowMillis()
          const name = yield* resolveCollectionName(database, input.name)
          const uniqueWebsites = uniqueByUrl(input.websites)
          const collection: CollectionRecord = {
            id,
            revision: createId(),
            name,
            sourceType: input.sourceType,
            currentPair: null,
            lastComparisonAction: null,
            createdAt: timestamp,
            updatedAt: timestamp,
          }
          yield* tryStorage('createCollection', async () => {
            const records = uniqueWebsites.map((website) =>
              newWebsite(id, website, timestamp, createId),
            )
            const transaction = database.transaction(['collections', 'websites'], 'readwrite')
            await transaction.objectStore('collections').add(collection)
            const websiteStore = transaction.objectStore('websites')
            await Promise.all(records.map((record) => websiteStore.add(record)))
            await transaction.done
          })
          return yield* summarize(database, collection)
        }).pipe(Effect.withSpan('library.createCollection')),

      addWebsites: (collectionId, websites) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          const found = yield* tryStorage('addWebsites', async () => {
            const transaction = database.transaction(['collections', 'websites'], 'readwrite')
            const collection = await transaction.objectStore('collections').get(collectionId)
            if (!collection) {
              return false
            }

            const websiteStore = transaction.objectStore('websites')
            const urlIndex = websiteStore.index('by-collection-url')
            const candidates = uniqueByUrl(websites)
            const existingKeys = await Promise.all(
              candidates.map((website) => urlIndex.getKey([collectionId, website.normalizedUrl])),
            )
            const missing = candidates.filter((_website, index) => !existingKeys[index])
            const revision = createId()
            const records = missing.map((website) =>
              newWebsite(collectionId, website, timestamp, createId),
            )
            await Promise.all(records.map((record) => websiteStore.add(record)))
            await transaction
              .objectStore('collections')
              .put({ ...collection, updatedAt: timestamp, revision })
            await transaction.done
            return true
          })
          return found ? yield* getCollection(collectionId) : null
        }).pipe(Effect.withSpan('library.addWebsites')),

      renameCollection: (collectionId, name) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          const trimmedName = name.trim().slice(0, 80)
          if (!trimmedName) {
            return yield* getCollection(collectionId)
          }
          const updated = yield* tryStorage('renameCollection', async () => {
            const transaction = database.transaction('collections', 'readwrite')
            const collection = await transaction.store.get(collectionId)
            if (!collection) {
              await transaction.done
              return null
            }
            const next: CollectionRecord = {
              ...collection,
              name: trimmedName,
              revision: createId(),
              updatedAt: timestamp,
            }
            await transaction.store.put(next)
            await transaction.done
            return next
          })
          return updated ? yield* summarize(database, updated) : null
        }).pipe(Effect.withSpan('library.renameCollection')),

      deleteCollection: (collectionId) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          return yield* tryStorage('deleteCollection', async () => {
            const transaction = database.transaction(
              ['collections', 'websites', 'comparisons'],
              'readwrite',
            )
            const collectionStore = transaction.objectStore('collections')
            const existing = await collectionStore.get(collectionId)
            if (!existing) {
              await transaction.done
              return false
            }

            const websiteStore = transaction.objectStore('websites')
            const comparisonStore = transaction.objectStore('comparisons')
            const [websiteKeys, comparisonKeys] = await Promise.all([
              websiteStore.index('by-collection').getAllKeys(collectionId),
              comparisonStore.index('by-collection').getAllKeys(collectionId),
            ])

            await Promise.all([
              collectionStore.delete(collectionId),
              ...websiteKeys.map((key) => websiteStore.delete(key)),
              ...comparisonKeys.map((key) => comparisonStore.delete(key)),
            ])
            await transaction.done
            return true
          })
        }).pipe(Effect.withSpan('library.deleteCollection')),

      listCollections: () =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const collections = yield* tryStorage('listCollections', () =>
            database.getAll('collections'),
          )
          const sorted = collections.toSorted((left, right) => right.updatedAt - left.updatedAt)
          return yield* Effect.all(
            sorted.map((collection) => summarize(database, collection)),
            { concurrency: 'unbounded' },
          )
        }).pipe(Effect.withSpan('library.listCollections')),

      getCollection,

      getNextPair,

      recordChoice: (input) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          const outcome = yield* tryStorage('recordChoice', async () => {
            const transaction = database.transaction(
              ['collections', 'websites', 'comparisons'],
              'readwrite',
            )
            const collectionStore = transaction.objectStore('collections')
            const websiteStore = transaction.objectStore('websites')
            const collection = await collectionStore.get(input.collectionId)
            if (!collection?.currentPair || collection.currentPair.id !== input.pairId) {
              return 'stale' as const
            }

            const [left, right] = await Promise.all([
              websiteStore.get(collection.currentPair.leftWebsiteId),
              websiteStore.get(collection.currentPair.rightWebsiteId),
            ])
            if (!left || !right) {
              return 'missing-website' as const
            }

            const pair = { ...collection.currentPair }
            const websiteSnapshots: readonly [WebsiteRecord, WebsiteRecord] = [
              { ...left },
              { ...right },
            ]

            let nextLeft: WebsiteRecord
            let nextRight: WebsiteRecord
            let winnerWebsiteId: string | null = null

            if (input.choice === 'skip') {
              nextLeft = {
                ...left,
                skips: left.skips + 1,
                comparisons: left.comparisons + 1,
                updatedAt: timestamp,
              }
              nextRight = {
                ...right,
                skips: right.skips + 1,
                comparisons: right.comparisons + 1,
                updatedAt: timestamp,
              }
            } else {
              const leftWon = input.choice === 'left'
              const winner = leftWon ? left : right
              const loser = leftWon ? right : left
              const ratings = updateElo(
                winner.rating,
                loser.rating,
                winner.comparisons,
                loser.comparisons,
              )
              const updatedWinner: WebsiteRecord = {
                ...winner,
                rating: ratings.winner,
                wins: winner.wins + 1,
                comparisons: winner.comparisons + 1,
                updatedAt: timestamp,
              }
              const updatedLoser: WebsiteRecord = {
                ...loser,
                rating: ratings.loser,
                losses: loser.losses + 1,
                comparisons: loser.comparisons + 1,
                updatedAt: timestamp,
              }
              nextLeft = leftWon ? updatedWinner : updatedLoser
              nextRight = leftWon ? updatedLoser : updatedWinner
              winnerWebsiteId = winner.id
            }

            const comparisonId = createId()
            await Promise.all([
              websiteStore.put(nextLeft),
              websiteStore.put(nextRight),
              transaction.objectStore('comparisons').add({
                id: comparisonId,
                collectionId: collection.id,
                pairKey: pairKey(left.id, right.id),
                leftWebsiteId: left.id,
                rightWebsiteId: right.id,
                choice: input.choice,
                winnerWebsiteId,
                createdAt: timestamp,
              }),
              collectionStore.put({
                ...collection,
                revision: comparisonId,
                currentPair: null,
                lastComparisonAction: {
                  kind: 'choice',
                  pair,
                  comparisonId,
                  websites: websiteSnapshots,
                },
                updatedAt: timestamp,
              }),
            ])
            await transaction.done
            return 'ok' as const
          })

          if (outcome === 'stale') {
            return yield* Effect.fail(new ComparisonStaleError())
          }
          if (outcome === 'missing-website') {
            return yield* Effect.fail(new WebsiteMissingError())
          }
        }).pipe(Effect.withSpan('library.recordChoice')),

      markSiteUnavailable: (input) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          const outcome = yield* tryStorage('markSiteUnavailable', async () => {
            const transaction = database.transaction(['collections', 'websites'], 'readwrite')
            const collectionStore = transaction.objectStore('collections')
            const websiteStore = transaction.objectStore('websites')
            const [collection, website] = await Promise.all([
              collectionStore.get(input.collectionId),
              websiteStore.get(input.websiteId),
            ])
            if (!collection || !website || website.collectionId !== collection.id) {
              return 'not-found' as const
            }
            if (collection.currentPair?.id !== input.pairId) {
              return 'stale' as const
            }
            if (
              ![
                collection.currentPair.leftWebsiteId,
                collection.currentPair.rightWebsiteId,
              ].includes(website.id)
            ) {
              return 'not-in-comparison' as const
            }

            const pair = { ...collection.currentPair }
            const websiteSnapshot = { ...website }
            const actionId = createId()
            await Promise.all([
              websiteStore.put({
                ...website,
                status: 'unavailable',
                updatedAt: timestamp,
              }),
              collectionStore.put({
                ...collection,
                revision: actionId,
                currentPair: null,
                lastComparisonAction: {
                  kind: 'unavailable',
                  actionId,
                  pair,
                  websites: [websiteSnapshot],
                },
                updatedAt: timestamp,
              }),
            ])
            await transaction.done
            return 'ok' as const
          })

          if (outcome === 'not-found') {
            return null
          }
          if (outcome === 'stale') {
            return yield* Effect.fail(new ComparisonStaleError())
          }
          if (outcome === 'not-in-comparison') {
            return yield* Effect.fail(new WebsiteNotInComparisonError())
          }
          return yield* getNextPair(input.collectionId)
        }).pipe(Effect.withSpan('library.markSiteUnavailable')),

      restoreSite: (input) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          const updated = yield* tryStorage('restoreSite', async () => {
            const transaction = database.transaction(['collections', 'websites'], 'readwrite')
            const collectionStore = transaction.objectStore('collections')
            const websiteStore = transaction.objectStore('websites')
            const [collection, website] = await Promise.all([
              collectionStore.get(input.collectionId),
              websiteStore.get(input.websiteId),
            ])
            if (
              !collection ||
              website?.collectionId !== collection.id ||
              website.status !== 'unavailable'
            ) {
              await transaction.done
              return collection ?? null
            }

            const clearsUndo =
              collection.lastComparisonAction?.kind === 'unavailable' &&
              collection.lastComparisonAction.websites.some(
                (snapshot) => snapshot.id === website.id,
              )
            const nextCollection: CollectionRecord = {
              ...collection,
              revision: createId(),
              lastComparisonAction: clearsUndo ? null : (collection.lastComparisonAction ?? null),
              updatedAt: timestamp,
            }
            await Promise.all([
              websiteStore.put({
                ...website,
                status: 'ready',
                updatedAt: timestamp,
              }),
              collectionStore.put(nextCollection),
            ])
            await transaction.done
            return nextCollection
          })
          return updated ? yield* summarize(database, updated) : null
        }).pipe(Effect.withSpan('library.restoreSite')),

      removeSite: (input) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          const updated = yield* tryStorage('removeSite', async () => {
            const transaction = database.transaction(
              ['collections', 'websites', 'comparisons'],
              'readwrite',
            )
            const collectionStore = transaction.objectStore('collections')
            const websiteStore = transaction.objectStore('websites')
            const comparisonStore = transaction.objectStore('comparisons')
            const [collection, website] = await Promise.all([
              collectionStore.get(input.collectionId),
              websiteStore.get(input.websiteId),
            ])
            // A restore in another tab may have committed since Remove was clicked.
            if (
              !collection ||
              website?.collectionId !== collection.id ||
              website.status !== 'unavailable'
            ) {
              await transaction.done
              return collection ?? null
            }

            const [allWebsites, allComparisons] = await Promise.all([
              websiteStore.index('by-collection').getAll(collection.id),
              comparisonStore.index('by-collection').getAll(collection.id),
            ])
            const remainingWebsites = allWebsites.filter((candidate) => candidate.id !== website.id)
            const removedComparisons = allComparisons.filter(
              (comparison) =>
                comparison.leftWebsiteId === website.id || comparison.rightWebsiteId === website.id,
            )
            const keptComparisons = allComparisons.filter(
              (comparison) =>
                comparison.leftWebsiteId !== website.id && comparison.rightWebsiteId !== website.id,
            )

            const currentPairReferencesSite =
              collection.currentPair?.leftWebsiteId === website.id ||
              collection.currentPair?.rightWebsiteId === website.id
            const nextCollection: CollectionRecord = {
              ...collection,
              revision: createId(),
              currentPair: currentPairReferencesSite ? null : collection.currentPair,
              lastComparisonAction: null,
              updatedAt: timestamp,
            }

            const operations: Promise<unknown>[] = [
              websiteStore.delete(website.id),
              ...removedComparisons.map((comparison) => comparisonStore.delete(comparison.id)),
              collectionStore.put(nextCollection),
            ]

            if (removedComparisons.length > 0) {
              const recomputed = recomputeWebsiteRatings(
                remainingWebsites,
                keptComparisons,
                timestamp,
              )
              operations.push(...recomputed.map((record) => websiteStore.put(record)))
            }

            await Promise.all(operations)
            await transaction.done
            return nextCollection
          })
          return updated ? yield* summarize(database, updated) : null
        }).pipe(Effect.withSpan('library.removeSite')),

      undoLastAction: (collectionId, actionId) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          const outcome = yield* tryStorage('undoLastAction', async () => {
            const transaction = database.transaction(
              ['collections', 'websites', 'comparisons'],
              'readwrite',
            )
            const collectionStore = transaction.objectStore('collections')
            const websiteStore = transaction.objectStore('websites')
            const comparisonStore = transaction.objectStore('comparisons')
            const collection = await collectionStore.get(collectionId)
            const action = collection?.lastComparisonAction
            if (!collection || !action || undoActionId(action) !== actionId) {
              await transaction.done
              return 'stale' as const
            }

            const revision = createId()
            await Promise.all(action.websites.map((website) => websiteStore.put(website)))
            if (action.kind === 'choice') {
              await comparisonStore.delete(action.comparisonId)
            }

            await collectionStore.put({
              ...collection,
              revision,
              currentPair: action.pair,
              lastComparisonAction: null,
              updatedAt: timestamp,
            })
            const pair = await hydratePair(action.pair, websiteStore)
            await transaction.done
            return pair
          })
          if (outcome === 'stale') {
            return yield* Effect.fail(new ComparisonStaleError())
          }
          return outcome
        }).pipe(Effect.withSpan('library.undoLastAction')),

      getRanking: (collectionId) =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const websites = yield* tryStorage('getRanking', () =>
            database.getAllFromIndex('websites', 'by-collection', collectionId),
          )
          return websites.toSorted((left, right) => {
            if (left.status !== right.status) {
              return left.status === 'ready' ? -1 : 1
            }
            return (
              right.rating - left.rating ||
              right.wins - left.wins ||
              right.comparisons - left.comparisons ||
              left.domain.localeCompare(right.domain)
            )
          })
        }).pipe(Effect.withSpan('library.getRanking')),

      exportData: () =>
        Effect.gen(function* () {
          const database = yield* getDatabase
          const timestamp = yield* nowMillis()
          return yield* tryStorage('exportData', async () => {
            const transaction = database.transaction(['collections', 'websites', 'comparisons'])
            const [collections, websites, comparisons] = await Promise.all([
              transaction.objectStore('collections').getAll(),
              transaction.objectStore('websites').getAll(),
              transaction.objectStore('comparisons').getAll(),
            ])
            await transaction.done
            return {
              format: 'site-by-site-library' as const,
              version: 1 as const,
              exportedAt: new Date(timestamp).toISOString(),
              collections: collections.map(exportCollection),
              websites,
              comparisons,
            }
          })
        }).pipe(Effect.withSpan('library.exportData')),

      restoreData: (value, expected) =>
        Effect.gen(function* () {
          const backup = yield* parseLocalLibraryExport(value)
          const database = yield* getDatabase
          const result = yield* tryStorage('restoreData', async () => {
            const transaction = database.transaction(
              ['collections', 'websites', 'comparisons'],
              'readwrite',
            )
            const collectionStore = transaction.objectStore('collections')
            const websiteStore = transaction.objectStore('websites')
            const comparisonStore = transaction.objectStore('comparisons')
            // Check the library shown at file selection inside the replacement transaction.
            if (!matchesRevision(await collectionStore.getAll(), expected)) {
              await transaction.done
              return null
            }
            // A synchronous exception does not cancel already queued IndexedDB requests.
            // Finish generating local IDs before issuing any clears.
            const collections: CollectionRecord[] = backup.collections.map(
              ({ currentPair, ...collection }) => ({
                ...collection,
                revision: createId(),
                currentPair: currentPair
                  ? { ...currentPair, backupId: currentPair.id, id: createId() }
                  : null,
                lastComparisonAction: null,
              }),
            )
            const operations: Promise<unknown>[] = [
              collectionStore.clear(),
              websiteStore.clear(),
              comparisonStore.clear(),
              ...collections.map((collection) => collectionStore.add(collection)),
              ...backup.websites.map((website) => websiteStore.add(website)),
              ...backup.comparisons.map((comparison) => comparisonStore.add(comparison)),
            ]

            await Promise.all([...operations, transaction.done])
            return {
              collectionCount: backup.collections.length,
              websiteCount: backup.websites.length,
              comparisonCount: backup.comparisons.length,
            }
          })
          if (!result) {
            return yield* Effect.fail(new LibraryChangedError())
          }
          return result
        }).pipe(Effect.withSpan('library.restoreData')),
    }

    return api
  })
}

export class LocalLibrary extends Context.Service<LocalLibrary, LocalLibraryApi>()(
  'site-by-site/LocalLibrary',
) {
  static layer(options?: LocalLibraryOptions) {
    return Layer.effect(LocalLibrary, makeLocalLibrary(options))
  }

  static readonly live = LocalLibrary.layer()

  static readonly server = Layer.succeed(LocalLibrary, {
    createCollection: () => Effect.fail(serverOnlyError),
    addWebsites: () => Effect.fail(serverOnlyError),
    renameCollection: () => Effect.fail(serverOnlyError),
    deleteCollection: () => Effect.fail(serverOnlyError),
    listCollections: () => Effect.fail(serverOnlyError),
    getCollection: () => Effect.fail(serverOnlyError),
    getNextPair: () => Effect.fail(serverOnlyError),
    recordChoice: () => Effect.fail(serverOnlyError),
    markSiteUnavailable: () => Effect.fail(serverOnlyError),
    restoreSite: () => Effect.fail(serverOnlyError),
    removeSite: () => Effect.fail(serverOnlyError),
    undoLastAction: () => Effect.fail(serverOnlyError),
    getRanking: () => Effect.fail(serverOnlyError),
    exportData: () => Effect.fail(serverOnlyError),
    restoreData: () => Effect.fail(serverOnlyError),
  })
}

const serverOnlyError = new LibraryOpenError({
  reason: 'Local library is only available in the browser.',
})

async function hydratePair(
  currentPair: BackupCurrentPair,
  websiteStore: { readonly get: (id: string) => Promise<WebsiteRecord | undefined> },
): Promise<ComparisonPair | null> {
  const [left, right] = await Promise.all([
    websiteStore.get(currentPair.leftWebsiteId),
    websiteStore.get(currentPair.rightWebsiteId),
  ])
  if (!left || !right || left.status !== 'ready' || right.status !== 'ready') {
    return null
  }
  return {
    id: currentPair.id,
    left: { id: left.id, url: left.normalizedUrl, domain: left.domain, title: left.title },
    right: { id: right.id, url: right.normalizedUrl, domain: right.domain, title: right.title },
  }
}

function uniqueByUrl(websites: readonly ImportedUrl[]): ImportedUrl[] {
  const seen = new Set<string>()
  return websites.filter((website) => {
    if (seen.has(website.normalizedUrl)) {
      return false
    }
    seen.add(website.normalizedUrl)
    return true
  })
}

function newWebsite(
  collectionId: string,
  website: ImportedUrl,
  timestamp: number,
  createId: () => string,
): WebsiteRecord {
  return {
    id: createId(),
    collectionId,
    inputUrl: website.inputUrl,
    normalizedUrl: website.normalizedUrl,
    domain: website.domain,
    title: null,
    status: 'ready',
    rating: initialRating,
    comparisons: 0,
    wins: 0,
    losses: 0,
    skips: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

function recomputeWebsiteRatings(
  websites: readonly WebsiteRecord[],
  comparisons: readonly BackupComparison[],
  timestamp: number,
): WebsiteRecord[] {
  const byId = new Map<string, WebsiteRecord>(
    websites.map((website) => [
      website.id,
      {
        ...website,
        rating: initialRating,
        comparisons: 0,
        wins: 0,
        losses: 0,
        skips: 0,
        updatedAt: Math.max(website.updatedAt, timestamp),
      },
    ]),
  )

  const ordered = comparisons.toSorted(
    (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  )

  for (const comparison of ordered) {
    const left = byId.get(comparison.leftWebsiteId)
    const right = byId.get(comparison.rightWebsiteId)
    if (left && right) {
      if (comparison.choice === 'skip') {
        byId.set(left.id, {
          ...left,
          skips: left.skips + 1,
          comparisons: left.comparisons + 1,
        })
        byId.set(right.id, {
          ...right,
          skips: right.skips + 1,
          comparisons: right.comparisons + 1,
        })
      } else {
        const leftWon = comparison.choice === 'left'
        const winner = leftWon ? left : right
        const loser = leftWon ? right : left
        const ratings = updateElo(
          winner.rating,
          loser.rating,
          winner.comparisons,
          loser.comparisons,
        )
        byId.set(winner.id, {
          ...winner,
          rating: ratings.winner,
          wins: winner.wins + 1,
          comparisons: winner.comparisons + 1,
        })
        byId.set(loser.id, {
          ...loser,
          rating: ratings.loser,
          losses: loser.losses + 1,
          comparisons: loser.comparisons + 1,
        })
      }
    }
  }

  return [...byId.values()]
}
