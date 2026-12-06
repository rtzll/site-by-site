import { describe, expect, it } from 'vite-plus/test'

import type { WebsiteRecord } from './library.ts'
import { formatRankingExport, slugifyCollectionName } from './ranking-export.ts'

const sampleRanking: readonly WebsiteRecord[] = [
  {
    id: 'site-1',
    collectionId: 'col-1',
    inputUrl: 'https://alpha.test',
    normalizedUrl: 'https://alpha.test/',
    domain: 'alpha.test',
    title: 'Alpha | Studio [2026]',
    status: 'ready',
    rating: 1020,
    comparisons: 1,
    wins: 1,
    losses: 0,
    skips: 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  },
  {
    id: 'site-2',
    collectionId: 'col-1',
    inputUrl: 'https://beta.test/?q="a,b"',
    normalizedUrl: 'https://beta.test/?q=%22a,b%22',
    domain: 'beta.test',
    title: null,
    status: 'unavailable',
    rating: 980,
    comparisons: 1,
    wins: 0,
    losses: 1,
    skips: 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  },
]

describe('ranking export formatting', () => {
  it('slugifies collection names with a fallback', () => {
    expect(slugifyCollectionName('Favorite Design Studios!!')).toBe('favorite-design-studios')
    expect(slugifyCollectionName('   ')).toBe('ranking')
  })

  it('formats a Markdown table with escaped link labels', () => {
    const exported = formatRankingExport('Favorite Studios', sampleRanking, 'markdown')
    expect(exported.filename).toBe('favorite-studios-ranking.md')
    expect(exported.mimeType).toBe('text/markdown;charset=utf-8')
    expect(exported.content).toBe(
      [
        '# Favorite Studios',
        '',
        '| # | Website | Score | Comparisons | Status |',
        '| ---: | --- | ---: | ---: | --- |',
        String.raw`| 1 | [Alpha \| Studio \[2026\]](https://alpha.test/) | 1020 | 1 | ready |`,
        '| 2 | [beta.test](https://beta.test/?q=%22a,b%22) | 980 | 1 | unavailable |',
        '',
      ].join('\n'),
    )
  })

  it('formats RFC 4180 CSV with quoted commas', () => {
    const exported = formatRankingExport('Favorite Studios', sampleRanking, 'csv')
    expect(exported.filename).toBe('favorite-studios-ranking.csv')
    expect(exported.mimeType).toBe('text/csv;charset=utf-8')
    expect(exported.content).toBe(
      [
        'rank,domain,url,score,comparisons,wins,losses,skips,status',
        '1,alpha.test,https://alpha.test/,1020,1,1,0,0,ready',
        '2,beta.test,"https://beta.test/?q=%22a,b%22",980,1,0,1,0,unavailable',
        '',
      ].join('\n'),
    )
  })
})
