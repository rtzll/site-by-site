import { always, eventually, next } from '@antithesishq/bombadil'
import { actions, extract, registerCustomAction, weighted } from '@antithesishq/bombadil/browser'

import type { LocalLibraryExport } from '../../app/domain/library.ts'
import { click, deleteCollection, importSites, keys, press, ratings, start } from './fixtures.ts'

export * from '@antithesishq/bombadil/browser/defaults/properties'

// Keep the exact file produced by Export backup in the test tab for later imports.
async function exportFile(document: Document) {
  const original = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')!
  const create = URL.createObjectURL.bind(URL)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const file = await new Promise<Blob>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No backup downloaded')), 3000)
      URL.createObjectURL = (blob) => {
        if (blob instanceof Blob && blob.type === 'application/json') {
          resolve(blob)
        }
        return create(blob)
      }
      document.querySelector<HTMLButtonElement>('.home-backup-controls button')!.click()
    })
    return await file.text()
  } finally {
    Object.defineProperty(URL, 'createObjectURL', original)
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

// All collections share fixture URLs and can have the same name. Identify them by ID.
function recordsFor(library: LocalLibraryExport, ids: string[]) {
  return {
    collections: library.collections.filter((c) => ids.includes(c.id)),
    websites: library.websites.filter((site) => ids.includes(site.collectionId)),
    comparisons: library.comparisons.filter((vote) => ids.includes(vote.collectionId)),
  }
}

// Record list positions in the trace so replay can use newly generated IDs.
const visit = registerCustomAction('visit', async (document, window, index: number | 'new') => {
  const links = document.querySelectorAll<HTMLAnchorElement>('.home-library-list a')
  const link = index === 'new' ? null : links[index]!
  const id = link?.pathname.split('/').at(-1)
  const before: LocalLibraryExport = JSON.parse(await exportFile(document))
  const others = before.collections.map((c) => c.id).filter((other) => other !== id)
  if (others.length) {
    window.sessionStorage.setItem('untouched', JSON.stringify(recordsFor(before, others)))
  }
  if (link) {
    link.click()
  } else {
    importSites(document, window)
  }
})

const checkOthers = registerCustomAction('checkOthers', async (document, window) => {
  const expected = window.sessionStorage.getItem('untouched')!
  const before: Pick<LocalLibraryExport, 'collections'> = JSON.parse(expected)
  const after: LocalLibraryExport = JSON.parse(await exportFile(document))
  const ids = before.collections.map((c) => c.id)
  const listed = ids.every((id) =>
    document.querySelector(`.home-library-list a[href="/collections/${id}"]`),
  )
  const unchanged = JSON.stringify(recordsFor(after, ids)) === expected
  window.sessionStorage.setItem('isolated', String(listed && unchanged))
  window.sessionStorage.removeItem('untouched')
})

const edit = registerCustomAction('edit', async (document, window, field: string) => {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(field)!
  input.closest('details')!.open = true
  input.value =
    field === '#collection-name'
      ? input.value === 'References'
        ? 'Shortlist'
        : 'References'
      : `${window.location.origin}/fixtures/e`
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.form!.requestSubmit()
})

const page = extract(({ document, window, lastAction }) => ({
  home: Boolean(document.querySelector('.home-submit:enabled')),
  count: document.querySelectorAll('.home-library-list a').length,
  checking: Boolean(window.sessionStorage.getItem('untouched')),
  isolated: window.sessionStorage.getItem('isolated'),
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
      '.table-action:disabled, .workspace-settings button:disabled, [data-comparison] button:disabled, .home-backup-confirmation button:disabled, input[name="backup"]:disabled',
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
    return view.count ? [verify()] : []
  }
  if (view.roundTrip === 'pending') {
    return []
  }
  if (view.home) {
    if (view.checking) {
      return view.count ? [checkOthers()] : []
    }
    if (!view.count) {
      return view.backup ? [restore(), start()] : [start()]
    }
    if (!view.backup) {
      return [save()]
    }
    if (!view.roundTrip) {
      return [restore()]
    }
    if (!view.isolated) {
      return [visit('new')]
    }
    return [
      save(),
      restore(),
      ...Array.from({ length: view.count }, (_, index) => visit(index)),
      ...(view.count < 3 ? [visit('new')] : []),
    ]
  }
  if (view.compare) {
    return [
      ...[
        keys.left,
        keys.right,
        keys.skip,
        keys.unavailableLeft,
        keys.unavailableRight,
        keys.undo,
      ].map(press),
      click('.comparison-context'),
    ]
  }
  if (view.empty) {
    return [click('.workspace-state-actions a')]
  }
  if (view.collection) {
    if (!view.isolated) {
      return [click('a[href="/"]')]
    }
    return [
      click('a[href="/"]'),
      click('a[href$="/ranking"]'),
      click('a[href$="/compare"]'),
      edit('#collection-name'),
      edit('#additional-urls'),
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
export const reachesMultipleCollections = eventually(
  () => page.current.home && page.current.count >= 2 && page.current.isolated === 'true',
).within(15, 'seconds')
export const otherCollectionsStayIntact = always(
  () =>
    page.current.isolated !== 'false' &&
    (!page.current.home ||
      !page.current.checking ||
      eventually(() => !page.current.checking).within(3, 'seconds')),
)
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
