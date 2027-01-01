import { Effect, Match, Schema } from 'effect'

import { initialRating } from '../services/elo.ts'
import { pairKey } from '../services/pair-selector.ts'
import { normalizeUrl } from '../utils/urls.ts'

const TrimmedNonEmptyString = Schema.String.check(Schema.isMinLength(1), Schema.isTrimmed())

const CollectionName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(80),
  Schema.isTrimmed(),
)

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const IsoTimestamp = Schema.String.check(
  Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
)

export const SourceType = Schema.Literals(['bookmarks', 'paste', 'demo'])
export type SourceType = typeof SourceType.Type

export const VoteChoice = Schema.Literals(['left', 'right', 'skip'])
export type VoteChoice = typeof VoteChoice.Type

const WebsiteStatus = Schema.Literals(['ready', 'unavailable'])

export const ImportedUrl = Schema.Struct({
  inputUrl: Schema.String,
  normalizedUrl: Schema.String,
  domain: Schema.String,
})
export type ImportedUrl = typeof ImportedUrl.Type

export const BookmarkFolder = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  urls: Schema.Array(Schema.String),
})
export type BookmarkFolder = typeof BookmarkFolder.Type

export const CollectionSummary = Schema.Struct({
  id: Schema.String,
  revision: Schema.String,
  name: Schema.String,
  sourceType: SourceType,
  websiteCount: NonNegativeInt,
  availableCount: NonNegativeInt,
  unavailableCount: NonNegativeInt,
  comparisonCount: NonNegativeInt,
  undoActionId: Schema.NullOr(Schema.String),
  createdAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
})
export type CollectionSummary = typeof CollectionSummary.Type

export const LibraryRevision = Schema.Array(
  Schema.Struct({ id: Schema.String, revision: Schema.String }),
)
export type LibraryRevision = typeof LibraryRevision.Type

export const WebsiteRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  collectionId: TrimmedNonEmptyString,
  inputUrl: TrimmedNonEmptyString,
  normalizedUrl: TrimmedNonEmptyString,
  domain: TrimmedNonEmptyString,
  title: Schema.NullOr(Schema.String),
  status: WebsiteStatus,
  rating: Schema.Finite,
  comparisons: NonNegativeInt,
  wins: NonNegativeInt,
  losses: NonNegativeInt,
  skips: NonNegativeInt,
  createdAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
})
export type WebsiteRecord = typeof WebsiteRecord.Type

const ComparisonWebsite = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  domain: Schema.String,
  title: Schema.NullOr(Schema.String),
})

export const ComparisonPair = Schema.Struct({
  id: Schema.String,
  left: ComparisonWebsite,
  right: ComparisonWebsite,
})
export type ComparisonPair = typeof ComparisonPair.Type

export const ComparisonSnapshot = Schema.Struct({
  collection: Schema.NullOr(CollectionSummary),
  pair: Schema.NullOr(ComparisonPair),
})
export type ComparisonSnapshot = typeof ComparisonSnapshot.Type

export const RankingSnapshot = Schema.Struct({
  collection: Schema.NullOr(CollectionSummary),
  ranking: Schema.Array(WebsiteRecord),
})
export type RankingSnapshot = typeof RankingSnapshot.Type

export const BackupCurrentPair = Schema.Struct({
  id: TrimmedNonEmptyString,
  leftWebsiteId: TrimmedNonEmptyString,
  rightWebsiteId: TrimmedNonEmptyString,
})
export type BackupCurrentPair = typeof BackupCurrentPair.Type

export const BackupCollection = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: CollectionName,
  sourceType: SourceType,
  currentPair: Schema.NullOr(BackupCurrentPair),
  createdAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
}).check(Schema.makeFilter((collection) => collection.updatedAt >= collection.createdAt))
export type BackupCollection = typeof BackupCollection.Type

const ValidatedBackupWebsite = WebsiteRecord.check(
  Schema.makeFilter((website) => {
    const normalizedStoredUrl = normalizeUrl(website.normalizedUrl)
    const normalizedInputUrl = normalizeUrl(website.inputUrl)
    return (
      normalizedStoredUrl !== null &&
      normalizedInputUrl !== null &&
      normalizedStoredUrl.normalizedUrl === website.normalizedUrl &&
      normalizedStoredUrl.domain === website.domain &&
      normalizedInputUrl.normalizedUrl === website.normalizedUrl &&
      Number.isSafeInteger(website.rating) &&
      (website.wins > 0 || website.rating <= initialRating) &&
      (website.losses > 0 || website.rating >= initialRating) &&
      website.wins + website.losses + website.skips === website.comparisons &&
      website.updatedAt >= website.createdAt
    )
  }),
)

export const BackupComparison = Schema.Struct({
  id: TrimmedNonEmptyString,
  collectionId: TrimmedNonEmptyString,
  pairKey: TrimmedNonEmptyString,
  leftWebsiteId: TrimmedNonEmptyString,
  rightWebsiteId: TrimmedNonEmptyString,
  choice: VoteChoice,
  winnerWebsiteId: Schema.NullOr(Schema.String),
  createdAt: NonNegativeInt,
})
export type BackupComparison = typeof BackupComparison.Type

function hasValidBackupReferences(backup: {
  readonly collections: readonly BackupCollection[]
  readonly websites: readonly WebsiteRecord[]
  readonly comparisons: readonly BackupComparison[]
}): boolean {
  const collectionIds = uniqueRecordMap(backup.collections)
  const websiteIds = uniqueRecordMap(backup.websites)
  if (!collectionIds || !websiteIds || !uniqueRecordMap(backup.comparisons)) {
    return false
  }

  const collectionUrls = new Set<string>()
  const ratingDeltas = new Map<string, number>()
  for (const website of backup.websites) {
    if (!collectionIds.has(website.collectionId)) {
      return false
    }
    const collectionUrl = `${website.collectionId}\u0000${website.normalizedUrl}`
    if (collectionUrls.has(collectionUrl)) {
      return false
    }
    collectionUrls.add(collectionUrl)
    const previous = ratingDeltas.get(website.collectionId) ?? 0
    ratingDeltas.set(website.collectionId, previous + website.rating - initialRating)
  }

  for (const collection of backup.collections) {
    // Each vote transfers an integer number of points within one collection.
    if ((ratingDeltas.get(collection.id) ?? 0) !== 0) {
      return false
    }
    if (collection.currentPair) {
      const left = websiteIds.get(collection.currentPair.leftWebsiteId)
      const right = websiteIds.get(collection.currentPair.rightWebsiteId)
      if (
        !left ||
        !right ||
        left.id === right.id ||
        left.collectionId !== collection.id ||
        right.collectionId !== collection.id ||
        left.status !== 'ready' ||
        right.status !== 'ready'
      ) {
        return false
      }
    }
  }

  const aggregateByWebsite = new Map(
    backup.websites.map((website) => [
      website.id,
      { comparisons: 0, wins: 0, losses: 0, skips: 0 },
    ]),
  )

  for (const comparison of backup.comparisons) {
    const left = websiteIds.get(comparison.leftWebsiteId)
    const right = websiteIds.get(comparison.rightWebsiteId)
    const expectedWinner =
      comparison.choice === 'left'
        ? comparison.leftWebsiteId
        : comparison.choice === 'right'
          ? comparison.rightWebsiteId
          : null

    if (
      !collectionIds.has(comparison.collectionId) ||
      !left ||
      !right ||
      left.id === right.id ||
      left.collectionId !== comparison.collectionId ||
      right.collectionId !== comparison.collectionId ||
      comparison.pairKey !== pairKey(left.id, right.id) ||
      comparison.winnerWebsiteId !== expectedWinner
    ) {
      return false
    }

    const leftAggregate = aggregateByWebsite.get(left.id)!
    const rightAggregate = aggregateByWebsite.get(right.id)!
    leftAggregate.comparisons += 1
    rightAggregate.comparisons += 1
    if (comparison.choice === 'skip') {
      leftAggregate.skips += 1
      rightAggregate.skips += 1
    } else if (comparison.choice === 'left') {
      leftAggregate.wins += 1
      rightAggregate.losses += 1
    } else {
      rightAggregate.wins += 1
      leftAggregate.losses += 1
    }
  }

  for (const website of backup.websites) {
    const aggregate = aggregateByWebsite.get(website.id)!
    if (
      website.comparisons !== aggregate.comparisons ||
      website.wins !== aggregate.wins ||
      website.losses !== aggregate.losses ||
      website.skips !== aggregate.skips
    ) {
      return false
    }
  }

  return true
}

function uniqueRecordMap<T extends { readonly id: string }>(
  records: readonly T[],
): Map<string, T> | null {
  const map = new Map<string, T>()
  for (const record of records) {
    if (map.has(record.id)) {
      return null
    }
    map.set(record.id, record)
  }
  return map
}

export const LocalLibraryExport = Schema.Struct({
  format: Schema.Literal('site-by-site-library'),
  version: Schema.Literal(1),
  exportedAt: IsoTimestamp,
  collections: Schema.Array(BackupCollection),
  websites: Schema.Array(ValidatedBackupWebsite),
  comparisons: Schema.Array(BackupComparison),
}).check(Schema.makeFilter(hasValidBackupReferences))
export type LocalLibraryExport = typeof LocalLibraryExport.Type

export const RestoreSummary = Schema.Struct({
  collectionCount: NonNegativeInt,
  websiteCount: NonNegativeInt,
  comparisonCount: NonNegativeInt,
})
export type RestoreSummary = typeof RestoreSummary.Type

export class LibraryOpenError extends Schema.TaggedError<
  LibraryOpenError,
  { readonly brand: unique symbol }
>()('LibraryOpenError', {
  reason: Schema.String,
}) {}

export class StorageError extends Schema.TaggedError<
  StorageError,
  { readonly brand: unique symbol }
>()('StorageError', {
  operation: Schema.String,
  reason: Schema.String,
}) {}

export class ComparisonStaleError extends Schema.TaggedError<
  ComparisonStaleError,
  { readonly brand: unique symbol }
>()('ComparisonStaleError', {}) {}

export class WebsiteMissingError extends Schema.TaggedError<
  WebsiteMissingError,
  { readonly brand: unique symbol }
>()('WebsiteMissingError', {}) {}

export class WebsiteNotInComparisonError extends Schema.TaggedError<
  WebsiteNotInComparisonError,
  { readonly brand: unique symbol }
>()('WebsiteNotInComparisonError', {}) {}

class BackupFormatError extends Schema.TaggedError<
  BackupFormatError,
  { readonly brand: unique symbol }
>()('BackupFormatError', {}) {}

export class BackupVersionError extends Schema.TaggedError<
  BackupVersionError,
  { readonly brand: unique symbol }
>()(
  'BackupVersionError',
  // oxlint-disable-next-line effecttsgo/schema-number -- the version comes from the user's file, where JSON such as 1e999 parses to Infinity and must still report an unsupported version
  { version: Schema.Number },
) {}

export class BackupDamagedError extends Schema.TaggedError<
  BackupDamagedError,
  { readonly brand: unique symbol }
>()('BackupDamagedError', {}) {}

export class LibraryChangedError extends Schema.TaggedError<
  LibraryChangedError,
  { readonly brand: unique symbol }
>()('LibraryChangedError', {}) {}

export const BackupParseError = Schema.Union([
  BackupFormatError,
  BackupVersionError,
  BackupDamagedError,
])
export type BackupParseError = typeof BackupParseError.Type

export const LibraryError = Schema.Union([
  LibraryOpenError,
  LibraryChangedError,
  StorageError,
  ComparisonStaleError,
  WebsiteMissingError,
  WebsiteNotInComparisonError,
  BackupFormatError,
  BackupVersionError,
  BackupDamagedError,
])
export type LibraryError = typeof LibraryError.Type

const decodeBackup = Schema.decodeUnknownEffect(LocalLibraryExport)

export function parseLocalLibraryExport(
  value: unknown,
): Effect.Effect<LocalLibraryExport, BackupParseError> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    (value as Record<string, unknown>).format !== 'site-by-site-library'
  ) {
    return Effect.fail(new BackupFormatError())
  }
  const { version } = value as Record<string, unknown>
  if (typeof version !== 'number') {
    return Effect.fail(new BackupDamagedError())
  }
  if (version !== 1) {
    return Effect.fail(new BackupVersionError({ version }))
  }
  return decodeBackup(value).pipe(Effect.mapError(() => new BackupDamagedError()))
}

export function formatLibraryError(error: LibraryError, fallback?: string): string {
  return Match.value(error).pipe(
    Match.tagsExhaustive({
      LibraryOpenError: (e) => e.reason || (fallback ?? 'Your local library could not be opened.'),
      LibraryChangedError: () =>
        'Your library changed. Review the latest changes and select the backup again to replace them.',
      StorageError: (e) => e.reason || (fallback ?? 'Your local library could not be updated.'),
      ComparisonStaleError: () => 'This comparison is no longer current.',
      WebsiteMissingError: () => 'A website in this comparison no longer exists.',
      WebsiteNotInComparisonError: () => 'That website is not part of the current comparison.',
      BackupFormatError: () => 'This is not a Site by Site backup.',
      BackupVersionError: () => 'This backup version is not supported.',
      BackupDamagedError: () => 'This backup file is damaged or incomplete.',
    }),
  )
}
