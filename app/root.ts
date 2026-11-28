import { Command, Component, Head, Router, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlHead } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'

import { LibrarySync, SyncCrossTabLibrary } from './data/library-queries.ts'
import { CollectionPage } from './pages/collection-page.ts'
import { ComparePage } from './pages/compare-page.ts'
import { HomePage } from './pages/home-page.ts'
import { RankingPage } from './pages/ranking-page.ts'
import { AppRoute, homeHref } from './routes.ts'

const Message = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ReceivedCrossTabSync: {},
})

export const appProps = Effect.map(Router.currentRoute(AppRoute), (route) => ({ route }))

const prefetchRoutes = Router.prefetch(AppRoute, {
  Home: () => [Router.page(HomePage, {})],
  Collection: ({ params }) => [Router.page(CollectionPage, { collectionId: params.collectionId })],
  Compare: ({ params }) => [Router.page(ComparePage, { collectionId: params.collectionId })],
  Ranking: ({ params }) => [Router.page(RankingPage, { collectionId: params.collectionId })],
  NotFound: () => [],
})

const crossTabSync = Subscription.make(
  'library/CrossTabSync',
  Stream.unwrap(
    Effect.gen(function* () {
      const sync = yield* LibrarySync
      return sync.changes
    }),
  ).pipe(Stream.as(Message.ReceivedCrossTabSync())),
)

export const App = Html.component({
  name: 'App',
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: Message,
}).make({
  init: ({ props }) => ({ route: props.route }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    ReceivedCrossTabSync: ($) =>
      $.run(Command.map(SyncCrossTabLibrary.make(), () => Component.noop)),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })),
    prefetchRoutes,
    crossTabSync,
  ],
  head: ({ model: { route } }) => [
    HtmlHead.lang('en'),
    ...(route._tag === 'NotFound'
      ? [
          Head.title('Site by Site'),
          HtmlHead.bodyClass('workspace-body'),
          HtmlHead.meta({ name: 'theme-color', content: '#ffffff' }),
        ]
      : []),
  ],
  view: (h, { route }) =>
    AppRoute.match(route, {
      Home: () => HomePage(h, { props: {} }),
      Collection: ({ params }) =>
        CollectionPage(h, {
          key: params.collectionId,
          props: { collectionId: params.collectionId },
        }),
      Compare: ({ params }) =>
        ComparePage(h, {
          key: params.collectionId,
          props: { collectionId: params.collectionId },
        }),
      Ranking: ({ params }) =>
        RankingPage(h, {
          key: params.collectionId,
          props: { collectionId: params.collectionId },
        }),
      NotFound: () =>
        h.div
          .class('app-shell workspace-shell')
          .children(
            h.main
              .class('workspace-main isolate')
              .children(
                h.div
                  .class('workspace-state')
                  .children(
                    h.h1('Page not found'),
                    h.p('The page you requested does not exist.'),
                    h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
                  ),
              ),
          ),
    }),
})
