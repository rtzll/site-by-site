import { Effect } from 'effect'
import { HtmlCommand } from 'effect/ui/html'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { describe, expect, it } from 'vite-plus/test'

import { LibraryBackup } from '../components/library-backup.ts'
import {
  AddWebsites,
  ExportBackup,
  MarkSiteUnavailable,
  RefreshComparison,
  RenameCollection,
  RestoreBackup,
  SubmitChoice,
  UndoLastAction,
} from '../data/library-queries.ts'
import {
  ComparisonStaleError,
  LibraryOpenError,
  type CollectionSummary,
  type ComparisonPair,
  type LocalLibraryExport,
} from '../domain/library.ts'
import { CollectionPage } from './collection-page.ts'
import { ClearNotice, ComparePage, TimeoutPairLoading } from './compare-page.ts'

const sampleCollection: CollectionSummary = {
  id: 'col-1',
  name: 'Design references',
  sourceType: 'paste',
  websiteCount: 2,
  availableCount: 2,
  unavailableCount: 0,
  comparisonCount: 0,
  canUndoLastAction: false,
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

describe('Page & component state machines (HtmlScene)', () => {
  it('handles CollectionPage loading, renaming via h.isRunning, and URL validation synchronously', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CollectionPage, { collectionId: 'col-1' })

      s.expect(Locator.text('Opening your local library…'))
        .toExist()
        .loaded('collection', sampleCollection)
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
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it('drives ComparePage shortcuts, viewport gating, swap, peek, unavailable, and undo synchronously', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ComparePage, { collectionId: 'col-1' })
      const stage = Locator.attr('data-comparison')

      s.loaded('comparison', { collection: sampleCollection, pair: samplePair })
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(stage)
        .toHaveAttribute('class', /is-loading/)

      // Both iframes loading clears the full-stage loading overlay.
      const iframes = s.all(Locator.tag('iframe'))
      s.fire(Locator.attr('title', iframes[0]!.attrs!.title!), 'load', {})
        .fire(Locator.attr('title', iframes[1]!.attrs!.title!), 'load', {})
        .expect(stage)
        .toHaveAttribute('class', /^(?!.*is-loading)/)

      // Peek keys 1 and 2 temporarily reveal left/right (even when switching mid-peek) and restore on keyup.
      s.fireDocument('keydown', { key: '1' })
        .expectDefaultPrevented()
        .expect(stage)
        .toHaveStyle({ '--divider': '100%' })
        .fireDocument('keydown', { key: '2' })
        .expectDefaultPrevented()
        .expect(stage)
        .toHaveStyle({ '--divider': '0%' })
        .fireDocument('keyup', { key: '2' })
        .expect(stage)
        .toHaveStyle({ '--divider': '50%' })

      // Narrow viewports (< 640px) hide the comparison stage and show the width notice.
      s.mediaQuery('(min-width: 640px)', false)
        .expect(stage)
        .toBeAbsent()
        .expect(HtmlLocator.role('heading', { name: 'Comparison needs a wider window' }))
        .toExist()
        .mediaQuery('(min-width: 640px)', true)
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(stage)
        .toExist()

      // Swapping reverses visible sides, so ArrowLeft submits 'right' for the stored pair.
      s.fireDocument('keydown', { key: 's' })
        .expectDefaultPrevented()
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.text('Sides switched'))
        .toExist()
        .fireDocument('keydown', { key: 'ArrowLeft' })
        .expectDefaultPrevented()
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
          collection: { ...sampleCollection, comparisonCount: 1, canUndoLastAction: true },
          pair: nextPair,
        })
        .loaded('comparison', {
          collection: { ...sampleCollection, comparisonCount: 1, canUndoLastAction: true },
          pair: nextPair,
        })
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.text('Choice saved'))
        .toExist()
        .expect(HtmlLocator.role('button', { name: 'Undo' }))
        .toExist()

      // Pressing Z marks the visible left side unavailable; when no pair remains, Undo is offered.
      s.fireDocument('keydown', { key: 'z' })
        .expectDefaultPrevented()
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
            canUndoLastAction: true,
          },
          pair: null,
        })
        .loaded('comparison', {
          collection: {
            ...sampleCollection,
            availableCount: 1,
            unavailableCount: 1,
            canUndoLastAction: true,
          },
          pair: null,
        })
        .expect(HtmlLocator.role('heading', { name: 'Two available sites are needed' }))
        .toExist()
        .click(HtmlLocator.role('button', { name: 'Undo last action' }))
        .expectHas(UndoLastAction)
        .resolve(UndoLastAction, { collection: sampleCollection, pair: nextPair })
        .loaded('comparison', { collection: sampleCollection, pair: nextPair })
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(stage)
        .toExist()
        .expect(Locator.text('Last action undone'))
        .toExist()

      // Resolving the pending timeout and notice timers clears loading and the banner.
      s.resolve(ClearNotice, undefined)
        .resolve(TimeoutPairLoading, undefined)
        .expect(stage)
        .toHaveAttribute('class', /^(?!.*is-loading)/)
        .expect(Locator.text('Last action undone'))
        .toBeAbsent()

      // A stale comparison failure automatically triggers RefreshComparison to reload the live pair.
      s.fireDocument('keydown', { key: 'ArrowLeft' })
        .expectDefaultPrevented()
        .expectHas(SubmitChoice)
        .fail(SubmitChoice, new ComparisonStaleError())
        .expectHas(RefreshComparison)
        .resolve(RefreshComparison, undefined)
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.text('This comparison is no longer current.'))
        .toExist()
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it('transitions LibraryBackup cleanly through TaggedEnum states', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LibraryBackup, {
        libraryReady: true,
        collectionCount: 2,
        busy: false,
      })

      // Export errors surface in Failed state.
      s.click(HtmlLocator.role('button', { name: 'Export backup' }))
        .expectExact(ExportBackup)
        .fail(ExportBackup, new LibraryOpenError({ reason: 'Disk full' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Disk full')

      // Confirming -> Restore transitions cleanly to Restored.
      s.given({ _tag: 'Confirming', backup: sampleBackup })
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
})
