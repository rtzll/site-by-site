import { Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Head, UiSchema } from 'effect/ui'
import { Html, HtmlFiles, HtmlHead } from 'effect/ui/html'

import { LoadingPage, MissingCollection } from '../components/shared.ts'
import { RankingQuery, RemoveSite, RestoreSite } from '../data/library-queries.ts'
import { WebsiteRecord, formatLibraryError } from '../domain/library.ts'
import { RankingExportFormat, formatRankingExport } from '../domain/ranking-export.ts'
import { collectionHref, compareHref, homeHref } from '../routes.ts'

const Message = UiSchema.TaggedEnum({
  ClickedExport: { format: RankingExportFormat },
  ClickedRestoreSite: { websiteId: Schema.String },
  ClickedRemoveSite: { websiteId: Schema.String },
  UpdatedSite: {},
  FailedAction: { message: Schema.String },
})

export const ExportRanking = Command.make(
  'ranking/Export',
  {
    args: {
      collectionName: Schema.String,
      ranking: Schema.Array(WebsiteRecord),
      format: RankingExportFormat,
    },
    group: ['format'],
  },
  ({ collectionName, format, ranking }) => {
    const exported = formatRankingExport(collectionName, ranking, format)
    return HtmlFiles.download(
      new File([exported.content], exported.filename, { type: exported.mimeType }),
    )
  },
)

export const RankingPage = Html.component({
  name: 'RankingPage',
  props: Schema.Struct({ collectionId: Schema.String }),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
  queries: {
    ranking: {
      query: RankingQuery,
      args: ({ props }) => ({ collectionId: props.collectionId }),
    },
  },
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedExport: ($, { format }) => {
      if (
        !AsyncResult.isSuccess($.queries.ranking) ||
        $.queries.ranking.value.collection === null
      ) {
        return $.model
      }
      const { collection, ranking } = $.queries.ranking.value
      return $.evolve({ error: null }).run(
        ExportRanking.make({
          collectionName: collection.name,
          ranking,
          format,
        }).pipe(Command.asNoop),
      )
    },
    ClickedRestoreSite: ($, { websiteId }) => {
      if (
        !AsyncResult.isSuccess($.queries.ranking) ||
        $.queries.ranking.value.collection === null
      ) {
        return $.model
      }
      return $.evolve({ error: null }).run(
        RestoreSite.make({
          collectionId: $.queries.ranking.value.collection.id,
          websiteId,
        }).pipe(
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
      if (
        !AsyncResult.isSuccess($.queries.ranking) ||
        $.queries.ranking.value.collection === null
      ) {
        return $.model
      }
      return $.evolve({ error: null }).run(
        RemoveSite.make({
          collectionId: $.queries.ranking.value.collection.id,
          websiteId,
        }).pipe(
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
    Head.title('Ranking · Site by Site'),
    HtmlHead.bodyClass('workspace-body'),
    HtmlHead.meta({ name: 'theme-color', content: '#ffffff' }),
  ],
  view: (h, model) =>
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
                            h.button
                              .class('workspace-control-secondary')
                              .attrs({ type: 'button', 'aria-label': 'Export ranking as Markdown' })
                              .disabled(h.isRunning(ExportRanking, { format: 'markdown' }))
                              .on('click', Message.ClickedExport({ format: 'markdown' }))
                              .children('Markdown'),
                            h.button
                              .class('workspace-control-secondary')
                              .attrs({ type: 'button', 'aria-label': 'Export ranking as CSV' })
                              .disabled(h.isRunning(ExportRanking, { format: 'csv' }))
                              .on('click', Message.ClickedExport({ format: 'csv' }))
                              .children('CSV'),
                            h.a.attr('href', compareHref(collection.id)).children('Compare'),
                          ),
                    ),
                  ),
                  model.error !== null &&
                    h.p.class('workspace-error').attr('role', 'alert').children(model.error),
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
                                h.th(h.span.class('sr-only').children('Actions')),
                              ),
                            ),
                            h.tbody.children(
                              ranking.map((website, index) => {
                                const restoring = h.isRunning(RestoreSite, {
                                  websiteId: website.id,
                                })
                                const removing = h.isRunning(RemoveSite, {
                                  websiteId: website.id,
                                })
                                const rowBusy = restoring || removing

                                return h.tr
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
                                      h.div.class('row-actions').children(
                                        website.status === 'unavailable' &&
                                          h.button
                                            .class('table-action')
                                            .attrs({
                                              type: 'button',
                                              'aria-label': `Restore ${website.domain}`,
                                            })
                                            .disabled(rowBusy)
                                            .on(
                                              'click',
                                              Message.ClickedRestoreSite({
                                                websiteId: website.id,
                                              }),
                                            )
                                            .children(restoring ? 'Restoring…' : 'Restore'),
                                        website.status === 'unavailable' &&
                                          h.button
                                            .class('table-action table-action-danger')
                                            .attrs({
                                              type: 'button',
                                              'aria-label': `Remove ${website.domain}`,
                                            })
                                            .disabled(rowBusy)
                                            .on(
                                              'click',
                                              Message.ClickedRemoveSite({
                                                websiteId: website.id,
                                              }),
                                            )
                                            .children(removing ? 'Removing…' : 'Remove'),
                                        h.a
                                          .attrs({
                                            href: website.normalizedUrl,
                                            target: '_blank',
                                            rel: 'noreferrer',
                                          })
                                          .children('Open'),
                                      ),
                                    ),
                                  )
                              }),
                            ),
                          ),
                        ),
                      ),
                ],
        }),
      ),
    ),
})
