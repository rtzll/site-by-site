import { always, eventually, next } from '@antithesishq/bombadil'
import { actions, extract, registerCustomAction, weighted } from '@antithesishq/bombadil/browser'

import { click, deleteCollection, keys, press, ratings, start } from './fixtures.ts'

export * from '@antithesishq/bombadil/browser/defaults/properties'

// Keep the exact file produced by Export backup in the test tab for later imports.
async function exportFile(document: Document) {
  const create = URL.createObjectURL
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const file = await new Promise<Blob>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No backup downloaded')), 3000)
      URL.createObjectURL = (blob) => {
        if (blob instanceof Blob && blob.type === 'application/json') {
          resolve(blob)
        }
        return create.call(URL, blob)
      }
      document.querySelector<HTMLButtonElement>('.home-backup-controls button')!.click()
    })
    return await file.text()
  } finally {
    URL.createObjectURL = create
    clearTimeout(timer)
  }
}

const save = registerCustomAction('save', async (document, window) => {
  window.sessionStorage.setItem('backup', await exportFile(document))
})

const restore = registerCustomAction('restore', async (document, window) => {
  const input = document.querySelector<HTMLInputElement>('input[name="backup"]')!
  const transfer = new DataTransfer()
  transfer.items.add(
    new File([window.sessionStorage.getItem('backup')!], 'backup.json', {
      type: 'application/json',
    }),
  )
  input.files = transfer.files
  window.sessionStorage.setItem('roundTrip', 'pending')
  input.dispatchEvent(new Event('change', { bubbles: true }))
})

// A fresh export has a new timestamp. All records must otherwise match.
function records(text: string) {
  const { exportedAt: _exportedAt, ...data } = JSON.parse(text)
  return JSON.stringify(data)
}

const verify = registerCustomAction('verify', async (document, window) => {
  const expected = records(window.sessionStorage.getItem('backup')!)
  const actual = records(await exportFile(document))
  window.sessionStorage.setItem('roundTrip', String(actual === expected))
})

const remove = registerCustomAction('remove', async (document) => {
  document.querySelector<HTMLButtonElement>('.table-action-danger')!.click()
})

const page = extract(({ document, window, lastAction }) => ({
  home: Boolean(document.querySelector('.home-submit:enabled')),
  saved: Boolean(document.querySelector('.home-library-list a')),
  backup: Boolean(window.sessionStorage.getItem('backup')),
  confirming: Boolean(document.querySelector('.home-backup-confirmation')),
  restored: Boolean(document.querySelector('.home-backup-message[role=status]')),
  roundTrip: window.sessionStorage.getItem('roundTrip'),
  collection: Boolean(document.querySelector('.workspace-stats')),
  compare: Boolean(document.querySelector('[data-comparison]')),
  empty: Boolean(document.querySelector('.workspace-state-actions')),
  ranking: Boolean(document.querySelector('.ranking-table, .ranking-empty-state')),
  busy: Boolean(
    document.querySelector(
      '.table-action:disabled, .settings-danger button:disabled, [data-comparison] button:disabled, .home-backup-confirmation button:disabled, input[name="backup"]:disabled',
    ),
  ),
  error: document.querySelector('[role=alert]')?.textContent ?? '',
  action:
    lastAction && typeof lastAction === 'object' && 'Custom' in lastAction
      ? lastAction.Custom.name
      : null,
}))

const interactions = actions(() => {
  const view = page.current
  if (view.busy) {
    return []
  }
  if (view.confirming) {
    return [click('.home-backup-confirmation button:last-child')]
  }
  if (view.restored) {
    return view.saved ? [verify()] : []
  }
  if (view.roundTrip === 'pending') {
    return []
  }
  if (view.home) {
    if (!view.saved) {
      return view.backup ? [restore(), start()] : [start()]
    }
    if (!view.backup) {
      return [save()]
    }
    if (!view.roundTrip) {
      return [restore()]
    }
    return [save(), restore(), click('.home-library-list a')]
  }
  if (view.compare) {
    return [
      ...[keys.left, keys.right, keys.skip, keys.unavailableLeft, keys.unavailableRight].map(press),
      click('.comparison-context'),
    ]
  }
  if (view.empty) {
    return [click('.workspace-state-actions a')]
  }
  if (view.collection) {
    if (!view.backup) {
      return [click('a[href="/"]')]
    }
    return [
      click('a[href="/"]'),
      click('a[href$="/ranking"]'),
      click('a[href$="/compare"]'),
      deleteCollection(),
    ]
  }
  if (view.ranking) {
    return [
      click('a[href="/"]'),
      click('a[href$="/compare"]'),
      ...(ratings.current?.some((row) => row.unavailable)
        ? [remove(), click('.table-action:not(.table-action-danger)')]
        : []),
    ]
  }
  return []
})

export const explore = weighted([
  [10, interactions],
  [1, 'Wait'],
])
export const noLibraryErrors = always(() => !page.current.error)
export const reachesRestore = eventually(() => page.current.roundTrip === 'true').within(
  15,
  'seconds',
)
export const backupRestoresAllRecords = always(() => page.current.roundTrip !== 'false')
export const restoreCompletes = always(
  () =>
    page.current.roundTrip !== 'pending' ||
    eventually(() => page.current.roundTrip === 'true').within(5, 'seconds'),
)
export const ratingsBalance = always(() => {
  const rows = ratings.current
  return !rows || rows.reduce((total, row) => total + row.rating, 0) === 1000 * rows.length
})

type Rows = NonNullable<typeof ratings.current>
function totalComparisons(rows: Rows) {
  return rows.reduce((total, row) => total + row.comparisons, 0)
}

export const removalDropsOnlyItsTarget = always(() => {
  const before = ratings.current
  const target = before?.find((row) => row.unavailable)
  if (!before || !target || page.current.busy) {
    return true
  }
  // Every vote or skip appears in both participants' counts.
  const remaining = totalComparisons(before) - 2 * target.comparisons
  const survivors = before.filter((row) => row !== target)
  return next(
    () =>
      page.current.action !== 'remove' ||
      eventually(() => {
        if (!page.current.ranking || page.current.busy) {
          return false
        }
        const after = ratings.current
        // The UI replaces the entire table with an empty state after the last vote is removed.
        if (!after) {
          return remaining === 0
        }
        return (
          after.length === survivors.length &&
          totalComparisons(after) === remaining &&
          survivors.every((site) =>
            after.some((row) => row.url === site.url && row.unavailable === site.unavailable),
          )
        )
      }).within(3, 'seconds'),
  )
})
