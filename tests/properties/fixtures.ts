import { extract, registerCustomAction } from '@antithesishq/bombadil/browser'

export const sites = ['a', 'b', 'c', 'd']

export const keys = {
  left: 37,
  right: 39,
  skip: 40,
  swap: 83,
  unavailableLeft: 90,
  unavailableRight: 88,
  undo: 85,
}
export const press = (code: number) => ({ PressKey: { code } })

export const ratings = extract(({ document }) => {
  const table = document.querySelector('.ranking-table')
  return (
    table &&
    [...table.querySelectorAll('tbody tr')].map((row) => ({
      url: row.querySelector<HTMLAnchorElement>('a')!.href,
      rating: Number(row.querySelector('td.numeric-cell')!.textContent),
      comparisons: Number(row.querySelector('td.comparison-column')!.textContent),
      unavailable: row.classList.contains('is-unavailable'),
    }))
  )
})

export function importSites(document: Document, window: Window) {
  const links = document.querySelector<HTMLTextAreaElement>('#urls')!
  links.value = sites.map((id) => `${window.location.origin}/fixtures/${id}`).join('\n')
  links.dispatchEvent(new Event('input', { bubbles: true }))
  document.querySelector<HTMLButtonElement>('.home-submit')!.click()
}

export const start = registerCustomAction('start', async (document, window) => {
  importSites(document, window)
})

export const click = registerCustomAction('click', async (document, _window, selector: string) => {
  document.querySelector<HTMLElement>(selector)!.click()
})

export const deleteCollection = registerCustomAction('deleteCollection', async (document) => {
  const button = document.querySelector<HTMLButtonElement>('.settings-danger button')!
  button.closest('details')!.open = true
  button.click()
})
