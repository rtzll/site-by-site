import { Command, Component, Head, UiSchema, type View } from '@effect/ui'
import { Html, HtmlCommand, HtmlHead, HtmlSubscription } from '@effect/ui/html'
import { Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'

import { clampPercent, countLabel } from '../components/shared.ts'
import {
  ComparisonQuery,
  MarkSiteUnavailable,
  RefreshComparison,
  SubmitChoice,
  UndoLastAction,
} from '../data/library-queries.ts'
import { VoteChoice, formatLibraryError } from '../domain/library.ts'
import { collectionHref, homeHref, rankingHref } from '../routes.ts'
import { orientPair, translateVisibleChoice } from '../services/pair-orientation.ts'

const Side = Schema.Literals(['left', 'right'])

const Banner = UiSchema.TaggedEnum({
  Idle: {},
  Notice: { text: Schema.String },
  SwapAck: {},
  Error: { message: Schema.String },
})

const Message = UiSchema.TaggedEnum({
  SyncedPair: { pairId: Schema.NullOr(Schema.String) },
  ChangedViewport: { supported: Schema.Boolean },
  ChangedFinePointer: { fine: Schema.Boolean },
  SubmittedChoice: { choice: VoteChoice },
  RecordedChoice: { choice: VoteChoice },
  FailedChoice: { message: Schema.String, stale: Schema.Boolean },
  MarkedSideUnavailable: { side: Side },
  CompletedMarkUnavailable: {},
  FailedMarkUnavailable: { message: Schema.String, stale: Schema.Boolean },
  RequestedUndo: {},
  CompletedUndo: { restored: Schema.Boolean },
  FailedUndo: { message: Schema.String },
  SwappedSides: {},
  ClearedBanner: {},
  TimedOutPairLoading: { pairId: Schema.String },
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

export const ClearNotice = Command.make('compare/ClearNotice', { mode: 'switch' }, () =>
  Effect.sleep('4 seconds'),
)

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

export const ComparePage = Html.component({
  name: 'ComparePage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({
    activePairId: Schema.NullOr(Schema.String),
    mutating: Schema.Boolean,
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
    feedbackChoice: Schema.NullOr(VoteChoice),
    banner: Banner,
    viewportSupported: Schema.Boolean,
    hasFinePointer: Schema.Boolean,
  }),
  message: Message,
  restore: false,
  queries: {
    comparison: {
      query: ComparisonQuery,
      args: ({ props }) => ({ collectionId: props.collectionId }),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? Message.SyncedPair({ pairId: result.value.pair?.id ?? null })
          : Message.SyncedPair({ pairId: null }),
    },
  },
}).make({
  init: () => ({
    activePairId: null,
    mutating: false,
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
    feedbackChoice: null,
    banner: Banner.Idle(),
    viewportSupported: true,
    hasFinePointer: true,
  }),
  update: {
    SyncedPair: ($, { pairId }) => {
      if (pairId === $.model.activePairId) {
        return $.model
      }
      const next = $.evolve({
        activePairId: pairId,
        dividerPercent: 50,
        pairLoading: pairId !== null,
        leftLoaded: false,
        rightLoaded: false,
        keyboardPaused: false,
        sidesSwapped: false,
        banner: $.model.banner._tag === 'SwapAck' ? Banner.Idle() : $.model.banner,
      })
      if (pairId === null) {
        return next.run(Command.interrupt(ClearSwapAck), Command.interrupt(TimeoutPairLoading))
      }
      return next.run(
        Command.interrupt(ClearSwapAck),
        Command.map(TimeoutPairLoading.make({ pairId }), () =>
          Message.TimedOutPairLoading({ pairId }),
        ),
        ...($.model.viewportSupported ? [focusStage()] : []),
      )
    },
    ChangedViewport: ($, { supported }) => {
      const next = $.evolve({
        viewportSupported: supported,
        keyboardPaused: false,
      })
      const hasPair =
        AsyncResult.isSuccess($.queries.comparison) && $.queries.comparison.value.pair !== null
      return supported && hasPair ? next.run(focusStage()) : next
    },
    ChangedFinePointer: ($, { fine }) => $.evolve({ hasFinePointer: fine }),
    SubmittedChoice: ($, { choice }) => {
      if (!AsyncResult.isSuccess($.queries.comparison) || $.model.mutating) {
        return $.model
      }
      const { collection, pair } = $.queries.comparison.value
      if (!collection || !pair) {
        return $.model
      }
      return $.evolve({
        mutating: true,
        feedbackChoice: choice,
        keyboardPaused: false,
        banner: Banner.Idle(),
      }).run(
        Command.interrupt(ClearNotice),
        Command.interrupt(ClearSwapAck),
        SubmitChoice.make({
          collectionId: collection.id,
          pairId: pair.id,
          choice: translateVisibleChoice(choice, $.model.sidesSwapped),
        }).pipe(
          Command.match({
            onSuccess: () => Message.RecordedChoice({ choice }),
            onFailure: (error) =>
              Message.FailedChoice({
                message: formatLibraryError(error, 'That choice could not be saved.'),
                stale: error._tag === 'ComparisonStaleError',
              }),
          }),
        ),
      )
    },
    RecordedChoice: ($, { choice }) =>
      $.evolve({
        mutating: false,
        feedbackChoice: null,
        banner: Banner.Notice({ text: choice === 'skip' ? 'Pair skipped' : 'Choice saved' }),
      }).run(Command.map(ClearNotice.make(), () => Message.ClearedBanner())),
    FailedChoice: ($, { message, stale }) => {
      const next = $.evolve({
        mutating: false,
        feedbackChoice: null,
        banner: Banner.Error({ message }),
      })
      const commands = [
        ...(stale
          ? [
              Command.map(
                RefreshComparison.make({ collectionId: $.props.collectionId }),
                () => Component.noop,
              ),
            ]
          : []),
        ...($.model.activePairId ? [focusStage()] : []),
      ]
      return commands.length > 0 ? next.run(...commands) : next
    },
    MarkedSideUnavailable: ($, { side }) => {
      if (!AsyncResult.isSuccess($.queries.comparison) || $.model.mutating) {
        return $.model
      }
      const { collection, pair } = $.queries.comparison.value
      if (!collection || !pair) {
        return $.model
      }
      const websiteId = orientPair(pair, $.model.sidesSwapped)[side].id
      return $.evolve({
        mutating: true,
        pairLoading: true,
        banner: Banner.Idle(),
      }).run(
        Command.interrupt(ClearNotice),
        Command.interrupt(ClearSwapAck),
        MarkSiteUnavailable.make({
          collectionId: collection.id,
          pairId: pair.id,
          websiteId,
        }).pipe(
          Command.match({
            onSuccess: () => Message.CompletedMarkUnavailable(),
            onFailure: (error) =>
              Message.FailedMarkUnavailable({
                message: formatLibraryError(error, 'That site could not be marked unavailable.'),
                stale: error._tag === 'ComparisonStaleError',
              }),
          }),
        ),
      )
    },
    CompletedMarkUnavailable: ($) =>
      $.evolve({
        mutating: false,
        banner: Banner.Notice({ text: 'Site removed from comparisons' }),
      }).run(Command.map(ClearNotice.make(), () => Message.ClearedBanner())),
    FailedMarkUnavailable: ($, { message, stale }) => {
      const next = $.evolve({
        mutating: false,
        pairLoading: false,
        banner: Banner.Error({ message }),
      })
      const commands = [
        ...(stale
          ? [
              Command.map(
                RefreshComparison.make({ collectionId: $.props.collectionId }),
                () => Component.noop,
              ),
            ]
          : []),
        ...($.model.activePairId ? [focusStage()] : []),
      ]
      return commands.length > 0 ? next.run(...commands) : next
    },
    RequestedUndo: ($) => {
      if (!AsyncResult.isSuccess($.queries.comparison) || $.model.mutating) {
        return $.model
      }
      const { collection } = $.queries.comparison.value
      if (!collection?.canUndoLastAction) {
        return $.model
      }
      return $.evolve({
        mutating: true,
        banner: Banner.Idle(),
      }).run(
        Command.interrupt(ClearNotice),
        Command.interrupt(ClearSwapAck),
        UndoLastAction.make({ collectionId: collection.id }).pipe(
          Command.match({
            onSuccess: ({ pair }) => Message.CompletedUndo({ restored: pair !== null }),
            onFailure: (error) =>
              Message.FailedUndo({
                message: formatLibraryError(error, 'The last action could not be undone.'),
              }),
          }),
        ),
      )
    },
    CompletedUndo: ($, { restored }) => {
      if (!restored) {
        return $.evolve({
          mutating: false,
          banner: Banner.Error({ message: 'There is no comparison action to undo.' }),
        })
      }
      return $.evolve({
        mutating: false,
        banner: Banner.Notice({ text: 'Last action undone' }),
      }).run(Command.map(ClearNotice.make(), () => Message.ClearedBanner()))
    },
    FailedUndo: ($, { message }) => {
      const next = $.evolve({
        mutating: false,
        banner: Banner.Error({ message }),
      })
      return $.model.activePairId ? next.run(focusStage()) : next
    },
    SwappedSides: ($) => {
      if (!$.model.activePairId || $.model.mutating) {
        return $.model
      }
      return $.evolve({
        sidesSwapped: !$.model.sidesSwapped,
        keyboardPaused: false,
        dividerPercent: 50,
        banner: Banner.SwapAck(),
      }).run(
        Command.interrupt(ClearNotice),
        Command.map(ClearSwapAck.make(), () => Message.ClearedBanner()),
        focusStage(),
      )
    },
    ClearedBanner: ($) => $.evolve({ banner: Banner.Idle() }),
    TimedOutPairLoading: ($, { pairId }) =>
      $.model.activePairId === pairId ? $.evolve({ pairLoading: false }) : $.model,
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
        savedDividerPercent: $.model.dividerPercent,
        dividerPercent: side === 'left' ? 100 : 0,
      }),
    ReleasedPeek: ($) => $.evolve({ dividerPercent: $.model.savedDividerPercent }),
    WindowBlurred: ($) =>
      $.model.hasFinePointer && $.model.activePairId !== null && $.model.viewportSupported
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
    model.viewportSupported &&
      !model.mutating &&
      HtmlSubscription.shortcuts([
        { key: 'ArrowLeft', message: Message.SubmittedChoice({ choice: 'left' }) },
        { key: 'ArrowRight', message: Message.SubmittedChoice({ choice: 'right' }) },
        { key: 'ArrowDown', message: Message.SubmittedChoice({ choice: 'skip' }) },
        { key: 's', message: Message.SwappedSides() },
        { key: 'S', message: Message.SwappedSides() },
        { key: 'z', message: Message.MarkedSideUnavailable({ side: 'left' }) },
        { key: 'Z', message: Message.MarkedSideUnavailable({ side: 'left' }) },
        { key: 'x', message: Message.MarkedSideUnavailable({ side: 'right' }) },
        { key: 'X', message: Message.MarkedSideUnavailable({ side: 'right' }) },
        { key: 'u', message: Message.RequestedUndo() },
        { key: 'U', message: Message.RequestedUndo() },
        { key: '1', message: Message.PressedPeek({ side: 'left' }) },
        { key: '2', message: Message.PressedPeek({ side: 'right' }) },
      ]),
    model.viewportSupported &&
      HtmlSubscription.onDocument('keyup', ({ key }) =>
        key === '1' || key === '2' ? Message.ReleasedPeek() : undefined,
      ),
    model.viewportSupported &&
      model.activePairId !== null &&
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

    const working =
      model.mutating ||
      h.isRunning(SubmitChoice) ||
      h.isRunning(MarkSiteUnavailable) ||
      h.isRunning(UndoLastAction)

    const errorMessage = model.banner._tag === 'Error' ? model.banner.message : null

    return AsyncResult.matchWithError(h.queries.comparison, {
      onInitial: () =>
        renderState(
          h.div
            .class('workspace-state loading-page')
            .attr('aria-live', 'polite')
            .children(h.p('Opening your local library…')),
        ),
      onError: (error) =>
        renderState(
          h.div
            .class('workspace-state')
            .children(
              h.h1('Comparison could not be opened'),
              h.p.attr('role', 'alert').children(formatLibraryError(error)),
              h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
            ),
        ),
      onDefect: () =>
        renderState(
          h.div
            .class('workspace-state')
            .children(
              h.h1('Comparison could not be opened'),
              h.p.attr('role', 'alert').children('Your local library could not be opened.'),
              h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
            ),
        ),
      onSuccess: ({ value: { collection, pair } }) => {
        if (collection === null) {
          return renderState(
            h.div
              .class('workspace-state')
              .children(
                h.h1('Collection not found'),
                h.p('It may have been created in another browser or cleared from this one.'),
                h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
              ),
          )
        }

        if (!model.viewportSupported) {
          return renderState(
            h.div
              .class('workspace-state comparison-width-state')
              .children(
                h.h1('Comparison needs a wider window'),
                h.p(
                  'Use a window at least 640 pixels wide to compare two websites. Your collection and ranking are still available here.',
                ),
                errorMessage !== null && h.p.attr('role', 'alert').children(errorMessage),
                h.div
                  .class('workspace-state-actions')
                  .children(
                    h.a
                      .class('workspace-state-link')
                      .attr('href', collectionHref(collection.id))
                      .children('View collection'),
                    h.a
                      .class('workspace-state-link')
                      .attr('href', rankingHref(collection.id))
                      .children('View ranking'),
                  ),
              ),
          )
        }

        if (pair === null) {
          return renderState(
            h.div
              .class('workspace-state')
              .children(
                h.h1('Two available sites are needed'),
                errorMessage !== null
                  ? h.p.attr('role', 'alert').children(errorMessage)
                  : h.p(
                      collection.canUndoLastAction
                        ? 'Undo the last action or return to the collection to add more websites.'
                        : 'Return to the collection to add more websites.',
                    ),
                h.div
                  .class('workspace-state-actions')
                  .children(
                    collection.canUndoLastAction &&
                      h.button
                        .class('workspace-control')
                        .attrs({ type: 'button', 'aria-keyshortcuts': 'u' })
                        .disabled(working)
                        .on('click', Message.RequestedUndo())
                        .children('Undo last action'),
                    h.a
                      .class('workspace-state-link')
                      .attr('href', collectionHref(collection.id))
                      .children('View collection'),
                    h.a
                      .class('workspace-state-link')
                      .attr('href', rankingHref(collection.id))
                      .children('View ranking'),
                  ),
              ),
          )
        }

        const visiblePair = orientPair(pair, model.sidesSwapped)
        const visibleSideLoading = {
          left: !model.pairLoading && !(model.sidesSwapped ? model.rightLoaded : model.leftLoaded),
          right: !model.pairLoading && !(model.sidesSwapped ? model.leftLoaded : model.rightLoaded),
        }

        const hintText =
          errorMessage ??
          (model.keyboardPaused
            ? 'Click the divider to use keys'
            : model.banner._tag === 'SwapAck'
              ? 'Sides switched'
              : model.banner._tag === 'Notice'
                ? model.banner.text
                : 'Drag the divider to inspect both sites')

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
                    model.banner._tag === 'Notice' &&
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
                    .on('click', Message.SubmittedChoice({ choice: 'left' }))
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
                    .on('click', Message.SubmittedChoice({ choice: 'skip' }))
                    .children(
                      h.span('Skip'),
                      h.kbd.class('shortcut-key').attr('aria-hidden', 'true').children('↓'),
                    ),
                  h.button
                    .attrs({ type: 'button', 'aria-keyshortcuts': 'ArrowRight' })
                    .disabled(working)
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
                .disabled(working)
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
                .disabled(working)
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
  },
})
