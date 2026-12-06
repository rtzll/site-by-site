import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Head, UiSchema, type View } from 'effect/ui'
import { Html, HtmlHead, HtmlSubscription } from 'effect/ui/html'

import { CompareStage } from '../components/compare-stage.ts'
import { LoadingPage, MissingCollection } from '../components/shared.ts'
import {
  ComparisonQuery,
  MarkSiteUnavailable,
  RefreshComparison,
  SubmitChoice,
  UndoLastAction,
} from '../data/library-queries.ts'
import { VoteChoice, formatLibraryError } from '../domain/library.ts'
import { collectionHref, homeHref, rankingHref } from '../routes.ts'

const Banner = UiSchema.TaggedEnum({
  Idle: {},
  Notice: { text: Schema.String },
  Error: { message: Schema.String },
})

const Message = UiSchema.TaggedEnum({
  ChangedViewport: { supported: Schema.Boolean },
  SubmittedChoice: { visibleChoice: VoteChoice, storedChoice: VoteChoice },
  RecordedChoice: { choice: VoteChoice },
  FailedChoice: { message: Schema.String, stale: Schema.Boolean },
  MarkedSideUnavailable: { websiteId: Schema.String },
  CompletedMarkUnavailable: {},
  FailedMarkUnavailable: { message: Schema.String, stale: Schema.Boolean },
  RequestedUndo: {},
  CompletedUndo: { restored: Schema.Boolean },
  FailedUndo: { message: Schema.String },
  SwappedSides: {},
  ClearedBanner: {},
})

export const ClearNotice = Command.make('compare/ClearNotice', { mode: 'switch' }, () =>
  Effect.sleep('4 seconds'),
)

export const ComparePage = Html.component({
  name: 'ComparePage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({
    mutating: Schema.Boolean,
    feedbackChoice: Schema.NullOr(VoteChoice),
    banner: Banner,
    viewportSupported: Schema.Boolean,
  }),
  message: Message,
  restore: false,
  queries: {
    comparison: {
      query: ComparisonQuery,
      args: ({ props }) => ({ collectionId: props.collectionId }),
    },
  },
}).make({
  init: () => ({
    mutating: false,
    feedbackChoice: null,
    banner: Banner.Idle(),
    viewportSupported: true,
  }),
  update: {
    ChangedViewport: ($, { supported }) => $.evolve({ viewportSupported: supported }),
    SubmittedChoice: ($, { storedChoice, visibleChoice }) => {
      if (!AsyncResult.isSuccess($.queries.comparison) || $.model.mutating) {
        return $.model
      }
      const { collection, pair } = $.queries.comparison.value
      if (!collection || !pair) {
        return $.model
      }
      return $.evolve({
        mutating: true,
        feedbackChoice: visibleChoice,
        banner: Banner.Idle(),
      }).run(
        Command.interrupt(ClearNotice),
        SubmitChoice.make({
          collectionId: collection.id,
          pairId: pair.id,
          choice: storedChoice,
        }).pipe(
          Command.match({
            onSuccess: () => Message.RecordedChoice({ choice: visibleChoice }),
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
      return stale
        ? next.run(
            Command.map(
              RefreshComparison.make({ collectionId: $.props.collectionId }),
              () => Component.noop,
            ),
          )
        : next
    },
    MarkedSideUnavailable: ($, { websiteId }) => {
      if (!AsyncResult.isSuccess($.queries.comparison) || $.model.mutating) {
        return $.model
      }
      const { collection, pair } = $.queries.comparison.value
      if (!collection || !pair) {
        return $.model
      }
      return $.evolve({
        mutating: true,
        banner: Banner.Idle(),
      }).run(
        Command.interrupt(ClearNotice),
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
        banner: Banner.Error({ message }),
      })
      return stale
        ? next.run(
            Command.map(
              RefreshComparison.make({ collectionId: $.props.collectionId }),
              () => Component.noop,
            ),
          )
        : next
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
    FailedUndo: ($, { message }) =>
      $.evolve({
        mutating: false,
        banner: Banner.Error({ message }),
      }),
    SwappedSides: ($) => $.evolve({ banner: Banner.Idle() }).run(Command.interrupt(ClearNotice)),
    ClearedBanner: ($) => $.evolve({ banner: Banner.Idle() }),
  },
  subscriptions: ({ model, queries }) => {
    const canUndoEmptyState =
      AsyncResult.isSuccess(queries.comparison) &&
      queries.comparison.value.pair === null &&
      queries.comparison.value.collection?.canUndoLastAction === true

    return [
      HtmlSubscription.onMediaQuery('(min-width: 640px)', (supported) =>
        Message.ChangedViewport({ supported }),
      ),
      model.viewportSupported &&
        !model.mutating &&
        canUndoEmptyState &&
        HtmlSubscription.shortcuts([
          { key: 'u', message: Message.RequestedUndo() },
          { key: 'U', message: Message.RequestedUndo() },
        ]),
    ]
  },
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
      onInitial: () => renderState(LoadingPage(h)),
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
          return renderState(MissingCollection(h))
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

        return CompareStage(h, {
          key: pair.id,
          props: {
            collection,
            pair,
            working,
            mutatingUnavailable: h.isRunning(MarkSiteUnavailable),
            feedbackChoice: model.feedbackChoice,
            noticeText: model.banner._tag === 'Notice' ? model.banner.text : null,
            errorMessage,
          },
          onEmit: {
            Chose: ({ storedChoice, visibleChoice }) =>
              Message.SubmittedChoice({ storedChoice, visibleChoice }),
            MarkedUnavailable: ({ websiteId }) => Message.MarkedSideUnavailable({ websiteId }),
            RequestedUndo: () => Message.RequestedUndo(),
            SwappedSides: () => Message.SwappedSides(),
          },
        })
      },
    })
  },
})
