import { Effect } from 'effect'
import { Router } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { describe, expect, it } from 'vite-plus/test'

import { CompareStage, CompareStageEvent } from '../components/compare-stage.ts'
import { LibraryBackup } from '../components/library-backup.ts'
import {
  AddWebsites,
  DeleteCollection,
  ExportBackup,
  MarkSiteUnavailable,
  RefreshComparison,
  RemoveSite,
  RenameCollection,
  RestoreBackup,
  RestoreSite,
  SubmitChoice,
  SyncCrossTabLibrary,
  UndoLastAction,
} from '../data/library-queries.ts'
import {
  ComparisonStaleError,
  LibraryChangedError,
  LibraryOpenError,
  type CollectionSummary,
  type ComparisonPair,
  type LocalLibraryExport,
  type WebsiteRecord,
} from '../domain/library.ts'
import { CollectionPage } from './collection-page.ts'
import { ClearNotice, ComparePage } from './compare-page.ts'
import { ExportRanking, RankingPage } from './ranking-page.ts'

const sampleCollection: CollectionSummary = {
  id: 'col-1',
  name: 'Design references',
  sourceType: 'paste',
  websiteCount: 2,
  availableCount: 2,
  unavailableCount: 0,
  comparisonCount: 0,
  undoActionId: null,
  revision: 'revision-1',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}

const samplePair: ComparisonPair = {
  id: 'pair-1',
  left: { id: 'site-1', url: 'https://alpha.test/', domain: 'alpha.test', title: null },
  right: { id: 'site-2', url: 'https://beta.test/', domain: 'beta.test', title: null },
}

const nextPair: ComparisonPair = {
  id: 'pair-2',
  left: { id: 'site-2', url: 'https://beta.test/', domain: 'beta.test', title: null },
  right: { id: 'site-1', url: 'https://alpha.test/', domain: 'alpha.test', title: null },
}

const sampleBackup: LocalLibraryExport = {
  format: 'site-by-site-library',
  version: 1,
  exportedAt: '2026-07-19T12:00:00.000Z',
  collections: [
    {
      id: 'col-1',
      name: 'Design references',
      sourceType: 'paste',
      currentPair: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ],
  websites: [
    {
      id: 'site-1',
      collectionId: 'col-1',
      inputUrl: 'https://alpha.test',
      normalizedUrl: 'https://alpha.test/',
      domain: 'alpha.test',
      title: null,
      status: 'ready',
      rating: 1000,
      comparisons: 0,
      wins: 0,
      losses: 0,
      skips: 0,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ],
  comparisons: [],
}

const unavailableSite: WebsiteRecord = {
  id: 'site-2',
  collectionId: 'col-1',
  inputUrl: 'https://beta.test',
  normalizedUrl: 'https://beta.test/',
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
}

describe('Page & component state machines (HtmlScene)', () => {
  it('handles CollectionPage loading, renaming via h.isRunning, unavailable sites, and deletion synchronously', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CollectionPage, { collectionId: 'col-1' })

      s.expect(Locator.text('Opening your local library…'))
        .toExist()
        .loaded('collection', sampleCollection)
        .loaded('ranking', { collection: sampleCollection, ranking: [] })
        .expect(HtmlLocator.role('heading', { name: 'Design references' }))
        .toExist()

      // Renaming drives Saving… state via h.isRunning(RenameCollection).
      s.type(HtmlLocator.label('Collection name'), 'Typography')
        .click(HtmlLocator.role('button', { name: 'Rename' }))
        .expect(HtmlLocator.role('button', { name: 'Saving…' }))
        .toBeDisabled()
        .expectExact(RenameCollection)
        .check((current) => {
          expect(current.pending[0]!.command.args).toEqual({
            collectionId: 'col-1',
            name: 'Typography',
          })
        })
        .resolve(RenameCollection, { ...sampleCollection, name: 'Typography' })
        .loaded('collection', { ...sampleCollection, name: 'Typography' })
        .expect(HtmlLocator.role('heading', { name: 'Typography' }))
        .toExist()

      // Whitespace-only rename resets the draft without issuing RenameCollection.
      s.type(HtmlLocator.label('Collection name'), '   ')
        .click(HtmlLocator.role('button', { name: 'Rename' }))
        .expectNone()
        .expect(HtmlLocator.role('heading', { name: 'Typography' }))
        .toExist()
        .expect(HtmlLocator.label('Collection name'))
        .toHaveValue('Typography')

      // Invalid URLs fail client-side without issuing AddWebsites.
      s.type(HtmlLocator.label('Website links'), 'not a url')
        .click(HtmlLocator.role('button', { name: 'Add websites' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('No valid website URLs were found.')
        .expectNone()

      // Valid URLs issue AddWebsites and clear the draft on success.
      s.type(HtmlLocator.label('Website links'), 'https://gamma.test')
        .click(HtmlLocator.role('button', { name: 'Add websites' }))
        .expectHas(AddWebsites)
        .resolve(AddWebsites, { ...sampleCollection, websiteCount: 3, availableCount: 3 })
        .expect(HtmlLocator.label('Website links'))
        .toHaveValue('')

      // Unavailable sites can be restored or removed from the settings panel.
      const withUnavailable = { ...sampleCollection, availableCount: 1, unavailableCount: 1 }
      s.loaded('collection', withUnavailable)
        .loaded('ranking', { collection: withUnavailable, ranking: [unavailableSite] })
        .expect(Locator.text('Unavailable websites (1)'))
        .toExist()
        .click(HtmlLocator.role('button', { name: 'Restore' }))
        .expect(HtmlLocator.role('button', { name: 'Restoring…' }))
        .toBeDisabled()
        .expectExact(RestoreSite)
        .resolve(RestoreSite, sampleCollection)
        .click(HtmlLocator.role('button', { name: 'Remove' }))
        .expect(HtmlLocator.role('button', { name: 'Removing…' }))
        .toBeDisabled()
        .expectExact(RemoveSite)
        .resolve(RemoveSite, { ...sampleCollection, websiteCount: 1, availableCount: 1 })

      // Deleting issues DeleteCollection, shows Deleting… via h.isRunning, and navigates home.
      s.click(HtmlLocator.role('button', { name: 'Delete collection' }))
        .expect(HtmlLocator.role('button', { name: 'Deleting…' }))
        .toBeDisabled()
        .expectExact(DeleteCollection)
        .resolve(DeleteCollection, [])
        .expectExact(Router.Push)
        .resolve(Router.Push, 'navigated')
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it('drives ComparePage viewport gating, stage events, unavailable, undo, and stale recovery synchronously', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ComparePage, { collectionId: 'col-1' })

      s.loaded('comparison', { collection: sampleCollection, pair: samplePair })

      // Narrow viewports (< 640px) hide the comparison stage and show the width notice.
      s.mediaQuery('(min-width: 640px)', false)
        .expect(HtmlLocator.role('heading', { name: 'Comparison needs a wider window' }))
        .toExist()
        .mediaQuery('(min-width: 640px)', true)
        .expect(HtmlLocator.role('heading', { name: 'Comparison needs a wider window' }))
        .toBeAbsent()

      // Stage choice events issue SubmitChoice and display the saved notice.
      s.childEmit(
        CompareStage,
        'pair-1',
        CompareStageEvent.Chose({ visibleChoice: 'left', storedChoice: 'right' }),
      )
        .expectHas(SubmitChoice)
        .check((current) => {
          const submit = current.pending.find(
            (entry) => entry.command.name === 'library/SubmitChoice',
          )
          expect(submit?.command.args).toEqual({
            collectionId: 'col-1',
            pairId: 'pair-1',
            choice: 'right',
          })
        })
        .resolve(SubmitChoice, {
          collection: { ...sampleCollection, comparisonCount: 1, undoActionId: 'action-1' },
          pair: nextPair,
        })
        .loaded('comparison', {
          collection: { ...sampleCollection, comparisonCount: 1, undoActionId: 'action-1' },
          pair: nextPair,
        })

      // Marking a site unavailable when no pair remains transitions to the empty state with Undo.
      s.childEmit(
        CompareStage,
        'pair-2',
        CompareStageEvent.MarkedUnavailable({ websiteId: 'site-2' }),
      )
        .expectHas(MarkSiteUnavailable)
        .check((current) => {
          const mark = current.pending.find(
            (entry) => entry.command.name === 'library/MarkSiteUnavailable',
          )
          expect(mark?.command.args).toEqual({
            collectionId: 'col-1',
            pairId: 'pair-2',
            websiteId: 'site-2',
          })
        })
        .resolve(MarkSiteUnavailable, {
          collection: {
            ...sampleCollection,
            availableCount: 1,
            unavailableCount: 1,
            undoActionId: 'exclusion-2',
          },
          pair: null,
        })
        .loaded('comparison', {
          collection: {
            ...sampleCollection,
            availableCount: 1,
            unavailableCount: 1,
            undoActionId: 'exclusion-2',
          },
          pair: null,
        })
        .expect(HtmlLocator.role('heading', { name: 'Two available sites are needed' }))
        .toExist()
        .click(HtmlLocator.role('button', { name: 'Undo last action' }))
        .expectHas(UndoLastAction)
        .check((current) => {
          const undo = current.pending.find(
            (entry) => entry.command.name === 'library/UndoLastAction',
          )
          expect(undo?.command.args).toEqual({ collectionId: 'col-1', actionId: 'exclusion-2' })
        })
        .resolve(UndoLastAction, { collection: sampleCollection, pair: nextPair })
        .loaded('comparison', { collection: sampleCollection, pair: nextPair })

      // Resolving ClearNotice clears the notice banner.
      s.resolve(ClearNotice, undefined)

      // A stale comparison failure automatically triggers RefreshComparison to reload the live pair.
      s.childEmit(
        CompareStage,
        'pair-2',
        CompareStageEvent.Chose({ visibleChoice: 'left', storedChoice: 'left' }),
      )
        .expectHas(SubmitChoice)
        .fail(SubmitChoice, new ComparisonStaleError())
        .expectHas(RefreshComparison)
        .resolve(RefreshComparison, undefined)
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it('transitions LibraryBackup cleanly through TaggedEnum states', () => {
    Effect.gen(function* () {
      const revision = [{ id: 'col-1', revision: 'rev-1' }]
      const s = yield* HtmlScene.make(LibraryBackup, {
        libraryReady: true,
        revision,
        busy: false,
      })

      // Export errors surface in Failed state.
      s.click(HtmlLocator.role('button', { name: 'Export backup' }))
        .expectExact(ExportBackup)
        .fail(ExportBackup, new LibraryOpenError({ reason: 'Disk full' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Disk full')

      // A background refresh must not silently update what the user confirmed.
      const previous = [{ id: 'col-1', revision: 'rev-0' }]
      s.given({ _tag: 'Confirming', backup: sampleBackup, expected: previous })
        .click(HtmlLocator.role('button', { name: 'Replace library' }))
        .expectExact(RestoreBackup)
        .check((current) => {
          expect(current.pending[0]?.command.args).toEqual({
            backup: sampleBackup,
            expected: previous,
          })
        })
        .fail(RestoreBackup, new LibraryChangedError())
        .expect(HtmlLocator.role('alert'))
        .toHaveText(/library changed/i)
        .expectExact(SyncCrossTabLibrary)
        .resolve(SyncCrossTabLibrary, undefined)

      // Selecting the file again uses the current revision.
      s.given({ _tag: 'Confirming', backup: sampleBackup, expected: revision })
        .expect(HtmlLocator.role('status'))
        .toHaveText(/This backup contains 1 collection and 1 website/)
        .click(HtmlLocator.role('button', { name: 'Replace library' }))
        .expect(HtmlLocator.role('button', { name: 'Restoring…' }))
        .toBeDisabled()
        .expectExact(RestoreBackup)
        .resolve(RestoreBackup, { collectionCount: 1, websiteCount: 1, comparisonCount: 0 })
        .expect(HtmlLocator.role('status'))
        .toHaveText('Restored 1 collection and 1 website.')
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it('allows restoring/removing unavailable sites and exporting rankings from RankingPage', () => {
    Effect.gen(function* () {
      const rankedCollection = {
        ...sampleCollection,
        comparisonCount: 1,
        availableCount: 1,
        unavailableCount: 1,
      }
      const s = yield* HtmlScene.make(RankingPage, { collectionId: 'col-1' })

      s.loaded('ranking', {
        collection: rankedCollection,
        ranking: [sampleBackup.websites[0]!, unavailableSite],
      })
        .click(HtmlLocator.role('button', { name: 'Export ranking as Markdown' }))
        .expectExact(ExportRanking)
        .check((current) => {
          expect(current.pending[0]!.command.args).toMatchObject({
            collectionName: 'Design references',
            format: 'markdown',
          })
        })
        .resolve(ExportRanking, undefined)
        .click(HtmlLocator.role('button', { name: 'Export ranking as CSV' }))
        .expectExact(ExportRanking)
        .check((current) => {
          expect(current.pending[0]!.command.args).toMatchObject({
            collectionName: 'Design references',
            format: 'csv',
          })
        })
        .resolve(ExportRanking, undefined)
        .click(HtmlLocator.role('button', { name: 'Restore beta.test' }))
        .expectExact(RestoreSite)
        .resolve(RestoreSite, { ...rankedCollection, availableCount: 2, unavailableCount: 0 })
        .click(HtmlLocator.role('button', { name: 'Remove beta.test' }))
        .expectExact(RemoveSite)
        .resolve(RemoveSite, { ...rankedCollection, websiteCount: 1, unavailableCount: 0 })
    }).pipe(Effect.scoped, Effect.runSync)
  })
})
