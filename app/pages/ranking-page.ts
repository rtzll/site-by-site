import { Command, Head, UiSchema } from '@effect/ui'
import { Html, HtmlHead } from '@effect/ui/html'
import { Schema } from 'effect'

import { LoadingPage, MissingCollection } from '../components/shared.ts'
import {
  CollectionSummarySchema,
  LoadRanking,
  WebsiteRecordSchema,
} from '../data/library-service.ts'
import { collectionHref, compareHref, homeHref } from '../routes.ts'

const Message = UiSchema.TaggedEnum({
  LoadedRanking: {
    collection: Schema.NullOr(CollectionSummarySchema),
    ranking: Schema.Array(WebsiteRecordSchema),
  },
  FailedLoad: { message: Schema.String },
})

export const RankingPage = Html.component({
  name: 'RankingPage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    collection: Schema.NullOr(CollectionSummarySchema),
    ranking: Schema.Array(WebsiteRecordSchema),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      collection: null,
      ranking: [],
      error: null,
    }).run(
      LoadRanking.make({ collectionId: $.props.collectionId }).pipe(
        Command.match({
          onSuccess: ({ collection, ranking }) => Message.LoadedRanking({ collection, ranking }),
          onFailure: ({ message }) => Message.FailedLoad({ message }),
        }),
      ),
    ),
  update: {
    LoadedRanking: ($, { collection, ranking }) =>
      $.evolve({ loading: false, collection, ranking, error: null }),
    FailedLoad: ($, { message }) => $.evolve({ loading: false, error: message }),
  },
  head: () => [
    Head.title('Ranking · Site by Site'),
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
                    .children(
                      h.a.attr('href', homeHref()).children('Library'),
                      h.span.attr('aria-hidden', 'true').children('/'),
                      h.a
                        .attr('href', collectionHref(model.collection.id))
                        .children(model.collection.name),
                    ),
                  h.div.class('workspace-heading').children(
                    h.h1('Ranking'),
                    model.collection.comparisonCount > 0 &&
                      h.div
                        .class('workspace-controls')
                        .attr('aria-label', 'Ranking actions')
                        .children(
                          h.a.attr('href', compareHref(model.collection.id)).children('Compare'),
                        ),
                  ),
                ),
                model.collection.comparisonCount === 0
                  ? h.div
                      .class('workspace-state ranking-empty-state')
                      .children(
                        h.h2('No ranking yet'),
                        h.p(
                          'Your first choice will start turning this collection into a personal ranking.',
                        ),
                        h.a
                          .class('workspace-control')
                          .attr('href', compareHref(model.collection.id))
                          .children('Start comparing'),
                      )
                  : h.div.class('table-scroll').children(
                      h.div.class('table-inner').children(
                        h.table.class('ranking-table').children(
                          h.thead(
                            h.tr(
                              h.th
                                .class('numeric-heading')
                                .children(
                                  h.span.class('sr-only').children('Position'),
                                  h.span.attr('aria-hidden', 'true').children('#'),
                                ),
                              h.th('Website'),
                              h.th.class('numeric-heading').children('Score'),
                              h.th
                                .class('numeric-heading comparison-column')
                                .children('Comparisons'),
                              h.th(h.span.class('sr-only').children('Open')),
                            ),
                          ),
                          h.tbody.children(
                            model.ranking.map((website, index) =>
                              h.tr
                                .key(website.id)
                                .class(website.status === 'unavailable' && 'is-unavailable')
                                .children(
                                  h.td.class('rank-position').children(String(index + 1)),
                                  h.td(
                                    h.div
                                      .class('site-cell')
                                      .children(
                                        h.span
                                          .class('site-copy')
                                          .children(
                                            h.span
                                              .class('site-title')
                                              .children(website.title ?? website.domain),
                                            h.span
                                              .class('site-domain')
                                              .children(
                                                `${website.domain}${website.status === 'unavailable' ? ' · unavailable' : ''}`,
                                              ),
                                          ),
                                      ),
                                  ),
                                  h.td.class('numeric-cell').children(String(website.rating)),
                                  h.td
                                    .class('numeric-cell comparison-column')
                                    .children(String(website.comparisons)),
                                  h.td.class('open-cell').children(
                                    h.a
                                      .attrs({
                                        href: website.normalizedUrl,
                                        target: '_blank',
                                        rel: 'noreferrer',
                                      })
                                      .children('Open'),
                                  ),
                                ),
                            ),
                          ),
                        ),
                      ),
                    ),
              ],
      ),
    ),
})
