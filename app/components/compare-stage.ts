import { Effect, Option, Schema } from 'effect'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html, HtmlCommand, HtmlSubscription } from 'effect/ui/html'

import { CollectionSummary, ComparisonPair, VoteChoice } from '../domain/library.ts'
import { collectionHref } from '../routes.ts'
import { orientPair, translateVisibleChoice } from '../services/pair-orientation.ts'
import { clampPercent, countLabel } from './shared.ts'

const Side = Schema.Literals(['left', 'right'])

export const CompareStageEvent = UiSchema.TaggedEnum({
  Chose: { visibleChoice: VoteChoice, storedChoice: VoteChoice },
  MarkedUnavailable: { websiteId: Schema.String },
  RequestedUndo: {},
  SwappedSides: {},
})

const Message = UiSchema.TaggedEnum({
  ChangedFinePointer: { fine: Schema.Boolean },
  RequestedChoice: { choice: VoteChoice },
  RequestedMarkUnavailable: { side: Side },
  RequestedUndo: {},
  SwappedSides: {},
  ClearedSwapAck: {},
  TimedOutPairLoading: {},
  LoadedFrame: { side: Side },
  PressedPeek: { side: Side },
  ReleasedPeek: {},
  WindowBlurred: {},
  PausedKeyboard: {},
  StartedDrag: { x: Schema.Number },
  MeasuredStage: { left: Schema.Number, width: Schema.Number, clientX: Schema.Number },
  MovedDrag: { x: Schema.Number },
  EndedDrag: {},
  ResetDivider: {},
})

const ComparisonStageRef = Html.ref('ComparisonStage', 'main')

const ClearSwapAck = Command.make('compare/ClearSwapAck', { mode: 'switch' }, () =>
  Effect.sleep('1 second'),
)

export const TimeoutPairLoading = Command.make(
  'compare/TimeoutPairLoading',
  { args: { pairId: Schema.String }, mode: 'switch' },
  () => Effect.sleep('2500 millis'),
)

const CheckIframeFocus = Command.make('compare/CheckIframeFocus', { mode: 'switch' }, () =>
  Effect.sleep('0 millis').pipe(
    Effect.map(() =>
      typeof document !== 'undefined' && document.activeElement instanceof HTMLIFrameElement
        ? Message.PausedKeyboard()
        : Component.noop,
    ),
  ),
)

function focusStage() {
  return HtmlCommand.focus(ComparisonStageRef, () => Component.noop, { preventScroll: true })
}

export const CompareStage = Html.component({
  name: 'CompareStage',
  props: Schema.Struct({
    collection: CollectionSummary,
    pair: ComparisonPair,
    working: Schema.Boolean,
    mutatingUnavailable: Schema.Boolean,
    feedbackChoice: Schema.NullOr(VoteChoice),
    noticeText: Schema.NullOr(Schema.String),
    errorMessage: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    dividerPercent: Schema.Number,
    savedDividerPercent: Schema.Number,
    peeking: Schema.Boolean,
    draggingDivider: Schema.Boolean,
    stageLeft: Schema.Number,
    stageWidth: Schema.Number,
    pairLoading: Schema.Boolean,
    leftLoaded: Schema.Boolean,
    rightLoaded: Schema.Boolean,
    keyboardPaused: Schema.Boolean,
    sidesSwapped: Schema.Boolean,
    swapAcknowledged: Schema.Boolean,
    hasFinePointer: Schema.Boolean,
  }),
  message: Message,
  events: CompareStageEvent,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      dividerPercent: 50,
      savedDividerPercent: 50,
      peeking: false,
      draggingDivider: false,
      stageLeft: 0,
      stageWidth: 0,
      pairLoading: true,
      leftLoaded: false,
      rightLoaded: false,
      keyboardPaused: false,
      sidesSwapped: false,
      swapAcknowledged: false,
      hasFinePointer: true,
    }).run(
      Command.map(TimeoutPairLoading.make({ pairId: $.props.pair.id }), () =>
        Message.TimedOutPairLoading(),
      ),
      focusStage(),
    ),
  update: {
    ChangedFinePointer: ($, { fine }) => $.evolve({ hasFinePointer: fine }),
    RequestedChoice: ($, { choice }) => {
      if ($.props.working) {
        return $.model
      }
      return $.evolve({
        keyboardPaused: false,
        swapAcknowledged: false,
      })
        .run(Command.interrupt(ClearSwapAck))
        .emit(
          CompareStageEvent.Chose({
            visibleChoice: choice,
            storedChoice: translateVisibleChoice(choice, $.model.sidesSwapped),
          }),
        )
    },
    RequestedMarkUnavailable: ($, { side }) => {
      if ($.props.working) {
        return $.model
      }
      const websiteId = orientPair($.props.pair, $.model.sidesSwapped)[side].id
      return $.evolve({
        keyboardPaused: false,
        swapAcknowledged: false,
      })
        .run(Command.interrupt(ClearSwapAck))
        .emit(CompareStageEvent.MarkedUnavailable({ websiteId }))
    },
    RequestedUndo: ($) => {
      if ($.props.working || !$.props.collection.canUndoLastAction) {
        return $.model
      }
      return $.evolve({ swapAcknowledged: false })
        .run(Command.interrupt(ClearSwapAck))
        .emit(CompareStageEvent.RequestedUndo())
    },
    SwappedSides: ($) => {
      if ($.props.working) {
        return $.model
      }
      return $.evolve({
        sidesSwapped: !$.model.sidesSwapped,
        keyboardPaused: false,
        dividerPercent: 50,
        peeking: false,
        swapAcknowledged: true,
      })
        .run(
          Command.map(ClearSwapAck.make(), () => Message.ClearedSwapAck()),
          focusStage(),
        )
        .emit(CompareStageEvent.SwappedSides())
    },
    ClearedSwapAck: ($) => $.evolve({ swapAcknowledged: false }),
    TimedOutPairLoading: ($) => $.evolve({ pairLoading: false }),
    LoadedFrame: ($, { side }) => {
      const leftLoaded = side === 'left' ? true : $.model.leftLoaded
      const rightLoaded = side === 'right' ? true : $.model.rightLoaded
      const bothLoaded = leftLoaded && rightLoaded
      const next = $.evolve({
        leftLoaded,
        rightLoaded,
        pairLoading: bothLoaded ? false : $.model.pairLoading,
      })
      return bothLoaded ? next.run(Command.interrupt(TimeoutPairLoading)) : next
    },
    PressedPeek: ($, { side }) =>
      $.evolve({
        savedDividerPercent: $.model.peeking ? $.model.savedDividerPercent : $.model.dividerPercent,
        peeking: true,
        dividerPercent: side === 'left' ? 100 : 0,
      }),
    ReleasedPeek: ($) =>
      $.model.peeking
        ? $.evolve({ peeking: false, dividerPercent: $.model.savedDividerPercent })
        : $.model,
    WindowBlurred: ($) => {
      const next = $.model.peeking
        ? $.evolve({ peeking: false, dividerPercent: $.model.savedDividerPercent })
        : $
      return $.model.hasFinePointer ? next.run(CheckIframeFocus.make()) : next.model
    },
    PausedKeyboard: ($) => $.evolve({ keyboardPaused: true }),
    StartedDrag: ($, { x }) => {
      const nextPercent =
        $.model.stageWidth > 0
          ? clampPercent(((x - $.model.stageLeft) / $.model.stageWidth) * 100)
          : $.model.dividerPercent
      return $.evolve({
        draggingDivider: true,
        peeking: false,
        keyboardPaused: false,
        dividerPercent: nextPercent,
      }).run(
        focusStage(),
        HtmlCommand.measure(ComparisonStageRef, (rect) =>
          Option.isSome(rect) && rect.value.width > 0
            ? Message.MeasuredStage({
                left: rect.value.left,
                width: rect.value.width,
                clientX: x,
              })
            : Component.noop,
        ),
      )
    },
    MeasuredStage: ($, { left, width, clientX }) =>
      $.evolve({
        stageLeft: left,
        stageWidth: width,
        dividerPercent: clampPercent(((clientX - left) / width) * 100),
      }),
    MovedDrag: ($, { x }) => {
      if (!$.model.draggingDivider || $.model.stageWidth <= 0) {
        return $.model
      }
      return $.evolve({
        dividerPercent: clampPercent(((x - $.model.stageLeft) / $.model.stageWidth) * 100),
      })
    },
    EndedDrag: ($) => $.evolve({ draggingDivider: false }),
    ResetDivider: ($) => $.evolve({ dividerPercent: 50, peeking: false }),
  },
  subscriptions: ({ props }) => [
    HtmlSubscription.onMediaQuery('(any-pointer: fine)', (fine) =>
      Message.ChangedFinePointer({ fine }),
    ),
    !props.working &&
      HtmlSubscription.shortcuts([
        { key: 'ArrowLeft', message: Message.RequestedChoice({ choice: 'left' }) },
        { key: 'ArrowRight', message: Message.RequestedChoice({ choice: 'right' }) },
        { key: 'ArrowDown', message: Message.RequestedChoice({ choice: 'skip' }) },
        { key: 's', message: Message.SwappedSides() },
        { key: 'S', message: Message.SwappedSides() },
        { key: 'z', message: Message.RequestedMarkUnavailable({ side: 'left' }) },
        { key: 'Z', message: Message.RequestedMarkUnavailable({ side: 'left' }) },
        { key: 'x', message: Message.RequestedMarkUnavailable({ side: 'right' }) },
        { key: 'X', message: Message.RequestedMarkUnavailable({ side: 'right' }) },
        { key: 'u', message: Message.RequestedUndo() },
        { key: 'U', message: Message.RequestedUndo() },
        { key: '1', message: Message.PressedPeek({ side: 'left' }) },
        { key: '2', message: Message.PressedPeek({ side: 'right' }) },
      ]),
    HtmlSubscription.onDocument('keyup', ({ key }) =>
      key === '1' || key === '2' ? Message.ReleasedPeek() : undefined,
    ),
    HtmlSubscription.onWindow('blur', Message.WindowBlurred()),
  ],
  view: (h, model) => {
    const {
      collection,
      errorMessage,
      feedbackChoice,
      mutatingUnavailable,
      noticeText,
      pair,
      working,
    } = h.props
    const stageLoading = model.pairLoading || mutatingUnavailable
    const visiblePair = orientPair(pair, model.sidesSwapped)
    const visibleSideLoading = {
      left: !stageLoading && !(model.sidesSwapped ? model.rightLoaded : model.leftLoaded),
      right: !stageLoading && !(model.sidesSwapped ? model.leftLoaded : model.rightLoaded),
    }

    const hintText =
      errorMessage ??
      (model.keyboardPaused
        ? 'Click the divider to use keys'
        : model.swapAcknowledged
          ? 'Sides switched'
          : (noticeText ?? 'Drag the divider to inspect both sites'))

    return h.main
      .ref(ComparisonStageRef)
      .class('comparison-stage isolate', stageLoading && 'is-loading')
      .style({ '--divider': `${model.dividerPercent}%` })
      .attrs({ tabindex: '-1', 'data-comparison': '' })
      .children(
        h.div
          .class(
            'site-layer',
            model.sidesSwapped ? 'site-layer-right' : 'site-layer-left',
            !model.leftLoaded && 'is-frame-loading',
          )
          .children(
            h.span.class('site-layer-spinner').attr('aria-hidden', 'true'),
            h.iframe
              .key(`left-${pair.id}`)
              .attrs({
                title: `${model.sidesSwapped ? 'Right' : 'Left'}: ${pair.left.domain}`,
                src: pair.left.url,
                referrerpolicy: 'no-referrer',
              })
              .on('load', Message.LoadedFrame({ side: 'left' })),
          ),
        h.div
          .class(
            'site-layer',
            model.sidesSwapped ? 'site-layer-left' : 'site-layer-right',
            !model.rightLoaded && 'is-frame-loading',
          )
          .children(
            h.span.class('site-layer-spinner').attr('aria-hidden', 'true'),
            h.iframe
              .key(`right-${pair.id}`)
              .attrs({
                title: `${model.sidesSwapped ? 'Left' : 'Right'}: ${pair.right.domain}`,
                src: pair.right.url,
                referrerpolicy: 'no-referrer',
              })
              .on('load', Message.LoadedFrame({ side: 'right' })),
          ),
        h.div.class('comparison-loading').children(h.span(), h.p('Preparing comparison')),
        h.div
          .class('divider')
          .attrs({ 'data-divider': '', 'aria-hidden': 'true' })
          .on('pointerdown', ({ x }) => Message.StartedDrag({ x }), { capturePointer: true })
          .on('pointermove', ({ x }) => Message.MovedDrag({ x }))
          .on('pointerup', Message.EndedDrag())
          .on('pointercancel', Message.EndedDrag())
          .on('dblclick', Message.ResetDivider())
          .children(h.span.class('divider-line'), h.span.class('divider-handle')),
        h.a
          .class('comparison-context')
          .attr('href', collectionHref(collection.id))
          .children(
            h.span.attr('aria-hidden', 'true').children('←'),
            h.span.class('comparison-context-name').children(collection.name),
            h.span
              .class('comparison-context-count')
              .children(countLabel(collection.comparisonCount, 'comparison')),
          ),
        h.div.class('comparison-dock').children(
          h.div
            .class('comparison-hint', errorMessage !== null && 'is-error')
            .children(
              h.p.attr('role', errorMessage ? 'alert' : 'status').children(hintText),
              collection.canUndoLastAction &&
                noticeText !== null &&
                !model.swapAcknowledged &&
                h.button
                  .attrs({ type: 'button', 'aria-keyshortcuts': 'u' })
                  .disabled(working)
                  .on('click', Message.RequestedUndo())
                  .children(
                    h.span('Undo'),
                    h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('U'),
                  ),
            ),
          h.div
            .class('comparison-choices')
            .attr('aria-label', 'Choose a website')
            .children(
              h.button
                .attrs({ type: 'button', 'aria-keyshortcuts': 'ArrowLeft' })
                .disabled(working)
                .on('click', Message.RequestedChoice({ choice: 'left' }))
                .children(
                  h.span('Left'),
                  h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('←'),
                ),
              h.button
                .attrs({ type: 'button', 'aria-keyshortcuts': 's' })
                .disabled(working)
                .on('click', Message.SwappedSides())
                .children(
                  h.span('Swap'),
                  h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('S'),
                ),
              h.button
                .attrs({ type: 'button', 'aria-keyshortcuts': 'ArrowDown' })
                .disabled(working)
                .on('click', Message.RequestedChoice({ choice: 'skip' }))
                .children(
                  h.span('Skip'),
                  h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('↓'),
                ),
              h.button
                .attrs({ type: 'button', 'aria-keyshortcuts': 'ArrowRight' })
                .disabled(working)
                .on('click', Message.RequestedChoice({ choice: 'right' }))
                .children(
                  h.span('Right'),
                  h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('→'),
                ),
            ),
        ),
        h.div.class('site-status site-status-left').children(
          h.a
            .attrs({ href: visiblePair.left.url, target: '_blank', rel: 'noreferrer' })
            .children(
              visibleSideLoading.left &&
                h.span
                  .class('site-status-spinner')
                  .attrs({ role: 'status', 'aria-label': 'Still loading' }),
              visiblePair.left.domain,
            ),
          h.button
            .attrs({
              type: 'button',
              'aria-label': `Mark ${visiblePair.left.domain} as unavailable`,
              'aria-keyshortcuts': 'z',
            })
            .disabled(working)
            .on('click', Message.RequestedMarkUnavailable({ side: 'left' }))
            .children(
              h.span('Didn’t load?'),
              h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('Z'),
            ),
        ),
        h.div.class('site-status site-status-right').children(
          h.a
            .attrs({ href: visiblePair.right.url, target: '_blank', rel: 'noreferrer' })
            .children(
              visibleSideLoading.right &&
                h.span
                  .class('site-status-spinner')
                  .attrs({ role: 'status', 'aria-label': 'Still loading' }),
              visiblePair.right.domain,
            ),
          h.button
            .attrs({
              type: 'button',
              'aria-label': `Mark ${visiblePair.right.domain} as unavailable`,
              'aria-keyshortcuts': 'x',
            })
            .disabled(working)
            .on('click', Message.RequestedMarkUnavailable({ side: 'right' }))
            .children(
              h.span('Didn’t load?'),
              h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('X'),
            ),
        ),
        h.div.class(
          'vote-feedback',
          feedbackChoice !== null && 'is-visible',
          feedbackChoice !== null && `feedback-${feedbackChoice}`,
        ),
      )
  },
})
