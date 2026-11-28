import { Command, Component, Head, UiSchema, type View } from '@effect/ui'
import { Html, HtmlCommand, HtmlHead, HtmlSubscription } from '@effect/ui/html'
import { Effect, Option, Schema } from 'effect'

import { clampPercent, countLabel } from '../components/shared.ts'
import {
  CollectionSummarySchema,
  ComparisonPairSchema,
  LoadComparison,
  MarkSiteUnavailable,
  SubmitChoice,
  UndoLastAction,
  VoteChoiceSchema,
} from '../data/library-service.ts'
import { collectionHref, homeHref, rankingHref } from '../routes.ts'
import { orientPair, translateVisibleChoice } from '../services/pair-orientation.ts'

const SideSchema = Schema.Literals(['left', 'right'])

const Message = UiSchema.TaggedEnum({
  LoadedComparison: {
    collection: Schema.NullOr(CollectionSummarySchema),
    pair: Schema.NullOr(ComparisonPairSchema),
  },
  FailedLoad: { message: Schema.String },
  ChangedViewport: { supported: Schema.Boolean },
  ChangedFinePointer: { fine: Schema.Boolean },
  SubmittedChoice: { choice: VoteChoiceSchema },
  RecordedChoice: {
    choice: VoteChoiceSchema,
    collection: Schema.NullOr(CollectionSummarySchema),
    pair: Schema.NullOr(ComparisonPairSchema),
  },
  FailedChoice: { message: Schema.String },
  MarkedSideUnavailable: { side: SideSchema },
  CompletedMarkUnavailable: {
    collection: Schema.NullOr(CollectionSummarySchema),
    pair: Schema.NullOr(ComparisonPairSchema),
  },
  FailedMarkUnavailable: { message: Schema.String },
  RequestedUndo: {},
  CompletedUndo: {
    collection: Schema.NullOr(CollectionSummarySchema),
    pair: Schema.NullOr(ComparisonPairSchema),
  },
  FailedUndo: { message: Schema.String },
  SwappedSides: {},
  ClearedSwapAck: {},
  ClearedNotice: {},
  TimedOutPairLoading: { pairId: Schema.String },
  LoadedFrame: { side: SideSchema },
  PressedPeek: { side: SideSchema },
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

const ClearComparisonNotice = Command.make('compare/ClearNotice', { mode: 'switch' }, () =>
  Effect.sleep('4 seconds').pipe(Effect.as(Message.ClearedNotice())),
)

const ClearSwapAck = Command.make('compare/ClearSwapAck', { mode: 'switch' }, () =>
  Effect.sleep('1 second').pipe(Effect.as(Message.ClearedSwapAck())),
)

const TimeoutPairLoading = Command.make(
  'compare/TimeoutPairLoading',
  { args: { pairId: Schema.String }, mode: 'switch' },
  ({ pairId }) =>
    Effect.sleep('2500 millis').pipe(Effect.as(Message.TimedOutPairLoading({ pairId }))),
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

export const ComparePage = Html.component({
  name: 'ComparePage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    collection: Schema.NullOr(CollectionSummarySchema),
    pair: Schema.NullOr(ComparisonPairSchema),
    working: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    dividerPercent: Schema.Number,
    savedDividerPercent: Schema.Number,
    draggingDivider: Schema.Boolean,
    stageLeft: Schema.Number,
    stageWidth: Schema.Number,
    pairLoading: Schema.Boolean,
    leftLoaded: Schema.Boolean,
    rightLoaded: Schema.Boolean,
    keyboardPaused: Schema.Boolean,
    sidesSwapped: Schema.Boolean,
    swapAcknowledgement: Schema.Boolean,
    feedbackChoice: Schema.NullOr(VoteChoiceSchema),
    undoAvailable: Schema.Boolean,
    comparisonNotice: Schema.NullOr(Schema.String),
    comparisonViewportSupported: Schema.Boolean,
    hasFinePointer: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      collection: null,
      pair: null,
      working: false,
      error: null,
      dividerPercent: 50,
      savedDividerPercent: 50,
      draggingDivider: false,
      stageLeft: 0,
      stageWidth: 0,
      pairLoading: false,
      leftLoaded: false,
      rightLoaded: false,
      keyboardPaused: false,
      sidesSwapped: false,
      swapAcknowledgement: false,
      feedbackChoice: null,
      undoAvailable: false,
      comparisonNotice: null,
      comparisonViewportSupported: true,
      hasFinePointer: true,
    }).run(
      LoadComparison.make({ collectionId: $.props.collectionId }).pipe(
        Command.match({
          onSuccess: ({ collection, pair }) => Message.LoadedComparison({ collection, pair }),
          onFailure: ({ message }) => Message.FailedLoad({ message }),
        }),
      ),
    ),
  update: {
    LoadedComparison: ($, { collection, pair }) => {
      const next = $.evolve({
        loading: false,
        collection,
        pair,
        undoAvailable: Boolean(collection?.canUndoLastAction),
        dividerPercent: 50,
        pairLoading: pair !== null,
        leftLoaded: false,
        rightLoaded: false,
        keyboardPaused: false,
        sidesSwapped: false,
        swapAcknowledgement: false,
        error: null,
      })
      if (!pair) {
        return next
      }
      return next.run(
        TimeoutPairLoading.make({ pairId: pair.id }),
        ...($.model.comparisonViewportSupported ? [focusStage()] : []),
      )
    },
    FailedLoad: ($, { message }) => $.evolve({ loading: false, error: message }),
    ChangedViewport: ($, { supported }) => {
      const next = $.evolve({
        comparisonViewportSupported: supported,
        keyboardPaused: false,
      })
      return supported && $.model.pair !== null ? next.run(focusStage()) : next
    },
    ChangedFinePointer: ($, { fine }) => $.evolve({ hasFinePointer: fine }),
    SubmittedChoice: ($, { choice }) => {
      if (!$.model.collection || !$.model.pair || $.model.working) {
        return $.model
      }
      return $.evolve({
        working: true,
        feedbackChoice: choice,
        keyboardPaused: false,
        error: null,
        comparisonNotice: null,
      }).run(
        Command.interrupt(ClearComparisonNotice),
        SubmitChoice.make({
          collectionId: $.model.collection.id,
          pairId: $.model.pair.id,
          choice: translateVisibleChoice(choice, $.model.sidesSwapped),
        }).pipe(
          Command.match({
            onSuccess: ({ collection, pair }) =>
              Message.RecordedChoice({ choice, collection, pair }),
            onFailure: ({ message }) => Message.FailedChoice({ message }),
          }),
        ),
      )
    },
    RecordedChoice: ($, { choice, collection, pair }) => {
      const next = $.evolve({
        working: false,
        collection,
        pair,
        feedbackChoice: null,
        dividerPercent: 50,
        pairLoading: pair !== null,
        leftLoaded: false,
        rightLoaded: false,
        keyboardPaused: false,
        sidesSwapped: false,
        swapAcknowledgement: false,
        undoAvailable: Boolean(collection?.canUndoLastAction),
        comparisonNotice: choice === 'skip' ? 'Pair skipped' : 'Choice saved',
        error: null,
      })
      return next.run(
        Command.interrupt(ClearSwapAck),
        ClearComparisonNotice.make(),
        ...(pair ? [TimeoutPairLoading.make({ pairId: pair.id }), focusStage()] : []),
      )
    },
    FailedChoice: ($, { message }) => {
      const next = $.evolve({ working: false, feedbackChoice: null, error: message })
      return $.model.pair ? next.run(focusStage()) : next
    },
    MarkedSideUnavailable: ($, { side }) => {
      if (!$.model.collection || !$.model.pair || $.model.working) {
        return $.model
      }
      const websiteId = orientPair($.model.pair, $.model.sidesSwapped)[side].id
      return $.evolve({
        working: true,
        pairLoading: true,
        error: null,
        comparisonNotice: null,
      }).run(
        Command.interrupt(ClearComparisonNotice),
        MarkSiteUnavailable.make({
          collectionId: $.model.collection.id,
          pairId: $.model.pair.id,
          websiteId,
        }).pipe(
          Command.match({
            onSuccess: ({ collection, pair }) =>
              Message.CompletedMarkUnavailable({ collection, pair }),
            onFailure: ({ message }) => Message.FailedMarkUnavailable({ message }),
          }),
        ),
      )
    },
    CompletedMarkUnavailable: ($, { collection, pair }) => {
      const next = $.evolve({
        working: false,
        collection,
        pair,
        dividerPercent: 50,
        pairLoading: pair !== null,
        leftLoaded: false,
        rightLoaded: false,
        keyboardPaused: false,
        sidesSwapped: false,
        swapAcknowledgement: false,
        undoAvailable: Boolean(collection?.canUndoLastAction),
        comparisonNotice: 'Site removed from comparisons',
        error: null,
      })
      return next.run(
        Command.interrupt(ClearSwapAck),
        ClearComparisonNotice.make(),
        ...(pair ? [TimeoutPairLoading.make({ pairId: pair.id }), focusStage()] : []),
      )
    },
    FailedMarkUnavailable: ($, { message }) => {
      const next = $.evolve({ working: false, pairLoading: false, error: message })
      return $.model.pair ? next.run(focusStage()) : next
    },
    RequestedUndo: ($) => {
      if (!$.model.collection || $.model.working || !$.model.undoAvailable) {
        return $.model
      }
      return $.evolve({
        working: true,
        error: null,
        comparisonNotice: null,
      }).run(
        Command.interrupt(ClearComparisonNotice),
        UndoLastAction.make({ collectionId: $.model.collection.id }).pipe(
          Command.match({
            onSuccess: ({ collection, pair }) => Message.CompletedUndo({ collection, pair }),
            onFailure: ({ message }) => Message.FailedUndo({ message }),
          }),
        ),
      )
    },
    CompletedUndo: ($, { collection, pair }) => {
      if (!pair) {
        return $.evolve({
          working: false,
          collection,
          undoAvailable: Boolean(collection?.canUndoLastAction),
          error: 'There is no comparison action to undo.',
        })
      }
      return $.evolve({
        working: false,
        collection,
        pair,
        dividerPercent: 50,
        pairLoading: true,
        leftLoaded: false,
        rightLoaded: false,
        keyboardPaused: false,
        sidesSwapped: false,
        swapAcknowledgement: false,
        undoAvailable: Boolean(collection?.canUndoLastAction),
        comparisonNotice: 'Last action undone',
        error: null,
      }).run(
        Command.interrupt(ClearSwapAck),
        ClearComparisonNotice.make(),
        TimeoutPairLoading.make({ pairId: pair.id }),
        focusStage(),
      )
    },
    FailedUndo: ($, { message }) => {
      const next = $.evolve({ working: false, error: message })
      return $.model.pair ? next.run(focusStage()) : next
    },
    SwappedSides: ($) => {
      if (!$.model.pair || $.model.working) {
        return $.model
      }
      return $.evolve({
        sidesSwapped: !$.model.sidesSwapped,
        swapAcknowledgement: true,
        keyboardPaused: false,
        dividerPercent: 50,
      }).run(ClearSwapAck.make(), focusStage())
    },
    ClearedSwapAck: ($) => $.evolve({ swapAcknowledgement: false }),
    ClearedNotice: ($) => $.evolve({ comparisonNotice: null }),
    TimedOutPairLoading: ($, { pairId }) =>
      $.model.pair?.id === pairId ? $.evolve({ pairLoading: false }) : $.model,
    LoadedFrame: ($, { side }) => {
      const leftLoaded = side === 'left' ? true : $.model.leftLoaded
      const rightLoaded = side === 'right' ? true : $.model.rightLoaded
      return $.evolve({
        leftLoaded,
        rightLoaded,
        pairLoading: leftLoaded && rightLoaded ? false : $.model.pairLoading,
      })
    },
    PressedPeek: ($, { side }) =>
      $.evolve({
        savedDividerPercent: $.model.dividerPercent,
        dividerPercent: side === 'left' ? 100 : 0,
      }),
    ReleasedPeek: ($) => $.evolve({ dividerPercent: $.model.savedDividerPercent }),
    WindowBlurred: ($) =>
      $.model.hasFinePointer && $.model.pair !== null && $.model.comparisonViewportSupported
        ? $.run(CheckIframeFocus.make())
        : $.model,
    PausedKeyboard: ($) => $.evolve({ keyboardPaused: true }),
    StartedDrag: ($, { x }) => {
      const nextPercent =
        $.model.stageWidth > 0
          ? clampPercent(((x - $.model.stageLeft) / $.model.stageWidth) * 100)
          : $.model.dividerPercent
      return $.evolve({
        draggingDivider: true,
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
    ResetDivider: ($) => $.evolve({ dividerPercent: 50 }),
  },
  subscriptions: ({ model }) => [
    HtmlSubscription.onMediaQuery('(min-width: 640px)', (supported) =>
      Message.ChangedViewport({ supported }),
    ),
    HtmlSubscription.onMediaQuery('(any-pointer: fine)', (fine) =>
      Message.ChangedFinePointer({ fine }),
    ),
    model.comparisonViewportSupported &&
      HtmlSubscription.onDocument(
        'keydown',
        (payload) => {
          if (
            !model.comparisonViewportSupported ||
            payload.meta ||
            payload.ctrl ||
            payload.alt ||
            model.working ||
            payload.repeat
          ) {
            return undefined
          }
          if (payload.key === 'ArrowLeft') {
            return Message.SubmittedChoice({ choice: 'left' })
          }
          if (payload.key === 'ArrowRight') {
            return Message.SubmittedChoice({ choice: 'right' })
          }
          if (payload.key === 'ArrowDown') {
            return Message.SubmittedChoice({ choice: 'skip' })
          }
          if (payload.key.toLowerCase() === 's') {
            return Message.SwappedSides()
          }
          if (payload.key.toLowerCase() === 'z') {
            return Message.MarkedSideUnavailable({ side: 'left' })
          }
          if (payload.key.toLowerCase() === 'x') {
            return Message.MarkedSideUnavailable({ side: 'right' })
          }
          if (payload.key.toLowerCase() === 'u') {
            return Message.RequestedUndo()
          }
          if (payload.key === '1') {
            return Message.PressedPeek({ side: 'left' })
          }
          if (payload.key === '2') {
            return Message.PressedPeek({ side: 'right' })
          }
          return undefined
        },
        { preventDefault: true },
      ),
    model.comparisonViewportSupported &&
      HtmlSubscription.onDocument('keyup', ({ key }) =>
        key === '1' || key === '2' ? Message.ReleasedPeek() : undefined,
      ),
    model.comparisonViewportSupported &&
      model.pair !== null &&
      HtmlSubscription.onWindow('blur', Message.WindowBlurred()),
  ],
  head: () => [
    Head.title('Compare · Site by Site'),
    HtmlHead.bodyClass('comparison-body'),
    HtmlHead.meta({ name: 'theme-color', content: '#111111' }),
  ],
  view: (h, model) => {
    const renderState = (content: View.Input<typeof Message.Type, never>) =>
      h.div
        .class('app-shell workspace-shell')
        .children(h.main.class('workspace-main isolate').children(content))

    if (model.loading) {
      return renderState(
        h.div
          .class('workspace-state loading-page')
          .attr('aria-live', 'polite')
          .children(h.p('Opening your local library…')),
      )
    }

    if (model.collection === null) {
      return renderState(
        h.div
          .class('workspace-state')
          .children(
            h.h1(model.error ? 'Comparison could not be opened' : 'Collection not found'),
            model.error
              ? h.p.attr('role', 'alert').children(model.error)
              : h.p('It may have been created in another browser or cleared from this one.'),
            h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
          ),
      )
    }

    if (!model.comparisonViewportSupported) {
      return renderState(
        h.div
          .class('workspace-state comparison-width-state')
          .children(
            h.h1('Comparison needs a wider window'),
            h.p(
              'Use a window at least 640 pixels wide to compare two websites. Your collection and ranking are still available here.',
            ),
            model.error !== null && h.p.attr('role', 'alert').children(model.error),
            h.div
              .class('workspace-state-actions')
              .children(
                h.a
                  .class('workspace-state-link')
                  .attr('href', collectionHref(model.collection.id))
                  .children('View collection'),
                h.a
                  .class('workspace-state-link')
                  .attr('href', rankingHref(model.collection.id))
                  .children('View ranking'),
              ),
          ),
      )
    }

    if (model.pair === null) {
      return renderState(
        h.div
          .class('workspace-state')
          .children(
            h.h1('Two available sites are needed'),
            model.error
              ? h.p.attr('role', 'alert').children(model.error)
              : h.p(
                  model.undoAvailable
                    ? 'Undo the last action or return to the collection to add more websites.'
                    : 'Return to the collection to add more websites.',
                ),
            h.div
              .class('workspace-state-actions')
              .children(
                model.undoAvailable &&
                  h.button
                    .class('workspace-control')
                    .attrs({ type: 'button', 'aria-keyshortcuts': 'u' })
                    .disabled(model.working)
                    .on('click', Message.RequestedUndo())
                    .children('Undo last action'),
                h.a
                  .class('workspace-state-link')
                  .attr('href', collectionHref(model.collection.id))
                  .children('View collection'),
                h.a
                  .class('workspace-state-link')
                  .attr('href', rankingHref(model.collection.id))
                  .children('View ranking'),
              ),
          ),
      )
    }

    const { pair } = model
    const visiblePair = orientPair(pair, model.sidesSwapped)
    const visibleSideLoading = {
      left: !model.pairLoading && !(model.sidesSwapped ? model.rightLoaded : model.leftLoaded),
      right: !model.pairLoading && !(model.sidesSwapped ? model.leftLoaded : model.rightLoaded),
    }

    return h.main
      .ref(ComparisonStageRef)
      .class('comparison-stage isolate', model.pairLoading && 'is-loading')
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
          .attr('href', collectionHref(model.collection.id))
          .children(
            h.span.attr('aria-hidden', 'true').children('←'),
            h.span.class('comparison-context-name').children(model.collection.name),
            h.span
              .class('comparison-context-count')
              .children(countLabel(model.collection.comparisonCount, 'comparison')),
          ),
        h.div.class('comparison-dock').children(
          h.div
            .class('comparison-hint', model.error !== null && 'is-error')
            .children(
              h.p
                .attr('role', model.error ? 'alert' : 'status')
                .children(
                  model.error ??
                    (model.keyboardPaused
                      ? 'Click the divider to use keys'
                      : model.swapAcknowledgement
                        ? 'Sides switched'
                        : (model.comparisonNotice ?? 'Drag the divider to inspect both sites')),
                ),
              model.undoAvailable &&
                model.comparisonNotice !== null &&
                h.button
                  .attrs({ type: 'button', 'aria-keyshortcuts': 'u' })
                  .disabled(model.working)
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
                .disabled(model.working)
                .on('click', Message.SubmittedChoice({ choice: 'left' }))
                .children(
                  h.span('Left'),
                  h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('←'),
                ),
              h.button
                .attrs({ type: 'button', 'aria-keyshortcuts': 's' })
                .disabled(model.working)
                .on('click', Message.SwappedSides())
                .children(
                  h.span('Swap'),
                  h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('S'),
                ),
              h.button
                .attrs({ type: 'button', 'aria-keyshortcuts': 'ArrowDown' })
                .disabled(model.working)
                .on('click', Message.SubmittedChoice({ choice: 'skip' }))
                .children(
                  h.span('Skip'),
                  h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('↓'),
                ),
              h.button
                .attrs({ type: 'button', 'aria-keyshortcuts': 'ArrowRight' })
                .disabled(model.working)
                .on('click', Message.SubmittedChoice({ choice: 'right' }))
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
            .disabled(model.working)
            .on('click', Message.MarkedSideUnavailable({ side: 'left' }))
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
            .disabled(model.working)
            .on('click', Message.MarkedSideUnavailable({ side: 'right' }))
            .children(
              h.span('Didn’t load?'),
              h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('X'),
            ),
        ),
        h.div.class(
          'vote-feedback',
          model.feedbackChoice !== null && 'is-visible',
          model.feedbackChoice !== null && `feedback-${model.feedbackChoice}`,
        ),
      )
  },
})
