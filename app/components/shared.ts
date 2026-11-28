import type { Html } from '@effect/ui/html'

import { homeHref } from '../routes.ts'

export function countLabel(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`
}

export function clampPercent(percent: number): number {
  return Math.min(100, Math.max(0, percent))
}

export function LoadingPage<Message>(h: Html.H<Message>) {
  return h.div
    .class('workspace-state loading-page')
    .attr('aria-live', 'polite')
    .children(h.p('Opening your local library…'))
}

export function MissingCollection<Message>(h: Html.H<Message>) {
  return h.div
    .class('workspace-state')
    .children(
      h.h1('Collection not found'),
      h.p('It may have been created in another browser or cleared from this one.'),
      h.a.class('workspace-control').attr('href', homeHref()).children('Return home'),
    )
}
