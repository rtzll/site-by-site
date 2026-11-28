import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { Effect, Option } from 'effect'
import { describe, it } from 'vite-plus/test'

import { ClearFeedback, ClearSwapAck, HomePreview } from './home-preview.ts'

describe('HomePreview (HtmlScene)', () => {
  it('drags the divider, resets on double-click, and handles arrow/swap shortcuts synchronously', () => {
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HomePreview, {})
      const preview = Locator.attr('data-home-comparison')
      const divider = Locator.attr('data-home-divider')

      s.expect(preview)
        .toHaveStyle({ '--divider': '50%' })
        .expect(Locator.text('Drag the divider to inspect both sites'))
        .toExist()

      // Pointer drag measures the preview box and focuses it.
      s.fire(divider, 'pointerdown', {
        button: 0,
        x: 300,
        y: 100,
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
        pointerId: 1,
        pointerType: 'mouse',
      })
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(
          HtmlCommand.Measure,
          Option.some({
            x: 100,
            y: 0,
            left: 100,
            top: 0,
            right: 500,
            bottom: 200,
            width: 400,
            height: 200,
          }),
        )
        .expect(preview)
        .toHaveStyle({ '--divider': '50%' })
        .fire(divider, 'pointermove', {
          button: 0,
          x: 420,
          y: 100,
          shift: false,
          ctrl: false,
          alt: false,
          meta: false,
          pointerId: 1,
          pointerType: 'mouse',
        })
        .expect(preview)
        .toHaveStyle({ '--divider': '80%' })
        .fire(divider, 'pointerup', {
          button: 0,
          x: 420,
          y: 100,
          shift: false,
          ctrl: false,
          alt: false,
          meta: false,
          pointerId: 1,
          pointerType: 'mouse',
        })
        .fire(divider, 'dblclick', {})
        .expect(preview)
        .toHaveStyle({ '--divider': '50%' })

      // Typing in an editable field does not trigger preview shortcuts.
      s.fireDocument('keydown', { key: 's', editable: true }).expectIgnored()

      // Pressing S swaps scenes and announces "Sides switched".
      s.fireDocument('keydown', { key: 's' })
        .expectDefaultPrevented()
        .expect(Locator.text('Sides switched'))
        .toExist()
        .expect(Locator.attr('class', 'home-preview-status home-preview-status-left'))
        .toHaveText(/fieldnotes\.test/)

      // ArrowRight triggers vote feedback overlay without moving the divider.
      s.fireDocument('keydown', { key: 'ArrowRight' })
        .expectDefaultPrevented()
        .expect(Locator.attr('class', 'vote-feedback is-visible feedback-right'))
        .toExist()

      // Resolving the pending timer commands clears both the swap ack and vote feedback.
      s.resolve(ClearSwapAck, undefined)
        .resolve(ClearFeedback, undefined)
        .expect(Locator.text('Drag the divider to inspect both sites'))
        .toExist()
        .expect(Locator.attr('class', 'vote-feedback'))
        .toExist()
    }).pipe(Effect.scoped, Effect.runSync)
  })
})
