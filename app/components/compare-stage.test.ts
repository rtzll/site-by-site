import { Effect, Option } from 'effect'
import { HtmlCommand } from 'effect/ui/html'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { assert, describe, expect, it } from 'vite-plus/test'

import type { CollectionSummary, ComparisonPair } from '../domain/library.ts'
import { CompareStage, CompareStageEvent, TimeoutPairLoading } from './compare-stage.ts'

const sampleCollection: CollectionSummary = {
  id: 'col-1',
  name: 'Design references',
  sourceType: 'paste',
  websiteCount: 2,
  availableCount: 2,
  unavailableCount: 0,
  comparisonCount: 0,
  undoActionId: 'action-1',
  revision: 'revision-1',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}

const samplePair: ComparisonPair = {
  id: 'pair-1',
  left: { id: 'site-1', url: 'https://alpha.test/', domain: 'alpha.test', title: null },
  right: { id: 'site-2', url: 'https://beta.test/', domain: 'beta.test', title: null },
}

const baseProps = {
  collection: sampleCollection,
  pair: samplePair,
  working: false,
  mutatingUnavailable: false,
  feedbackChoice: null,
  noticeText: null,
  errorMessage: null,
} as const

describe('CompareStage (HtmlScene)', () => {
  it('manages iframe loading, divider drag, peek, swap translation, and typed event emissions', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CompareStage, baseProps)
      const stage = Locator.attr('data-comparison')
      const divider = Locator.attr('data-divider')

      s.resolve(HtmlCommand.Focus, { found: true })
        .expect(stage)
        .toHaveAttribute('class', /is-loading/)

      // Both iframes loading clears the stage loading overlay and interrupts TimeoutPairLoading.
      const iframes = s.all(Locator.tag('iframe'))
      expect(iframes).toHaveLength(2)
      for (const iframe of iframes) {
        const title = iframe.attrs?.title
        assert.isDefined(title)
        s.fire(Locator.attr('title', title), 'load', {})
      }
      s.expect(stage).toHaveAttribute('class', /^(?!.*is-loading)/)

      // Dragging and double-clicking the divider updates and resets --divider.
      s.fire(divider, 'pointerdown', { x: 250 })
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(
          HtmlCommand.Measure,
          Option.some({
            bottom: 800,
            height: 800,
            left: 0,
            right: 1000,
            top: 0,
            width: 1000,
            x: 0,
            y: 0,
          }),
        )
        .expect(stage)
        .toHaveStyle({ '--divider': '25%' })
        .fire(divider, 'pointermove', { x: 750 })
        .expect(stage)
        .toHaveStyle({ '--divider': '75%' })
        .fire(divider, 'pointerup', {})
        .fire(divider, 'dblclick', {})
        .expect(stage)
        .toHaveStyle({ '--divider': '50%' })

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

      // Swapping emits SwappedSides, shows acknowledgement, and translates ArrowLeft -> stored 'right'.
      s.fireDocument('keydown', { key: 's' })
        .expectDefaultPrevented()
        .emitted(CompareStageEvent.SwappedSides())
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.text('Sides switched'))
        .toExist()
        .fireDocument('keydown', { key: 'ArrowLeft' })
        .expectDefaultPrevented()
        .emitted(CompareStageEvent.Chose({ visibleChoice: 'left', storedChoice: 'right' }))

      // Z marks the visible left side (which is now pair.right after swap) unavailable.
      s.fireDocument('keydown', { key: 'z' })
        .expectDefaultPrevented()
        .emitted(CompareStageEvent.MarkedUnavailable({ websiteId: 'site-2' }))

      // U emits RequestedUndo when undo is available.
      s.fireDocument('keydown', { key: 'u' })
        .expectDefaultPrevented()
        .emitted(CompareStageEvent.RequestedUndo())
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it('clears the loading overlay when TimeoutPairLoading resolves', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CompareStage, baseProps)
      const stage = Locator.attr('data-comparison')

      s.resolve(HtmlCommand.Focus, { found: true })
        .resolve(TimeoutPairLoading, undefined)
        .expect(stage)
        .toHaveAttribute('class', /^(?!.*is-loading)/)
    }).pipe(Effect.scoped, Effect.runSync)
  })
})
