import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vite-plus/test'

import { openLocalLibrary } from './local-library.ts'

describe('LocalLibrary', () => {
  it('creates a persistent collection without requiring a name', async () => {
    const databaseName = `site-by-site-test-${crypto.randomUUID()}`
    const library = await openLocalLibrary({ databaseName, random: () => 0 })

    const collection = await library.createCollection({
      sourceType: 'paste',
      websites: [
        { inputUrl: 'example.com', normalizedUrl: 'https://example.com/', domain: 'example.com' },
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

    expect(collection.name).toBe('Untitled collection')
    expect(collection.websiteCount).toBe(2)

    const reopened = await openLocalLibrary({ databaseName, random: () => 0 })
    expect(await reopened.getCollection(collection.id)).toEqual(collection)
  })

  it('keeps the current pair across reads and records a choice atomically', async () => {
    const library = await openLocalLibrary({
      databaseName: `site-by-site-test-${crypto.randomUUID()}`,
      random: () => 0,
    })
    const collection = await library.createCollection({
      name: 'References',
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
        { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
        { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
      ],
    })

    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()
    expect(await library.getNextPair(collection.id)).toEqual(pair)

    await library.recordChoice({ collectionId: collection.id, pairId: pair!.id, choice: 'left' })

    const ranking = await library.getRanking(collection.id)
    expect(pickRankingFields(ranking[0]!)).toEqual({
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
    expect((await library.getCollection(collection.id))?.comparisonCount).toBe(1)
    expect((await library.getNextPair(collection.id))?.id).not.toBe(pair!.id)
  })

  it('marks a failed site locally and excludes it from later pairs', async () => {
    const library = await openLocalLibrary({
      databaseName: `site-by-site-test-${crypto.randomUUID()}`,
      random: () => 0,
    })
    const collection = await library.createCollection({
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
        { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
        { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
      ],
    })
    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()

    const replacement = await library.markSiteUnavailable({
      collectionId: collection.id,
      pairId: pair!.id,
      websiteId: pair!.left.id,
    })

    expect(replacement).not.toBeNull()
    expect([replacement!.left.id, replacement!.right.id]).not.toContain(pair!.left.id)
    const summary = await library.getCollection(collection.id)
    expect(summary?.availableCount).toBe(2)
    expect(summary?.unavailableCount).toBe(1)
  })

  it('only marks a website from the current pair unavailable', async () => {
    const library = await openLocalLibrary({
      databaseName: `site-by-site-test-${crypto.randomUUID()}`,
      random: () => 0,
    })
    const collection = await library.createCollection({
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
        { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
        { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
      ],
    })
    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()
    const outsideSite = (await library.getRanking(collection.id)).find(
      (site) => ![pair!.left.id, pair!.right.id].includes(site.id),
    )
    expect(outsideSite).toBeDefined()

    await expect(
      library.markSiteUnavailable({
        collectionId: collection.id,
        pairId: pair!.id,
        websiteId: outsideSite!.id,
      }),
    ).rejects.toThrow(/current comparison/)
  })

  it('undoes a vote and restores the exact previous pair', async () => {
    const library = await createThreeSiteLibrary()
    const collection = (await library.listCollections())[0]!
    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()

    await library.recordChoice({ collectionId: collection.id, pairId: pair!.id, choice: 'left' })
    await library.getNextPair(collection.id)
    expect((await library.getCollection(collection.id))?.canUndoLastAction).toBe(true)

    expect(await library.undoLastAction(collection.id)).toEqual(pair)
    const ranking = await library.getRanking(collection.id)
    expect(ranking.map(pickComparisonFields)).toEqual(
      ranking.map((website) => ({
        id: website.id,
        rating: 1000,
        comparisons: 0,
        wins: 0,
        losses: 0,
        skips: 0,
        status: 'ready',
      })),
    )
    const restored = await library.getCollection(collection.id)
    expect(restored?.comparisonCount).toBe(0)
    expect(restored?.canUndoLastAction).toBe(false)
    expect(await library.getNextPair(collection.id)).toEqual(pair)
    expect(await library.undoLastAction(collection.id)).toBeNull()
  })

  it('persists the undo snapshot when the library is reopened', async () => {
    const databaseName = `site-by-site-test-${crypto.randomUUID()}`
    const library = await openLocalLibrary({ databaseName, random: () => 0 })
    const collection = await library.createCollection({
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
        { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
        { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
      ],
    })
    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()
    await library.recordChoice({ collectionId: collection.id, pairId: pair!.id, choice: 'right' })
    await library.getNextPair(collection.id)

    const reopened = await openLocalLibrary({ databaseName, random: () => 0 })
    expect((await reopened.getCollection(collection.id))?.canUndoLastAction).toBe(true)
    expect(await reopened.undoLastAction(collection.id)).toEqual(pair)
    expect((await reopened.getCollection(collection.id))?.comparisonCount).toBe(0)
  })

  it('undoes a skipped comparison', async () => {
    const library = await createThreeSiteLibrary()
    const collection = (await library.listCollections())[0]!
    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()

    await library.recordChoice({ collectionId: collection.id, pairId: pair!.id, choice: 'skip' })
    await library.getNextPair(collection.id)
    expect(await library.undoLastAction(collection.id)).toEqual(pair)

    const restoredSites = await library.getRanking(collection.id)
    expect(restoredSites.every((website) => website.comparisons === 0)).toBe(true)
    expect(restoredSites.every((website) => website.skips === 0)).toBe(true)
    expect((await library.getCollection(collection.id))?.comparisonCount).toBe(0)
  })

  it('undoes an unavailable-site action', async () => {
    const library = await createThreeSiteLibrary()
    const collection = (await library.listCollections())[0]!
    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()

    await library.markSiteUnavailable({
      collectionId: collection.id,
      pairId: pair!.id,
      websiteId: pair!.left.id,
    })
    expect((await library.getCollection(collection.id))?.unavailableCount).toBe(1)

    expect(await library.undoLastAction(collection.id)).toEqual(pair)
    const restored = await library.getCollection(collection.id)
    expect(restored?.availableCount).toBe(3)
    expect(restored?.unavailableCount).toBe(0)
    expect(await library.getNextPair(collection.id)).toEqual(pair)
  })

  it('restores a two-site comparison after unavailable leaves no next pair', async () => {
    const library = await openLocalLibrary({
      databaseName: `site-by-site-test-${crypto.randomUUID()}`,
      random: () => 0,
    })
    const collection = await library.createCollection({
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
        { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
      ],
    })
    const pair = await library.getNextPair(collection.id)
    expect(pair).not.toBeNull()

    expect(
      await library.markSiteUnavailable({
        collectionId: collection.id,
        pairId: pair!.id,
        websiteId: pair!.left.id,
      }),
    ).toBeNull()
    expect(await library.undoLastAction(collection.id)).toEqual(pair)
  })

  it('round-trips the full library through a backup and replaces existing data', async () => {
    const now = () => Date.parse('2026-07-19T12:00:00.000Z')
    const source = await openLocalLibrary({
      databaseName: `site-by-site-test-${crypto.randomUUID()}`,
      random: () => 0,
      now,
    })
    const sourceCollection = await source.createCollection({
      name: 'Reference sites',
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
        { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
        { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
      ],
    })
    const firstPair = await source.getNextPair(sourceCollection.id)
    expect(firstPair).not.toBeNull()
    await source.recordChoice({
      collectionId: sourceCollection.id,
      pairId: firstPair!.id,
      choice: 'left',
    })
    const currentPair = await source.getNextPair(sourceCollection.id)
    expect(currentPair).not.toBeNull()
    const backup = await source.exportData()
    expect('lastComparisonAction' in backup.collections[0]!).toBe(false)

    const target = await openLocalLibrary({
      databaseName: `site-by-site-test-${crypto.randomUUID()}`,
      random: () => 0,
      now,
    })
    const staleCollection = await target.createCollection({
      name: 'Replace me',
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://x.test', normalizedUrl: 'https://x.test/', domain: 'x.test' },
        { inputUrl: 'https://y.test', normalizedUrl: 'https://y.test/', domain: 'y.test' },
      ],
    })

    expect(await target.restoreData(backup)).toEqual({
      collectionCount: 1,
      websiteCount: 3,
      comparisonCount: 1,
    })
    expect(await target.getCollection(staleCollection.id)).toBeNull()
    expect(await target.getRanking(sourceCollection.id)).toEqual(
      await source.getRanking(sourceCollection.id),
    )
    expect(await target.getNextPair(sourceCollection.id)).toEqual(currentPair)
    const restoredCollection = await target.getCollection(sourceCollection.id)
    expect(restoredCollection?.name).toBe('Reference sites')
    expect(restoredCollection?.comparisonCount).toBe(1)
    expect(restoredCollection?.canUndoLastAction).toBe(false)
    expect(await target.exportData()).toEqual(backup)
  })

  it('rejects invalid backups without changing the existing library', async () => {
    const now = () => Date.parse('2026-07-19T12:00:00.000Z')
    const library = await openLocalLibrary({
      databaseName: `site-by-site-test-${crypto.randomUUID()}`,
      random: () => 0,
      now,
    })
    await library.createCollection({
      name: 'Keep me',
      sourceType: 'paste',
      websites: [
        { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
        { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
      ],
    })
    const before = await library.exportData()

    await expect(library.restoreData({ ...before, version: 2 })).rejects.toThrow(
      /version is not supported/,
    )
    expect(await library.exportData()).toEqual(before)

    const damaged = structuredClone(before)
    damaged.websites[0]!.collectionId = 'missing-collection'
    await expect(library.restoreData(damaged)).rejects.toThrow(/damaged or incomplete/)
    expect(await library.exportData()).toEqual(before)
  })
})

async function createThreeSiteLibrary() {
  const library = await openLocalLibrary({
    databaseName: `site-by-site-test-${crypto.randomUUID()}`,
    random: () => 0,
  })
  await library.createCollection({
    sourceType: 'paste',
    websites: [
      { inputUrl: 'https://a.test', normalizedUrl: 'https://a.test/', domain: 'a.test' },
      { inputUrl: 'https://b.test', normalizedUrl: 'https://b.test/', domain: 'b.test' },
      { inputUrl: 'https://c.test', normalizedUrl: 'https://c.test/', domain: 'c.test' },
    ],
  })
  return library
}

function pickRankingFields(site: {
  id: string
  rating: number
  wins: number
  losses: number
  comparisons: number
}) {
  return {
    id: site.id,
    rating: site.rating,
    wins: site.wins,
    losses: site.losses,
    comparisons: site.comparisons,
  }
}

function pickComparisonFields(site: {
  id: string
  rating: number
  comparisons: number
  wins: number
  losses: number
  skips: number
  status: 'ready' | 'unavailable'
}) {
  return {
    id: site.id,
    rating: site.rating,
    comparisons: site.comparisons,
    wins: site.wins,
    losses: site.losses,
    skips: site.skips,
    status: site.status,
  }
}
