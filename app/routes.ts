import { Route } from '@effect/ui'
import { Schema } from 'effect'

export const AppRoute = Route.union(
  {
    Home: Route.make('/'),
    Collection: Route.make('/collections/:collectionId', {
      params: { collectionId: Schema.String },
    }),
    Compare: Route.make('/collections/:collectionId/compare', {
      params: { collectionId: Schema.String },
    }),
    Ranking: Route.make('/collections/:collectionId/ranking', {
      params: { collectionId: Schema.String },
    }),
    NotFound: Route.make('/*'),
  },
  Route.redirect('/index.html', () => ({ _tag: 'Home', params: {}, search: {} })),
)

export function homeHref(): string {
  return AppRoute.print(AppRoute.Home())
}

export function collectionHref(collectionId: string): string {
  return AppRoute.print(AppRoute.Collection({ params: { collectionId } }))
}

export function compareHref(collectionId: string): string {
  return AppRoute.print(AppRoute.Compare({ params: { collectionId } }))
}

export function rankingHref(collectionId: string): string {
  return AppRoute.print(AppRoute.Ranking({ params: { collectionId } }))
}
