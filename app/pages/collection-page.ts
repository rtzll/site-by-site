import { Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Head, Router, UiSchema } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'

import { countLabel, LoadingPage, MissingCollection } from '../components/shared.ts'
import {
  AddWebsites,
  CollectionQuery,
  DeleteCollection,
  RankingQuery,
  RemoveSite,
  RenameCollection,
  RestoreSite,
} from '../data/library-queries.ts'
import { formatLibraryError } from '../domain/library.ts'
import { AppRoute, compareHref, homeHref, rankingHref } from '../routes.ts'
import { extractUrls } from '../utils/urls.ts'

const Message = UiSchema.TaggedEnum({
  ChangedRenameDraft: { value: Schema.String },
  SubmittedRename: { name: Schema.String },
  RenamedCollection: {},
  ChangedAddUrlsDraft: { value: Schema.String },
  SubmittedAddWebsites: { urls: Schema.String },
  AddedWebsites: {},
  ClickedDeleteCollection: {},
  DeletedCollection: {},
  ClickedRestoreSite: { websiteId: Schema.String },
  ClickedRemoveSite: { websiteId: Schema.String },
  UpdatedSite: {},
  FailedAction: { message: Schema.String },
})

export const CollectionPage = Html.component({
  name: 'CollectionPage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({
    renameDraft: Schema.NullOr(Schema.String),
    addUrlsDraft: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
  queries: {
    collection: {
      query: CollectionQuery,
      args: ({ props }) => ({ collectionId: props.collectionId }),
    },
    ranking: {
      query: RankingQuery,
      args: ({ props }) => ({ collectionId: props.collectionId }),
    },
  },
}).make({
  init: () => ({
    renameDraft: null,
    addUrlsDraft: '',
    error: null,
  }),
  update: {
    ChangedRenameDraft: ($, { value }) => $.evolve({ renameDraft: value }),
    SubmittedRename: ($, { name }) => {
      if (!AsyncResult.isSuccess($.queries.collection) || $.queries.collection.value === null) {
        return $.model
      }
      const nextName = (name || $.model.renameDraft || '').trim().slice(0, 80)
      if (!nextName) {
        return $.evolve({ renameDraft: null, error: null })
      }
      return $.evolve({ error: null }).run(
        RenameCollection.make({ collectionId: $.queries.collection.value.id, name: nextName }).pipe(
          Command.match({
            onSuccess: () => Message.RenamedCollection(),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'The collection could not be renamed.'),
              }),
          }),
        ),
      )
    },
    RenamedCollection: ($) => $.evolve({ renameDraft: null }),
    ChangedAddUrlsDraft: ($, { value }) => $.evolve({ addUrlsDraft: value }),
    SubmittedAddWebsites: ($, { urls }) => {
      if (!AsyncResult.isSuccess($.queries.collection) || $.queries.collection.value === null) {
        return $.model
      }
      const websites = extractUrls(urls || $.model.addUrlsDraft)
      if (websites.length === 0) {
        return $.evolve({ error: 'No valid website URLs were found.' })
      }
      return $.evolve({ error: null }).run(
        AddWebsites.make({ collectionId: $.queries.collection.value.id, websites }).pipe(
          Command.match({
            onSuccess: () => Message.AddedWebsites(),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'The websites could not be added.'),
              }),
          }),
        ),
      )
    },
    AddedWebsites: ($) => $.evolve({ addUrlsDraft: '' }),
    ClickedDeleteCollection: ($) => {
      if (!AsyncResult.isSuccess($.queries.collection) || $.queries.collection.value === null) {
        return $.model
      }
      return $.evolve({ error: null }).run(
        DeleteCollection.make({ collectionId: $.queries.collection.value.id }).pipe(
          Command.match({
            onSuccess: () => Message.DeletedCollection(),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'The collection could not be deleted.'),
              }),
          }),
        ),
      )
    },
    DeletedCollection: ($) => $.run(Router.push(AppRoute, AppRoute.Home()).pipe(Command.asNoop)),
    ClickedRestoreSite: ($, { websiteId }) => {
      if (!AsyncResult.isSuccess($.queries.collection) || $.queries.collection.value === null) {
        return $.model
      }
      return $.evolve({ error: null }).run(
        RestoreSite.make({ collectionId: $.queries.collection.value.id, websiteId }).pipe(
          Command.match({
            onSuccess: () => Message.UpdatedSite(),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'That site could not be restored.'),
              }),
          }),
        ),
      )
    },
    ClickedRemoveSite: ($, { websiteId }) => {
      if (!AsyncResult.isSuccess($.queries.collection) || $.queries.collection.value === null) {
        return $.model
      }
      return $.evolve({ error: null }).run(
        RemoveSite.make({ collectionId: $.queries.collection.value.id, websiteId }).pipe(
          Command.match({
            onSuccess: () => Message.UpdatedSite(),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'That site could not be removed.'),
              }),
          }),
        ),
      )
    },
    UpdatedSite: ($) => $.model,
    FailedAction: ($, { message }) => $.evolve({ error: message }),
  },
  head: () => [
    Head.title('Collection · Site by Site'),
    HtmlHead.bodyClass('workspace-body'),
    HtmlHead.meta({ name: 'theme-color', content: '#ffffff' }),
  ],
  view: (h, model) => {
    const renaming = h.isRunning(RenameCollection)
    const adding = h.isRunning(AddWebsites)
    const deleting = h.isRunning(DeleteCollection)
    const working = renaming || adding || deleting
    const unavailableSites = AsyncResult.isSuccess(h.queries.ranking)
      ? h.queries.ranking.value.ranking.filter((site) => site.status === 'unavailable')
      : []

    return h.div.class('app-shell workspace-shell').children(
      h.main.class('workspace-main isolate').children(
        AsyncResult.matchWithError(h.queries.collection, {
          onInitial: () => LoadingPage(h),
          onError: (error) =>
            h.div
              .class('workspace-state')
              .children(
                h.h1('Collection could not be opened'),
                h.p.attr('role', 'alert').children(formatLibraryError(error)),
                h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
              ),
          onDefect: () => MissingCollection(h),
          onSuccess: ({ value: collection }) =>
            collection === null
              ? MissingCollection(h)
              : [
                  h.header.class('workspace-page-header').children(
                    h.nav
                      .class('workspace-context')
                      .attr('aria-label', 'Breadcrumb')
                      .children(h.a.attr('href', homeHref()).children('← Library')),
                    h.div.class('workspace-heading').children(
                      h.h1(collection.name),
                      h.div
                        .class('workspace-controls')
                        .attr('aria-label', 'Collection actions')
                        .children(
                          h.a
                            .class('workspace-control-secondary')
                            .attr('href', rankingHref(collection.id))
                            .children('Ranking'),
                          h.a.attr('href', compareHref(collection.id)).children('Compare'),
                        ),
                    ),
                  ),
                  model.error !== null &&
                    h.p.class('workspace-error').attr('role', 'alert').children(model.error),
                  h.div
                    .class('workspace-stats-container')
                    .children(
                      h.dl
                        .class('workspace-stats')
                        .children(
                          h.div(h.dt('Websites'), h.dd(String(collection.websiteCount))),
                          h.div(h.dt('Available'), h.dd(String(collection.availableCount))),
                          h.div(h.dt('Unavailable'), h.dd(String(collection.unavailableCount))),
                          h.div(h.dt('Comparisons'), h.dd(String(collection.comparisonCount))),
                        ),
                    ),
                  h.div.class('workspace-settings').children(
                    h.details.key('rename').children(
                      h.summary('Rename collection'),
                      h.form
                        .class('compact-form')
                        .on('submit', ({ fields }) =>
                          Message.SubmittedRename({ name: fields.name ?? '' }),
                        )
                        .children(
                          h.label
                            .class('sr-only')
                            .attr('for', 'collection-name')
                            .children('Collection name'),
                          h.input
                            .id('collection-name')
                            .attrs({ name: 'name', maxlength: '80', required: '' })
                            .value(model.renameDraft ?? collection.name)
                            .on('input', ({ value }) => Message.ChangedRenameDraft({ value })),
                          h.button
                            .class('workspace-control workspace-control-secondary')
                            .attr('type', 'submit')
                            .disabled(working)
                            .children(renaming ? 'Saving…' : 'Rename'),
                        ),
                    ),
                    h.details.key('add-websites').children(
                      h.summary('Add websites'),
                      h.form
                        .class('compact-form vertical-form')
                        .on('submit', ({ fields }) =>
                          Message.SubmittedAddWebsites({ urls: fields.urls ?? '' }),
                        )
                        .children(
                          h.label
                            .class('sr-only')
                            .attr('for', 'additional-urls')
                            .children('Website links'),
                          h.textarea
                            .id('additional-urls')
                            .attrs({ name: 'urls', required: '' })
                            .value(model.addUrlsDraft)
                            .on('input', ({ value }) => Message.ChangedAddUrlsDraft({ value })),
                          h.button
                            .class('workspace-control workspace-control-secondary')
                            .attr('type', 'submit')
                            .disabled(working)
                            .children(adding ? 'Saving…' : 'Add websites'),
                        ),
                    ),
                    collection.unavailableCount > 0 &&
                      h.details.key('unavailable-websites').children(
                        h.summary(`Unavailable websites (${collection.unavailableCount})`),
                        h.div.class('unavailable-list').children(
                          unavailableSites.map((site) => {
                            const restoring = h.isRunning(RestoreSite, { websiteId: site.id })
                            const removing = h.isRunning(RemoveSite, { websiteId: site.id })
                            const siteBusy = working || restoring || removing
                            return h.div
                              .key(site.id)
                              .class('unavailable-item')
                              .children(
                                h.span.class('unavailable-domain').children(site.domain),
                                h.div.class('unavailable-actions').children(
                                  h.button
                                    .class('workspace-control workspace-control-secondary')
                                    .attr('type', 'button')
                                    .disabled(siteBusy)
                                    .on('click', Message.ClickedRestoreSite({ websiteId: site.id }))
                                    .children(restoring ? 'Restoring…' : 'Restore'),
                                  h.button
                                    .class(
                                      'workspace-control workspace-control-secondary workspace-control-danger',
                                    )
                                    .attr('type', 'button')
                                    .disabled(siteBusy)
                                    .on('click', Message.ClickedRemoveSite({ websiteId: site.id }))
                                    .children(removing ? 'Removing…' : 'Remove'),
                                ),
                              )
                          }),
                        ),
                      ),
                    h.details.key('delete-collection').children(
                      h.summary('Delete collection'),
                      h.div.class('compact-form vertical-form settings-danger').children(
                        h.p(
                          `Remove “${collection.name}” along with its ${countLabel(collection.websiteCount, 'website')} and ${countLabel(collection.comparisonCount, 'comparison')} from this browser. This cannot be undone.`,
                        ),
                        h.button
                          .class(
                            'workspace-control workspace-control-secondary workspace-control-danger',
                          )
                          .attr('type', 'button')
                          .disabled(working)
                          .on('click', Message.ClickedDeleteCollection())
                          .children(deleting ? 'Deleting…' : 'Delete collection'),
                      ),
                    ),
                  ),
                ],
        }),
      ),
    )
  },
})
