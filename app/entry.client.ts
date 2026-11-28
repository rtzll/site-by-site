import type { Renderer } from '@effect/ui'
import { BrowserRouter, HtmlHydrate } from '@effect/ui/html'
import { Effect, Layer } from 'effect'

import { LocalLibraryLive } from './data/library-service.ts'
import { App, appProps } from './root.ts'
import { AppRoute } from './routes.ts'

const appServices = Layer.mergeAll(BrowserRouter.layer({ routes: AppRoute }), LocalLibraryLive)

function parseHydrationState(raw: string): Renderer.State | undefined {
  try {
    return JSON.parse(raw) as Renderer.State
  } catch {
    return undefined
  }
}

const container = document.getElementById('app')
const rawState = document.getElementById('state')?.textContent
const state = rawState ? parseHydrationState(rawState) : undefined

if (container && state) {
  const program = Layer.launch(
    HtmlHydrate.hydrate(App, appProps, container, state).pipe(Layer.provide(appServices)),
  ).pipe(Effect.tapCause((cause) => Effect.logError('Failed to hydrate Site by Site', cause)))

  Effect.runFork(program)
}
