import { always, eventually, next, type Formula } from '@antithesishq/bombadil'
import { actions, extract, registerCustomAction, weighted } from '@antithesishq/bombadil/browser'

import { updateElo } from '../../app/services/elo.ts'
import { click, deleteCollection, keys, press, ratings, sites, start } from './fixtures.ts'

export * from '@antithesishq/bombadil/browser/defaults/properties'

// Check again at dispatch time. A save can finish between collecting a snapshot
// and running this action, in which case a real shortcut would affect the next pair.
const duringSave = registerCustomAction('duringSave', async (document, _window, key: string) => {
  if (!document.querySelector('.comparison-choices button:disabled')) {
    return
  }
  const target = document.activeElement ?? document
  for (const type of ['keydown', 'keyup']) {
    target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  }
})

const stage = extract(({ document }) => {
  const main = document.querySelector('[data-comparison]')
  if (!main) {
    return null
  }
  const link = (side: string) =>
    main.querySelector<HTMLAnchorElement>(`.site-status-${side} a`)?.href ?? ''
  const frame = (side: string) =>
    main.querySelector<HTMLIFrameElement>(`.site-layer-${side} iframe`)?.src
  const left = link('left')
  const right = link('right')
  return {
    left,
    right,
    framesMatch: left === frame('left') && right === frame('right'),
    count: Number.parseInt(main.querySelector('.comparison-context-count')?.textContent ?? '', 10),
    busy: Boolean(main.querySelector('button:disabled')),
    controlsLocked: !main.querySelector('button:enabled'),
  }
})

const page = extract(({ document }) => ({
  home: Boolean(document.querySelector('.home-submit:enabled')),
  saved: Boolean(document.querySelector('.home-library-list a')),
  empty: Boolean(document.querySelector('.workspace-state-actions')),
  collection: Boolean(document.querySelector('.workspace-stats')),
  ranking: Boolean(document.querySelector('.ranking-table, .ranking-empty-state')),
  busy: Boolean(
    document.querySelector(
      '.settings-danger button:disabled, .table-action:disabled, .workspace-state-actions button:disabled',
    ),
  ),
  restore: Boolean(document.querySelector('button[aria-label^="Restore "]:enabled')),
  error: document.querySelector('[role=alert]')?.textContent ?? '',
}))

const action = extract(({ lastAction }) => {
  if (!lastAction || typeof lastAction === 'string') {
    return lastAction
  }
  if ('Custom' in lastAction) {
    return lastAction.Custom.name
  }
  return 'PressKey' in lastAction ? lastAction.PressKey.code : null
})

const interactions = actions(() => {
  const { home, empty, collection, ranking, restore } = page.current
  if (stage.current?.busy) {
    return ['ArrowLeft', 'ArrowRight', 'ArrowDown', 's', 'u', 'z', 'x'].map((key) =>
      duringSave(key),
    )
  }
  if (page.current.busy) {
    return []
  }
  if (home) {
    return [start(), 'Reload']
  }
  if (empty) {
    return [press(keys.undo), click('.workspace-state-actions a')]
  }
  if (collection) {
    return [click('a[href$="/compare"]'), click('a[href$="/ranking"]'), deleteCollection()]
  }
  if (ranking) {
    return [
      click('a[href$="/compare"]'),
      ...(restore ? [click('button[aria-label^="Restore "]:enabled')] : []),
    ]
  }
  if (!stage.current) {
    return []
  }
  return [...Object.values(keys).map(press), 'Reload', click('.comparison-context')]
})

// Keep recorded waits replayable when hydration or a write finishes faster.
export const explore = weighted([
  [10, interactions],
  [1, 'Wait'],
])

export const noLibraryErrors = always(() => !page.current.error)
// Each run starts with an empty browser, and only deletion takes us back home.
export const deletedCollectionsStayGone = always(() => !page.current.home || !page.current.saved)
export const reachesComparison = eventually(() => stage.current !== null).within(10, 'seconds')
export const staysResponsive = always(
  eventually(
    () =>
      !page.current.busy &&
      !stage.current?.busy &&
      (stage.current !== null ||
        page.current.empty ||
        page.current.collection ||
        page.current.ranking),
  ).within(5, 'seconds'),
)

export const distinctSites = always(() => {
  const pair = stage.current
  return !pair || (pair.left !== '' && pair.right !== '' && pair.left !== pair.right)
})

export const linksMatchFrames = always(() => stage.current?.framesMatch ?? true)
export const savingLocksAllControls = always(
  () => !stage.current?.busy || stage.current.controlsLocked,
)

type Pair = NonNullable<typeof stage.current>

// Wait out the IndexedDB write or hydration. Check the first settled screen
// before any subsequent action can mask a bad result.
function settled(check: (pair: Pair | null) => boolean): Formula | boolean {
  if (page.current.empty && !page.current.busy) {
    return check(null)
  }
  const pair = stage.current
  return pair && !pair.busy ? check(pair) : next(() => settled(check))
}

// A swap is visual only, so reload and undo may restore the opposite orientation.
function samePair(before: Pair, after: Pair | null) {
  return (
    after?.count === before.count &&
    ((after.left === before.left && after.right === before.right) ||
      (after.left === before.right && after.right === before.left))
  )
}

// Only the most recent vote, skip or exclusion is undoable.
function watchForUndo(before: Pair): Formula {
  return next(() => {
    const key = action.current
    if (key === 'Wait' || key === 'duringSave' || key === 'Reload' || key === keys.swap) {
      return watchForUndo(before)
    }
    return key !== keys.undo || settled((after) => samePair(before, after))
  })
}

export const comparisonTransitions = always(() => {
  const before = stage.current
  if (!before || before.busy) {
    return true
  }
  return next(() => {
    const key = action.current
    if (key === keys.swap) {
      return settled((after) => samePair(before, after) && after?.left === before.right)
    }
    if (key === 'Reload') {
      return settled((after) => samePair(before, after))
    }
    if (key === keys.left || key === keys.right || key === keys.skip) {
      return watchForUndo(before).and(() => settled((after) => after?.count === before.count + 1))
    }
    if (key === keys.unavailableLeft || key === keys.unavailableRight) {
      const excluded = key === keys.unavailableLeft ? before.left : before.right
      return watchForUndo(before).and(() =>
        settled(
          (after) =>
            !after ||
            (after.count === before.count && after.left !== excluded && after.right !== excluded),
        ),
      )
    }
    return true
  })
})

export const totalEloIsConserved = always(() => {
  const scores = ratings.current
  return (
    !scores ||
    (scores.length === sites.length &&
      new Set(scores.map((site) => site.url)).size === sites.length &&
      scores.reduce((total, site) => total + site.rating, 0) === 1000 * sites.length)
  )
})

type Scores = Record<string, { rating: number; comparisons: number }>
const initial = { rating: 1000, comparisons: 0 }

// Use the URLs visible when the choice is made, independently of how the app
// translates a swapped pair back to its stored orientation.
function scoreChoice(scores: Scores, pair: Pair, key: number): Scores {
  const [first, second] = key === keys.right ? [pair.right, pair.left] : [pair.left, pair.right]
  const a = scores[first] ?? initial
  const b = scores[second] ?? initial
  const result =
    key === keys.skip
      ? { winner: a.rating, loser: b.rating }
      : updateElo(a.rating, b.rating, a.comparisons, b.comparisons)
  return {
    ...scores,
    [first]: { rating: result.winner, comparisons: a.comparisons + 1 },
    [second]: { rating: result.loser, comparisons: b.comparisons + 1 },
  }
}

function trackScores(scores: Scores, undo: Scores | null): Formula {
  const before = stage.current
  return next(() => {
    const key = action.current
    if (key === 'deleteCollection') {
      return true
    }
    if (before && !before.busy && (key === keys.left || key === keys.right || key === keys.skip)) {
      return trackScores(scoreChoice(scores, before, key), scores)
    }
    if (key === keys.unavailableLeft || key === keys.unavailableRight) {
      return trackScores(scores, null)
    }
    if (key === keys.undo && undo) {
      return trackScores(undo, null)
    }
    if (page.current.ranking) {
      const rows = ratings.current
      if (!rows) {
        return Object.keys(scores).length === 0 && trackScores(scores, undo)
      }
      if (
        rows.some((row) => {
          const expected = scores[row.url] ?? initial
          return row.rating !== expected.rating || row.comparisons !== expected.comparisons
        })
      ) {
        return false
      }
    }
    return trackScores(scores, undo)
  })
}

export const rankingMatchesVisibleChoices = always(() =>
  action.current === 'start' ? trackScores({}, null) : true,
)
