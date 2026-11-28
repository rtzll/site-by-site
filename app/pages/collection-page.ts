import { Command, Head, UiSchema } from '@effect/ui'
import { Html, HtmlHead } from '@effect/ui/html'
import { Schema } from 'effect'

import { LoadingPage, MissingCollection } from '../components/shared.ts'
import {
  AddWebsites,
  CollectionSummarySchema,
  LoadCollection,
  RenameCollection,
} from '../data/library-service.ts'
import { compareHref, homeHref, rankingHref } from '../routes.ts'
import { extractUrls } from '../utils/urls.ts'

const PendingActionSchema = Schema.NullOr(Schema.Literals(['rename-collection', 'add-websites']))

const Message = UiSchema.TaggedEnum({
  LoadedCollection: { collection: Schema.NullOr(CollectionSummarySchema) },
  FailedLoad: { message: Schema.String },
  ChangedRenameDraft: { value: Schema.String },
  SubmittedRename: { name: Schema.String },
  RenamedCollection: { collection: Schema.NullOr(CollectionSummarySchema) },
  ChangedAddUrlsDraft: { value: Schema.String },
  SubmittedAddWebsites: { urls: Schema.String },
  AddedWebsites: { collection: Schema.NullOr(CollectionSummarySchema) },
  FailedAction: { message: Schema.String },
})

export const CollectionPage = Html.component({
  name: 'CollectionPage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    collection: Schema.NullOr(CollectionSummarySchema),
    working: Schema.Boolean,
    pendingAction: PendingActionSchema,
    error: Schema.NullOr(Schema.String),
    renameDraft: Schema.String,
    addUrlsDraft: Schema.String,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      collection: null,
      working: false,
      pendingAction: null,
      error: null,
      renameDraft: '',
      addUrlsDraft: '',
    }).run(
      LoadCollection.make({ collectionId: $.props.collectionId }).pipe(
        Command.match({
          onSuccess: (collection) => Message.LoadedCollection({ collection }),
          onFailure: ({ message }) => Message.FailedLoad({ message }),
        }),
      ),
    ),
  update: {
    LoadedCollection: ($, { collection }) =>
      $.evolve({
        loading: false,
        collection,
        renameDraft: collection?.name ?? '',
        error: null,
      }),
    FailedLoad: ($, { message }) => $.evolve({ loading: false, error: message }),
    ChangedRenameDraft: ($, { value }) => $.evolve({ renameDraft: value }),
    SubmittedRename: ($, { name }) => {
      if (!$.model.collection || $.model.working) {
        return $.model
      }
      const nextName = name || $.model.renameDraft
      return $.evolve({
        working: true,
        pendingAction: 'rename-collection' as const,
        error: null,
      }).run(
        RenameCollection.make({ collectionId: $.model.collection.id, name: nextName }).pipe(
          Command.match({
            onSuccess: (collection) => Message.RenamedCollection({ collection }),
            onFailure: ({ message }) => Message.FailedAction({ message }),
          }),
        ),
      )
    },
    RenamedCollection: ($, { collection }) =>
      $.evolve({
        working: false,
        pendingAction: null,
        collection,
        renameDraft: collection?.name ?? $.model.renameDraft,
      }),
    ChangedAddUrlsDraft: ($, { value }) => $.evolve({ addUrlsDraft: value }),
    SubmittedAddWebsites: ($, { urls }) => {
      if (!$.model.collection || $.model.working) {
        return $.model
      }
      const websites = extractUrls(urls || $.model.addUrlsDraft)
      if (websites.length === 0) {
        return $.evolve({ error: 'No valid website URLs were found.' })
      }
      return $.evolve({
        working: true,
        pendingAction: 'add-websites' as const,
        error: null,
      }).run(
        AddWebsites.make({ collectionId: $.model.collection.id, websites }).pipe(
          Command.match({
            onSuccess: (collection) => Message.AddedWebsites({ collection }),
            onFailure: ({ message }) => Message.FailedAction({ message }),
          }),
        ),
      )
    },
    AddedWebsites: ($, { collection }) =>
      $.evolve({
        working: false,
        pendingAction: null,
        collection,
        addUrlsDraft: '',
      }),
    FailedAction: ($, { message }) =>
      $.evolve({ working: false, pendingAction: null, error: message }),
  },
  head: () => [
    Head.title('Collection · Site by Site'),
    HtmlHead.bodyClass('workspace-body'),
    HtmlHead.meta({ name: 'theme-color', content: '#ffffff' }),
  ],
  view: (h, model) =>
    h.div.class('app-shell workspace-shell').children(
      h.main.class('workspace-main isolate').children(
        model.loading
          ? LoadingPage(h)
          : model.collection === null
            ? MissingCollection(h)
            : [
                h.header.class('workspace-page-header').children(
                  h.nav
                    .class('workspace-context')
                    .attr('aria-label', 'Breadcrumb')
                    .children(h.a.attr('href', homeHref()).children('← Library')),
                  h.div.class('workspace-heading').children(
                    h.h1(model.collection.name),
                    h.div
                      .class('workspace-controls')
                      .attr('aria-label', 'Collection actions')
                      .children(
                        h.a
                          .class('workspace-control-secondary')
                          .attr('href', rankingHref(model.collection.id))
                          .children('Ranking'),
                        h.a.attr('href', compareHref(model.collection.id)).children('Compare'),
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
                        h.div(h.dt('Websites'), h.dd(String(model.collection.websiteCount))),
                        h.div(h.dt('Available'), h.dd(String(model.collection.availableCount))),
                        h.div(h.dt('Unavailable'), h.dd(String(model.collection.unavailableCount))),
                        h.div(h.dt('Comparisons'), h.dd(String(model.collection.comparisonCount))),
                      ),
                  ),
                h.div.class('workspace-settings').children(
                  h.details(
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
                          .value(model.renameDraft)
                          .on('input', ({ value }) => Message.ChangedRenameDraft({ value })),
                        h.button
                          .class('workspace-control workspace-control-secondary')
                          .attr('type', 'submit')
                          .disabled(model.working)
                          .children(
                            model.pendingAction === 'rename-collection' ? 'Saving…' : 'Rename',
                          ),
                      ),
                  ),
                  h.details(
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
                          .disabled(model.working)
                          .children(
                            model.pendingAction === 'add-websites' ? 'Saving…' : 'Add websites',
                          ),
                      ),
                  ),
                ),
              ],
      ),
    ),
})
