import { describe, expect, it } from 'vite-plus/test'

import { pairKey, selectPair, type RankedWebsite } from './pair-selector.ts'

const sites: RankedWebsite[] = [
  { id: 'a', rating: 1510, comparisons: 0 },
  { id: 'b', rating: 1500, comparisons: 4 },
  { id: 'c', rating: 1490, comparisons: 4 },
]

describe('pair selection', () => {
  it('prioritizes an under-exposed site', () => {
    const pair = selectPair(sites, new Set(), () => 0.5)
    expect(pair).not.toBeNull()
    expect(pair!.websiteAId === 'a' || pair!.websiteBId === 'a').toBe(true)
  })

  it('avoids recent pairs when another pair is available', () => {
    const pair = selectPair(sites, new Set([pairKey('a', 'b')]), () => 0.5)
    expect(pair).not.toBeNull()
    expect(pairKey(pair!.websiteAId, pair!.websiteBId)).not.toBe(pairKey('a', 'b'))
  })

  it('returns null with fewer than two sites', () => {
    expect(selectPair(sites.slice(0, 1), new Set(), () => 0.5)).toBeNull()
  })
})
