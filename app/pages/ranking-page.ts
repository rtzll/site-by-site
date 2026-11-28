import { Head } from '@effect/ui'
import { Html, HtmlHead } from '@effect/ui/html'
import { Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'

import { LoadingPage, MissingCollection } from '../components/shared.ts'
import { RankingQuery } from '../data/library-queries.ts'
import { formatLibraryError } from '../domain/library.ts'
import { collectionHref, compareHref, homeHref } from '../routes.ts'

export const RankingPage = Html.component({
  name: 'RankingPage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
  restore: false,
  queries: {
    ranking: {
      query: RankingQuery,
      args: ({ props }) => ({ collectionId: props.collectionId }),
    },
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [
    Head.title('Ranking · Site by Site'),
    HtmlHead.bodyClass('workspace-body'),
    HtmlHead.meta({ name: 'theme-color', content: '#ffffff' }),
  ],
  view: (h) =>
    h.div.class('app-shell workspace-shell').children(
      h.main.class('workspace-main isolate').children(
        AsyncResult.matchWithError(h.queries.ranking, {
          onInitial: () => LoadingPage(h),
          onError: (error) =>
            h.div
              .class('workspace-state')
              .children(
                h.h1('Ranking could not be opened'),
                h.p.attr('role', 'alert').children(formatLibraryError(error)),
                h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
              ),
          onDefect: () => MissingCollection(h),
          onSuccess: ({ value: { collection, ranking } }) =>
            collection === null
              ? MissingCollection(h)
              : [
                  h.header.class('workspace-page-header').children(
                    h.nav
                      .class('workspace-context')
                      .attr('aria-label', 'Breadcrumb')
                      .children(
                        h.a.attr('href', homeHref()).children('Library'),
                        h.span.attr('aria-hidden', 'true').children('/'),
                        h.a.attr('href', collectionHref(collection.id)).children(collection.name),
                      ),
                    h.div.class('workspace-heading').children(
                      h.h1('Ranking'),
                      collection.comparisonCount > 0 &&
                        h.div
                          .class('workspace-controls')
                          .attr('aria-label', 'Ranking actions')
                          .children(
                            h.a.attr('href', compareHref(collection.id)).children('Compare'),
                          ),
                    ),
                  ),
                  collection.comparisonCount === 0
                    ? h.div
                        .class('workspace-state ranking-empty-state')
                        .children(
                          h.h2('No ranking yet'),
                          h.p(
                            'Your first choice will start turning this collection into a personal ranking.',
                          ),
                          h.a
                            .class('workspace-control')
                            .attr('href', compareHref(collection.id))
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
                              ranking.map((website, index) =>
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
        }),
      ),
    ),
})
