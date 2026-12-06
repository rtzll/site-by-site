import { Match, Schema } from 'effect'

import type { WebsiteRecord } from './library.ts'

export const RankingExportFormat = Schema.Literals(['markdown', 'csv'])
export type RankingExportFormat = typeof RankingExportFormat.Type

export interface RankingExportFile {
  readonly filename: string
  readonly mimeType: string
  readonly content: string
}

export function slugifyCollectionName(name: string): string {
  const slug = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
  return slug || 'ranking'
}

function escapeMarkdownCell(value: string): string {
  return value
    .replaceAll('\\', String.raw`\\`)
    .replaceAll('|', String.raw`\|`)
    .replaceAll('\n', ' ')
}

function escapeMarkdownLabel(value: string): string {
  return escapeMarkdownCell(value)
    .replaceAll('[', String.raw`\[`)
    .replaceAll(']', String.raw`\]`)
}

function escapeCsvCell(value: number | string): string {
  const raw = String(value)
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`
  }
  return raw
}

export function formatRankingExport(
  collectionName: string,
  ranking: readonly WebsiteRecord[],
  format: RankingExportFormat,
): RankingExportFile {
  const slug = slugifyCollectionName(collectionName)

  return Match.value(format).pipe(
    Match.when('markdown', () => {
      const header = [
        `# ${collectionName.trim() || 'Ranking'}`,
        '',
        '| # | Website | Score | Comparisons | Status |',
        '| ---: | --- | ---: | ---: | --- |',
      ]
      const rows = ranking.map((website, index) => {
        const label = escapeMarkdownLabel(website.title ?? website.domain)
        const link = `[${label}](${website.normalizedUrl})`
        return `| ${index + 1} | ${link} | ${website.rating} | ${website.comparisons} | ${website.status} |`
      })
      return {
        filename: `${slug}-ranking.md`,
        mimeType: 'text/markdown;charset=utf-8',
        content: `${[...header, ...rows].join('\n')}\n`,
      }
    }),
    Match.when('csv', () => {
      const header = 'rank,domain,url,score,comparisons,wins,losses,skips,status'
      const rows = ranking.map((website, index) =>
        [
          index + 1,
          website.domain,
          website.normalizedUrl,
          website.rating,
          website.comparisons,
          website.wins,
          website.losses,
          website.skips,
          website.status,
        ]
          .map(escapeCsvCell)
          .join(','),
      )
      return {
        filename: `${slug}-ranking.csv`,
        mimeType: 'text/csv;charset=utf-8',
        content: `${[header, ...rows].join('\n')}\n`,
      }
    }),
    Match.exhaustive,
  )
}
