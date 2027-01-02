import 'fake-indexeddb/auto'
import { Clock, Effect, Layer, Random } from 'effect'
import { assert, describe, expect, it } from 'vite-plus/test'

import {
  BackupDamagedError,
  BackupVersionError,
  ComparisonStaleError,
  LibraryChangedError,
  StorageError,
  WebsiteNotInComparisonError,
} from '../domain/library.ts'
import { extractUrls } from '../utils/urls.ts'
import { LocalLibrary, makeLocalLibrary } from './local-library.ts'

const zeroRandom = Layer.succeed(Random.Random, {
  nextIntUnsafe: () => 0,
  nextDoubleUnsafe: () => 0,
})

function fixedClock(isoDate: string) {
  const millis = Date.parse(isoDate)
  const nanos = BigInt(millis) * 1_000_000n
  return Layer.succeed(Clock.Clock, {
    currentTimeMillisUnsafe: () => millis,
    currentTimeMillis: Effect.succeed(millis),
    monotonicTimeNanosUnsafe: () => nanos,
    monotonicTimeNanos: Effect.succeed(nanos),
    currentTimeNanosUnsafe: () => nanos,
    currentTimeNanos: Effect.succeed(nanos),
    sleep: () => Effect.void,
  })
}

function runLibrary<A, E>(
  effect: Effect.Effect<A, E, LocalLibrary>,
  options: {
    readonly databaseName?: string | undefined
    readonly createId?: () => string
    readonly isoDate?: string | undefined
  } = {},
) {
  const databaseName = options.databaseName ?? `site-by-site-test-${crypto.randomUUID()}`
  const clockLayer = options.isoDate ? fixedClock(options.isoDate) : Layer.empty
  const env = LocalLibrary.layer({ databaseName, createId: options.createId }).pipe(
    Layer.provide(Layer.mergeAll(zeroRandom, clockLayer)),
  )
  return Effect.runPromise(effect.pipe(Effect.provide(env)))
}

describe('LocalLibrary (Effect)', () => {
  it('creates a persistent collection and closes cleanly when the scope ends', async () => {
    const databaseName = `site-by-site-test-${crypto.randomUUID()}`

    const created = await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        return yield* library.createCollection({
          sourceType: 'paste',
          websites: [
            {
              inputUrl: 'example.com',
              normalizedUrl: 'https://example.com/',
              domain: 'example.com',
            },
            {
              inputUrl: 'https://example.com',
              normalizedUrl: 'https://example.com/',
              domain: 'example.com',
            },
            {
              inputUrl: 'https://effect.website',
              normalizedUrl: 'https://effect.website/',
              domain: 'effect.website',
            },
          ],
        })
      }),
      { databaseName },
    )

    expect(created.name).toBe('Untitled collection')
    expect(created.websiteCount).toBe(2)

    const reopened = await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        return yield* library.getCollection(created.id)
      }),
      { databaseName },
    )
    expect(reopened).toEqual(created)
  })

  it('keeps the current pair across reads and records a choice atomically', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const collection = yield* library.createCollection({
          name: 'References',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
            { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
          ],
        })

        const pair = yield* library.getNextPair(collection.id)
        expect(pair).not.toBeNull()
        expect(yield* library.getNextPair(collection.id)).toEqual(pair)

        yield* library.recordChoice({
          collectionId: collection.id,
          pairId: pair!.id,
          choice: 'left',
        })

        const ranking = yield* library.getRanking(collection.id)
        assert.isDefined(ranking[0])
        expect(pickRankingFields(ranking[0])).toEqual({
          id: pair!.left.id,
          rating: 1020,
          wins: 1,
          losses: 0,
          comparisons: 1,
        })
        expect(pickRankingFields(ranking.find((site) => site.id === pair!.right.id)!)).toEqual({
          id: pair!.right.id,
          rating: 980,
          wins: 0,
          losses: 1,
          comparisons: 1,
        })

        const summary = yield* library.getCollection(collection.id)
        expect(summary?.comparisonCount).toBe(1)

        const nextPair = yield* library.getNextPair(collection.id)
        expect(nextPair?.id).not.toBe(pair!.id)
      }),
    )
  })

  it('marks a failed site locally and rejects marking a site outside the current pair with a typed error', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const collection = yield* library.createCollection({
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
            { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
          ],
        })
        const pair = yield* library.getNextPair(collection.id)
        expect(pair).not.toBeNull()

        const ranking = yield* library.getRanking(collection.id)
        const outsideSite = ranking.find(
          (site) => ![pair!.left.id, pair!.right.id].includes(site.id),
        )
        expect(outsideSite).toBeDefined()

        const error = yield* Effect.flip(
          library.markSiteUnavailable({
            collectionId: collection.id,
            pairId: pair!.id,
            websiteId: outsideSite!.id,
          }),
        )
        expect(error).toBeInstanceOf(WebsiteNotInComparisonError)

        const replacement = yield* library.markSiteUnavailable({
          collectionId: collection.id,
          pairId: pair!.id,
          websiteId: pair!.left.id,
        })
        expect(replacement).not.toBeNull()
        expect([replacement!.left.id, replacement!.right.id]).not.toContain(pair!.left.id)

        const summary = yield* library.getCollection(collection.id)
        expect(summary?.availableCount).toBe(2)
        expect(summary?.unavailableCount).toBe(1)
      }),
    )
  })

  it('undoes votes, skips, and unavailable actions, persisting snapshots across reopens', async () => {
    const databaseName = `site-by-site-test-${crypto.randomUUID()}`

    const { collectionId, pair } = await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const collection = yield* library.createCollection({
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
            { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
          ],
        })
        const firstPair = yield* library.getNextPair(collection.id)
        expect(firstPair).not.toBeNull()

        yield* library.recordChoice({
          collectionId: collection.id,
          pairId: firstPair!.id,
          choice: 'right',
        })
        yield* library.getNextPair(collection.id)
        return { collectionId: collection.id, pair: firstPair! }
      }),
      { databaseName },
    )

    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const beforeUndo = yield* library.getCollection(collectionId)
        expect(beforeUndo?.undoActionId).toBeTruthy()

        expect(yield* library.undoLastAction(collectionId, beforeUndo!.undoActionId!)).toEqual(pair)
        const afterUndo = yield* library.getCollection(collectionId)
        expect(afterUndo?.comparisonCount).toBe(0)
        expect(afterUndo?.undoActionId).toBeNull()
        expect(
          yield* Effect.flip(library.undoLastAction(collectionId, beforeUndo!.undoActionId!)),
        ).toBeInstanceOf(ComparisonStaleError)

        // Skip and undo
        yield* library.recordChoice({ collectionId, pairId: pair.id, choice: 'skip' })
        yield* library.getNextPair(collectionId)
        const skip = yield* library.getCollection(collectionId)
        expect(yield* library.undoLastAction(collectionId, skip!.undoActionId!)).toEqual(pair)
        const afterSkipUndo = yield* library.getRanking(collectionId)
        expect(afterSkipUndo.every((site) => site.skips === 0 && site.comparisons === 0)).toBe(true)

        // Unavailable and undo
        yield* library.markSiteUnavailable({
          collectionId,
          pairId: pair.id,
          websiteId: pair.left.id,
        })
        const withUnavailable = yield* library.getCollection(collectionId)
        expect(withUnavailable?.unavailableCount).toBe(1)
        expect(yield* library.undoLastAction(collectionId, withUnavailable!.undoActionId!)).toEqual(
          pair,
        )
        const restored = yield* library.getCollection(collectionId)
        expect(restored?.availableCount).toBe(3)
        expect(restored?.unavailableCount).toBe(0)
      }),
      { databaseName },
    )
  })

  it('rejects a stale undo even if the same pair has been excluded again', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const { id } = yield* library.createCollection({
          sourceType: 'paste',
          websites: extractUrls('https://one.test https://two.test'),
        })
        const pair = yield* library.getNextPair(id)
        const exclude = { collectionId: id, pairId: pair!.id, websiteId: pair!.left.id }
        yield* library.markSiteUnavailable(exclude)
        const original = yield* library.getCollection(id)
        yield* library.undoLastAction(id, original!.undoActionId!)
        yield* library.markSiteUnavailable(exclude)
        const latest = yield* library.getCollection(id)
        expect(latest!.undoActionId).not.toBe(original!.undoActionId)
        const error = yield* Effect.flip(library.undoLastAction(id, original!.undoActionId!))
        expect(error).toBeInstanceOf(ComparisonStaleError)
        expect(yield* library.getCollection(id)).toEqual(latest)
        expect(yield* library.getNextPair(id)).toBeNull()
      }),
    )
  })

  it('restores a two-site comparison after unavailable leaves no next pair', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const collection = yield* library.createCollection({
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
          ],
        })
        const pair = yield* library.getNextPair(collection.id)
        expect(pair).not.toBeNull()

        expect(
          yield* library.markSiteUnavailable({
            collectionId: collection.id,
            pairId: pair!.id,
            websiteId: pair!.left.id,
          }),
        ).toBeNull()
        const empty = yield* library.getCollection(collection.id)
        expect(yield* library.undoLastAction(collection.id, empty!.undoActionId!)).toEqual(pair)
      }),
    )
  })

  it('round-trips the full library through Effect Schema backup validation and rejects invalid backups', async () => {
    const isoDate = '2026-07-19T12:00:00.000Z'

    const exported = await Effect.runPromise(
      Effect.gen(function* () {
        const source = yield* makeLocalLibrary({
          databaseName: `site-by-site-test-${crypto.randomUUID()}`,
        })
        const sourceCollection = yield* source.createCollection({
          name: 'Reference sites',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
            { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
          ],
        })
        const firstPair = yield* source.getNextPair(sourceCollection.id)
        yield* source.recordChoice({
          collectionId: sourceCollection.id,
          pairId: firstPair!.id,
          choice: 'left',
        })
        const currentPair = yield* source.getNextPair(sourceCollection.id)
        const backup = yield* source.exportData
        const ranking = yield* source.getRanking(sourceCollection.id)
        assert.isDefined(backup.collections[0])
        expect('lastComparisonAction' in backup.collections[0]).toBe(false)
        return { backup, sourceCollectionId: sourceCollection.id, currentPair, ranking }
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(zeroRandom, fixedClock(isoDate)))),
    )

    await runLibrary(
      Effect.gen(function* () {
        const target = yield* LocalLibrary
        const staleCollection = yield* target.createCollection({
          name: 'Replace me',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://x.test', normalizedUrl: 'https://x.test/', domain: 'x.test' },
            { inputUrl: 'https://y.test', normalizedUrl: 'https://y.test/', domain: 'y.test' },
          ],
        })

        const expected = [staleCollection]
        const versionError = yield* Effect.flip(
          target.restoreData({ ...exported.backup, version: 2 }, expected),
        )
        expect(versionError).toBeInstanceOf(BackupVersionError)

        const damaged = structuredClone(exported.backup) as unknown as {
          websites: { collectionId: string }[]
        }
        assert.isDefined(damaged.websites[0])
        damaged.websites[0].collectionId = 'missing-collection'
        const damagedError = yield* Effect.flip(target.restoreData(damaged, expected))
        expect(damagedError).toBeInstanceOf(BackupDamagedError)

        // Check the total, integer transfers and direction of the single recorded vote.
        for (const [winner, loser] of [
          [1021, 980],
          [1020.5, 979.5],
          [980, 1020],
        ] as const) {
          const damagedScores = {
            ...exported.backup,
            websites: exported.backup.websites.map((site) => ({
              ...site,
              rating: site.wins ? winner : site.losses ? loser : site.rating,
            })),
          }
          expect(yield* Effect.flip(target.restoreData(damagedScores, expected))).toBeInstanceOf(
            BackupDamagedError,
          )
        }

        // Existing data remained intact after failed restores.
        expect((yield* target.getCollection(staleCollection.id))?.name).toBe('Replace me')

        const restored = yield* target.restoreData(exported.backup, expected)
        expect(restored).toEqual({
          collectionCount: 1,
          websiteCount: 3,
          comparisonCount: 1,
        })
        expect(yield* target.getCollection(staleCollection.id)).toBeNull()
        expect(yield* target.getRanking(exported.sourceCollectionId)).toEqual(exported.ranking)
        const pair = yield* target.getNextPair(exported.sourceCollectionId)
        expect(pair).toEqual({ ...exported.currentPair, id: expect.any(String) })
        expect(pair!.id).not.toBe(exported.currentPair!.id)
        const staleVote = yield* Effect.flip(
          target.recordChoice({
            collectionId: exported.sourceCollectionId,
            pairId: exported.currentPair!.id,
            choice: 'left',
          }),
        )
        expect(staleVote).toBeInstanceOf(ComparisonStaleError)
        expect(yield* target.exportData).toEqual(exported.backup)
      }),
      { isoDate },
    )
  })

  it('does not partially restore or undo when local ID generation fails', async () => {
    let fail = false
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const collection = yield* library.createCollection({
          sourceType: 'paste',
          websites: extractUrls('https://one.test https://two.test'),
        })
        const pair = yield* library.getNextPair(collection.id)
        yield* library.recordChoice({
          collectionId: collection.id,
          pairId: pair!.id,
          choice: 'left',
        })
        const latest = yield* library.getCollection(collection.id)
        const backup = yield* library.exportData
        fail = true
        expect(yield* Effect.flip(library.restoreData(backup, [latest!]))).toBeInstanceOf(
          StorageError,
        )
        expect(yield* library.exportData).toEqual(backup)
        expect(
          yield* Effect.flip(library.undoLastAction(collection.id, latest!.undoActionId!)),
        ).toBeInstanceOf(StorageError)
        expect(yield* library.exportData).toEqual(backup)
      }),
      {
        isoDate: '2026-07-19T12:00:00.000Z',
        createId: () => {
          if (fail) {
            throw new Error('ID generation failed')
          }
          return crypto.randomUUID()
        },
      },
    )
  })

  it('rechecks every collection before replacement even when writes share a timestamp', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const input = {
          sourceType: 'paste',
          websites: extractUrls('https://one.test https://two.test'),
        } as const
        const first = yield* library.createCollection(input)
        const backup = yield* library.exportData
        expect(backup.collections[0]).not.toHaveProperty('revision')
        const second = yield* library.createCollection(input)
        expect(yield* Effect.flip(library.restoreData(backup, [first]))).toBeInstanceOf(
          LibraryChangedError,
        )

        const expected = yield* library.listCollections
        const pair = yield* library.getNextPair(second.id)
        yield* library.recordChoice({ collectionId: second.id, pairId: pair!.id, choice: 'left' })
        const voted = yield* library.exportData
        expect(yield* Effect.flip(library.restoreData(backup, expected))).toBeInstanceOf(
          LibraryChangedError,
        )
        expect(yield* library.exportData).toEqual(voted)

        const latest = yield* library.listCollections
        yield* library.restoreData(backup, latest)
        expect(yield* library.exportData).toEqual(backup)
        expect(yield* Effect.flip(library.restoreData(voted, [first]))).toBeInstanceOf(
          LibraryChangedError,
        )
      }),
      { isoDate: '2026-07-19T12:00:00.000Z' },
    )
  })

  it('keeps an existing collection unchanged when renamed to whitespace only', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const created = yield* library.createCollection({
          name: 'Editorial',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
          ],
        })

        const unchanged = yield* library.renameCollection(created.id, '   ')
        expect(unchanged?.id).toBe(created.id)
        expect(unchanged?.name).toBe('Editorial')
        expect((yield* library.getCollection(created.id))?.name).toBe('Editorial')
        expect(yield* library.renameCollection('missing-id', '   ')).toBeNull()
      }),
    )
  })

  it('cannot recreate a collection by racing a rename against deletion', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const { id } = yield* library.createCollection({
          sourceType: 'paste',
          websites: extractUrls('https://one.test https://two.test'),
        })
        yield* Effect.all(
          [library.renameCollection(id, 'New name'), library.deleteCollection(id)],
          {
            concurrency: 2,
          },
        )
        expect(yield* library.getCollection(id)).toBeNull()
        expect(yield* library.exportData).toMatchObject({
          collections: [],
          websites: [],
          comparisons: [],
        })
      }),
    )
  })

  it('deletes a collection with its websites and comparisons without affecting others', async () => {
    await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const target = yield* library.createCollection({
          name: 'Delete me',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
          ],
        })
        const kept = yield* library.createCollection({
          name: 'Keep me',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
            { inputUrl: 'https://d.test', normalizedUrl: 'https://d.test/', domain: 'd.test' },
          ],
        })
        const pair = yield* library.getNextPair(target.id)
        yield* library.recordChoice({
          collectionId: target.id,
          pairId: pair!.id,
          choice: 'left',
        })

        expect(yield* library.deleteCollection('missing-id')).toBe(false)
        expect(yield* library.deleteCollection(target.id)).toBe(true)
        expect(yield* library.getCollection(target.id)).toBeNull()
        expect(yield* library.getRanking(target.id)).toEqual([])
        expect((yield* library.listCollections).map((c) => c.id)).toEqual([kept.id])

        const exported = yield* library.exportData
        expect(exported.collections.map((c) => c.id)).toEqual([kept.id])
        expect(exported.websites).toHaveLength(2)
        expect(exported.comparisons).toHaveLength(0)
      }),
    )
  })

  it('restores unavailable sites and removes sites while recomputing ratings and backup invariants', async () => {
    const isoDate = '2026-07-19T12:00:00.000Z'
    const exported = await runLibrary(
      Effect.gen(function* () {
        const library = yield* LocalLibrary
        const created = yield* library.createCollection({
          name: 'Curated',
          sourceType: 'paste',
          websites: [
            { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
            { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
            { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
          ],
        })

        // Vote on the first pair (a vs b), then vote on a second pair involving c.
        const firstPair = yield* library.getNextPair(created.id)
        yield* library.recordChoice({
          collectionId: created.id,
          pairId: firstPair!.id,
          choice: 'left',
        })
        const secondPair = yield* library.getNextPair(created.id)
        yield* library.recordChoice({
          collectionId: created.id,
          pairId: secondPair!.id,
          choice: 'right',
        })

        // Mark one site unavailable, then restore it and verify it is ready again.
        const thirdPair = yield* library.getNextPair(created.id)
        const markedId = thirdPair!.left.id
        yield* library.markSiteUnavailable({
          collectionId: created.id,
          pairId: thirdPair!.id,
          websiteId: markedId,
        })
        const whileUnavailable = yield* library.getCollection(created.id)
        expect(whileUnavailable?.unavailableCount).toBe(1)

        const restored = yield* library.restoreSite({
          collectionId: created.id,
          websiteId: markedId,
        })
        expect(restored?.unavailableCount).toBe(0)
        expect(restored?.availableCount).toBe(3)
        expect(restored?.undoActionId).toBeNull()

        const beforeStaleRemoval = yield* library.exportData
        yield* library.removeSite({ collectionId: created.id, websiteId: markedId })
        expect(yield* library.exportData).toEqual(beforeStaleRemoval)

        // Exclude a participant of the first comparison before removing it.
        const pair = yield* library.getNextPair(created.id)
        const removedId = [firstPair!.left.id, firstPair!.right.id].includes(pair!.left.id)
          ? pair!.left.id
          : pair!.right.id
        const site = { collectionId: created.id, websiteId: removedId }
        yield* library.markSiteUnavailable({ ...site, pairId: pair!.id })
        const removed = yield* library.removeSite(site)
        expect(removed?.websiteCount).toBe(2)
        expect(yield* library.restoreSite(site)).toEqual(removed)

        const ranking = yield* library.getRanking(created.id)
        expect(ranking).toHaveLength(2)
        expect(ranking.map((row) => row.id)).not.toContain(removedId)

        const backup = yield* library.exportData
        expect(backup.websites).toHaveLength(2)
        expect(
          backup.comparisons.every(
            (comparison) =>
              comparison.leftWebsiteId !== removedId && comparison.rightWebsiteId !== removedId,
          ),
        ).toBe(true)

        return backup
      }),
      { isoDate },
    )

    // Verify the exported backup after site removal passes full schema & reference validation.
    await runLibrary(
      Effect.gen(function* () {
        const target = yield* LocalLibrary
        const restored = yield* target.restoreData(exported, [])
        expect(restored.websiteCount).toBe(2)
      }),
      { isoDate },
    )
  })
})

function pickRankingFields(site: {
  readonly id: string
  readonly rating: number
  readonly wins: number
  readonly losses: number
  readonly comparisons: number
}) {
  return {
    id: site.id,
    rating: site.rating,
    wins: site.wins,
    losses: site.losses,
    comparisons: site.comparisons,
  }
}
