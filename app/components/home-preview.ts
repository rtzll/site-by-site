import { Command, Component, UiSchema } from '@effect/ui'
import { Html, HtmlCommand, HtmlSubscription } from '@effect/ui/html'
import { Effect, Option, Schema } from 'effect'

import { clampPercent } from './shared.ts'

const FeedbackSide = Schema.Literals(['left', 'right'])

const Message = UiSchema.TaggedEnum({
  StartedDrag: { x: Schema.Number },
  MeasuredPreview: { left: Schema.Number, width: Schema.Number, clientX: Schema.Number },
  MovedDrag: { x: Schema.Number },
  EndedDrag: {},
  ResetDivider: {},
  PressedChoice: { choice: FeedbackSide },
  ClearedFeedback: {},
  PressedSwap: {},
  ClearedSwapAck: {},
})

const PreviewRef = Html.ref('HomePreview', 'div')

export const ClearFeedback = Command.make('homePreview/ClearFeedback', { mode: 'switch' }, () =>
  Effect.sleep('240 millis'),
)

export const ClearSwapAck = Command.make('homePreview/ClearSwapAck', { mode: 'switch' }, () =>
  Effect.sleep('1 second'),
)

function isInteractiveTargetFocused(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  const active = document.activeElement
  return (
    active instanceof Element &&
    active.closest('a, button, input, select, summary, textarea, [contenteditable="true"]') !== null
  )
}

export const HomePreview = Html.component({
  name: 'HomePreview',
  model: Schema.Struct({
    dividerPercent: Schema.Number,
    dragging: Schema.Boolean,
    previewLeft: Schema.Number,
    previewWidth: Schema.Number,
    feedbackChoice: Schema.NullOr(FeedbackSide),
    swapped: Schema.Boolean,
    swapAcknowledged: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: () => ({
    dividerPercent: 50,
    dragging: false,
    previewLeft: 0,
    previewWidth: 0,
    feedbackChoice: null,
    swapped: false,
    swapAcknowledged: false,
  }),
  update: {
    StartedDrag: ($, { x }) => {
      const nextPercent =
        $.model.previewWidth > 0
          ? clampPercent(((x - $.model.previewLeft) / $.model.previewWidth) * 100)
          : $.model.dividerPercent
      return $.evolve({ dragging: true, dividerPercent: nextPercent }).run(
        HtmlCommand.focus(PreviewRef, () => Component.noop, { preventScroll: true }),
        HtmlCommand.measure(PreviewRef, (rect) =>
          Option.isSome(rect) && rect.value.width > 0
            ? Message.MeasuredPreview({
                left: rect.value.left,
                width: rect.value.width,
                clientX: x,
              })
            : Component.noop,
        ),
      )
    },
    MeasuredPreview: ($, { left, width, clientX }) =>
      $.evolve({
        previewLeft: left,
        previewWidth: width,
        dividerPercent: clampPercent(((clientX - left) / width) * 100),
      }),
    MovedDrag: ($, { x }) => {
      if (!$.model.dragging || $.model.previewWidth <= 0) {
        return $.model
      }
      return $.evolve({
        dividerPercent: clampPercent(((x - $.model.previewLeft) / $.model.previewWidth) * 100),
      })
    },
    EndedDrag: ($) => $.evolve({ dragging: false }),
    ResetDivider: ($) => $.evolve({ dividerPercent: 50 }),
    PressedChoice: ($, { choice }) =>
      $.evolve({ feedbackChoice: choice }).run(
        Command.map(ClearFeedback.make(), () => Message.ClearedFeedback()),
      ),
    ClearedFeedback: ($) => $.evolve({ feedbackChoice: null }),
    PressedSwap: ($) =>
      $.evolve({
        swapped: !$.model.swapped,
        swapAcknowledged: true,
        feedbackChoice: null,
        dividerPercent: 50,
      }).run(
        Command.interrupt(ClearFeedback),
        Command.map(ClearSwapAck.make(), () => Message.ClearedSwapAck()),
      ),
    ClearedSwapAck: ($) => $.evolve({ swapAcknowledged: false }),
  },
  subscriptions: () => [
    HtmlSubscription.onDocument(
      'keydown',
      (payload) => {
        if (
          payload.defaultPrevented ||
          payload.meta ||
          payload.ctrl ||
          payload.alt ||
          payload.repeat ||
          payload.editable ||
          isInteractiveTargetFocused()
        ) {
          return undefined
        }
        if (payload.key === 'ArrowLeft') {
          return Message.PressedChoice({ choice: 'left' })
        }
        if (payload.key === 'ArrowRight') {
          return Message.PressedChoice({ choice: 'right' })
        }
        if (payload.key.toLowerCase() === 's') {
          return Message.PressedSwap()
        }
        return undefined
      },
      { preventDefault: true },
    ),
  ],
  view: (h, model) =>
    h.div
      .ref(PreviewRef)
      .class('home-preview')
      .style({ '--divider': `${model.dividerPercent}%` })
      .attrs({ tabindex: '-1', 'data-home-comparison': '' })
      .children(
        h.div
          .class('home-preview-scenes')
          .attr('aria-hidden', 'true')
          .children(
            h.div
              .class(
                'home-preview-side home-preview-left',
                model.swapped ? 'home-preview-visible-right' : 'home-preview-visible-left',
              )
              .children(
                h.div
                  .class('home-preview-page home-preview-page-left')
                  .children(
                    h.p.class('home-preview-site-eyebrow').children('Edition 04'),
                    h.strong
                      .class('home-preview-site-title')
                      .children('Objects for', h.br, 'quiet rooms.'),
                    h.div.class('home-preview-object home-preview-object-left'),
                    h.div
                      .class('home-preview-site-detail home-preview-site-detail-left')
                      .children(h.span('Oak'), h.span('Linen'), h.span('Steel')),
                    h.p.class('home-preview-site-meta').children('Made slowly in Berlin.'),
                  ),
              ),
            h.div
              .class(
                'home-preview-side home-preview-right',
                model.swapped ? 'home-preview-visible-left' : 'home-preview-visible-right',
              )
              .children(
                h.div
                  .class('home-preview-page home-preview-page-right')
                  .children(
                    h.p.class('home-preview-site-eyebrow').children('Field note 12'),
                    h.strong
                      .class('home-preview-site-title')
                      .children('Ideas for', h.br, 'loud places.'),
                    h.div.class('home-preview-object home-preview-object-right'),
                    h.div
                      .class('home-preview-site-detail home-preview-site-detail-right')
                      .children(h.span('52.5200° N'), h.span('13.4050° E'), h.span('Night / 24°C')),
                    h.p.class('home-preview-site-meta').children('Recorded after midnight.'),
                  ),
              ),
            h.div
              .class('home-preview-status home-preview-status-left')
              .children(
                h.span
                  .class('home-preview-status-domain')
                  .children(model.swapped ? 'fieldnotes.test' : 'studio.test'),
                h.span
                  .class('home-preview-status-action')
                  .children(
                    h.span.class('home-preview-status-action-label').children('Didn’t load?'),
                    h.kbd.class('home-preview-key').children('Z'),
                  ),
              ),
            h.div
              .class('home-preview-status home-preview-status-right')
              .children(
                h.span
                  .class('home-preview-status-domain')
                  .children(model.swapped ? 'studio.test' : 'fieldnotes.test'),
                h.span
                  .class('home-preview-status-action')
                  .children(
                    h.span.class('home-preview-status-action-label').children('Didn’t load?'),
                    h.kbd.class('home-preview-key').children('X'),
                  ),
              ),
            h.div
              .class('home-preview-dock')
              .children(
                h.p(
                  model.swapAcknowledged
                    ? 'Sides switched'
                    : 'Drag the divider to inspect both sites',
                ),
                h.div
                  .class('home-preview-actions')
                  .children(
                    h.span('Left ', h.kbd.class('home-preview-key').children('←')),
                    h.span('Swap ', h.kbd.class('home-preview-key').children('S')),
                    h.span('Skip ', h.kbd.class('home-preview-key').children('↓')),
                    h.span('Right ', h.kbd.class('home-preview-key').children('→')),
                  ),
              ),
            h.div.class(
              'vote-feedback',
              model.feedbackChoice !== null && 'is-visible',
              model.feedbackChoice !== null && `feedback-${model.feedbackChoice}`,
            ),
          ),
        h.div
          .class('home-preview-divider')
          .attrs({ 'aria-hidden': 'true', 'data-home-divider': '' })
          .on('pointerdown', ({ x }) => Message.StartedDrag({ x }), { capturePointer: true })
          .on('pointermove', ({ x }) => Message.MovedDrag({ x }))
          .on('pointerup', Message.EndedDrag())
          .on('pointercancel', Message.EndedDrag())
          .on('dblclick', Message.ResetDivider())
          .children(h.span.class('divider-line'), h.span.class('divider-handle')),
      ),
})
