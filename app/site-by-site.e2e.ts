import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import * as net from 'node:net'
import { join } from 'node:path'

import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

let serverProcess: ChildProcess | undefined
let baseUrl = ''
let browser: Browser

async function findOpenPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not determine open port')))
        return
      }
      const { port } = address
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  const probe = async (): Promise<void> => {
    try {
      const response = await fetch(url)
      if (response.ok) {
        return
      }
    } catch {
      // Server is still starting.
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for built Worker at ${url}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
    return probe()
  }
  return probe()
}

async function withPage(run: (page: Page) => Promise<void>) {
  const context: BrowserContext = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  try {
    await run(page)
  } finally {
    await context.close()
  }
}

// All library writes touch collections. A read transaction there blocks them.
// Keep one request outstanding until the test releases it, without a timing guess.
function holdLibraryWrites(page: Page) {
  return page.evaluateHandle(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('site-by-site')
      request.addEventListener('success', () => resolve(request.result))
      request.addEventListener('error', () => reject(request.error))
    })
    const store = database.transaction('collections').objectStore('collections')
    let holding = true
    const read = () => {
      if (holding) {
        store.count().addEventListener('success', read)
      }
    }
    read()
    database.close()
    return () => {
      holding = false
    }
  })
}

async function openComparisonTabs(first: Page) {
  const context = first.context()
  await context.route('https://*.test/**', (route) => route.fulfill({ body: 'Fixture' }))
  await first.goto(baseUrl)
  await first.locator('.home-submit:enabled').waitFor()
  await first.getByLabel('Links').fill('https://tab-one.test\nhttps://tab-two.test')
  await first.getByRole('button', { name: 'Start comparing' }).click()
  await first.locator('.comparison-context-count').getByText('0 comparisons').waitFor()
  const second = await context.newPage()
  await second.goto(first.url())
  await second.locator('.comparison-context-count').getByText('0 comparisons').waitFor()
  return second
}

// Both tabs submit against the same snapshot. Queue the first transaction
// before the second so each commit order can be tested deliberately.
async function queueComparisonActions(
  first: Page,
  firstKey: string,
  second: Page,
  secondKey: string,
) {
  const release = await holdLibraryWrites(first)
  try {
    await first.keyboard.press(firstKey)
    await first.locator('.comparison-choices button:disabled').first().waitFor()
    await second.keyboard.press(secondKey)
    await second.locator('.comparison-choices button:disabled').first().waitFor()
  } finally {
    await release.evaluate((resume) => resume())
  }
}

async function queueClicks(first: Locator, second: Locator) {
  await Promise.all([first.waitFor(), second.waitFor()])
  const release = await holdLibraryWrites(first.page())
  try {
    await first.click()
    await expect.poll(() => first.isDisabled()).toBe(true)
    await second.click()
    await expect.poll(() => second.isDisabled()).toBe(true)
  } finally {
    await release.evaluate((resume) => resume())
  }
}

async function expectComparisonCount(tab: Page, count: number) {
  const label = count === 1 ? '1 comparison' : `${count} comparisons`
  await tab
    .locator('.comparison-context-count')
    .getByText(label, { exact: true })
    .waitFor({ timeout: 5000 })
  await tab.locator('.comparison-choices button:enabled').first().waitFor()
}

describe('saved collection navigation (e2e)', () => {
  beforeAll(async () => {
    const buildEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' }
    delete buildEnv.TEST
    delete buildEnv.VITEST
    delete buildEnv.VITEST_POOL_ID
    delete buildEnv.VITEST_WORKER_ID
    execFileSync('vp', ['build'], {
      cwd: process.cwd(),
      env: buildEnv,
      stdio: 'pipe',
    })
    const port = await findOpenPort()
    baseUrl = `http://127.0.0.1:${port}`
    serverProcess = spawn(
      join(process.cwd(), 'node_modules/.bin/wrangler'),
      [
        'dev',
        '--local',
        '--config',
        'build/server/wrangler.json',
        '--ip',
        '127.0.0.1',
        '--port',
        String(port),
        '--show-interactive-dev-session=false',
      ],
      {
        cwd: process.cwd(),
        stdio: 'pipe',
      },
    )
    await waitForServer(baseUrl)
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser?.close()
    if (serverProcess && !serverProcess.killed) {
      serverProcess.kill('SIGTERM')
    }
  })

  it('serves built assets, redirects /index.html, and hydrates direct collection routes through the built Worker', async () => {
    const indexRedirect = await fetch(`${baseUrl}/index.html`, { redirect: 'manual' })
    expect(indexRedirect.status).toBe(301)
    expect(indexRedirect.headers.get('location')).toBe(`${baseUrl}/`)

    await withPage(async (page) => {
      const pageErrors: string[] = []
      const assetStatuses = new Map<string, number>()
      page.on('pageerror', (error) => pageErrors.push(error.message))
      page.on('response', (response) => {
        const url = new URL(response.url())
        if (url.origin === baseUrl && url.pathname.startsWith('/assets/')) {
          assetStatuses.set(url.pathname, response.status())
        }
      })

      const homeResponse = await page.goto(`${baseUrl}/`)
      expect(homeResponse?.status()).toBe(200)
      await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>('.home-submit')
        return button?.disabled === false
      })
      expect([...assetStatuses.keys()].some((pathname) => pathname.endsWith('.js'))).toBe(true)
      expect([...assetStatuses.keys()].some((pathname) => pathname.endsWith('.css'))).toBe(true)
      expect([...assetStatuses.values()].every((status) => status === 200)).toBe(true)
      expect(pageErrors).toEqual([])
    })

    await withPage(async (page) => {
      const pageErrors: string[] = []
      const assetStatuses = new Map<string, number>()
      page.on('pageerror', (error) => pageErrors.push(error.message))
      page.on('response', (response) => {
        const url = new URL(response.url())
        if (url.origin === baseUrl && url.pathname.startsWith('/assets/')) {
          assetStatuses.set(url.pathname, response.status())
        }
      })

      const collectionResponse = await page.goto(`${baseUrl}/collections/direct-visit-smoke`)
      expect(collectionResponse?.status()).toBe(200)
      await page.getByRole('heading', { name: 'Collection not found' }).waitFor()
      await page.getByRole('link', { name: 'Return home' }).click()
      await page.waitForURL(`${baseUrl}/`)
      await page.getByRole('heading', { name: 'Compare websites side by side.' }).waitFor()
      expect([...assetStatuses.keys()].some((pathname) => pathname.endsWith('.js'))).toBe(true)
      expect([...assetStatuses.keys()].some((pathname) => pathname.endsWith('.css'))).toBe(true)
      expect([...assetStatuses.values()].every((status) => status === 200)).toBe(true)
      expect(pageErrors).toEqual([])
    })
  })

  it('preserves the complete local comparison flow and responsive UI contract', async () => {
    await withPage(async (page) => {
      await page.goto(`${baseUrl}/`)
      expect(
        await page.locator('body').evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(255, 255, 255)')
      expect(
        await page.locator('html').evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(255, 255, 255)')
      expect(await page.locator('meta[name="theme-color"]').getAttribute('content')).toBe('#ffffff')
      expect(
        await page.locator('body').evaluate((element) => getComputedStyle(element).colorScheme),
      ).toBe('light')
      expect(await page.locator('.app-header').count()).toBe(0)

      const startButton = page.getByRole('button', { name: 'Start comparing' })
      await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>('.home-submit')
        return button?.disabled === false
      })
      expect(
        await page
          .locator('.home-submit')
          .evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(23, 23, 23)')
      expect(
        await page
          .locator('.home-submit')
          .evaluate((element) => getComputedStyle(element).boxShadow),
      ).toBe('none')
      expect(
        await page
          .locator('.home-preview')
          .evaluate((element) => element.getBoundingClientRect().height),
      ).toBe(224)

      await page.getByLabel('Links').fill('https://example.com\nhttps://example.org')
      await startButton.click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)

      await page.goto(`${baseUrl}/`)
      const collectionLink = page.getByRole('link', { name: 'Untitled collection' })
      await collectionLink.click()
      await page.getByRole('heading', { name: 'Untitled collection' }).waitFor()
      expect(await page.locator('.app-header, .header-menu').count()).toBe(0)

      const collectionBreadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' })
      const libraryLink = collectionBreadcrumb.getByRole('link', { name: /Library/ })
      expect(await libraryLink.getAttribute('href')).toBe('/')

      const collectionRankingLink = page.getByRole('link', { name: 'Ranking' })
      expect(await collectionRankingLink.getAttribute('href')).toMatch(/\/ranking$/)
      expect(
        await collectionRankingLink.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
      ).toBe('rgb(255, 255, 255)')
      expect(
        await page
          .locator('.workspace-controls')
          .evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgba(0, 0, 0, 0)')
      expect(
        await page
          .getByRole('link', { name: 'Compare' })
          .evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(23, 23, 23)')
      expect(await page.getByRole('button', { name: 'Download backup' }).count()).toBe(0)

      const pageText = await page.locator('body').innerText()
      expect(pageText).toMatch(/Untitled collection/)
      expect(pageText).not.toMatch(/Collection not found/)

      const collectionUrl = page.url()
      const collectionPath = new URL(collectionUrl).pathname
      const rankingPath = `${collectionPath}/ranking`
      const desktopMainWidth = await page
        .locator('.workspace-main')
        .evaluate((element) => element.getBoundingClientRect().width)
      const desktopPageHeaderWidth = await page
        .locator('.workspace-page-header')
        .evaluate((element) => element.getBoundingClientRect().width)
      expect(desktopMainWidth).toBeLessThanOrEqual(608)
      expect(desktopPageHeaderWidth).toBe(desktopMainWidth)
      expect(
        await page
          .locator('.workspace-stats dt')
          .first()
          .evaluate((element) => getComputedStyle(element).color),
      ).toBe('rgb(102, 102, 102)')
      expect(
        await page
          .locator('.workspace-stats dd')
          .first()
          .evaluate((element) => getComputedStyle(element).color),
      ).toBe('rgb(23, 23, 23)')
      expect(
        await page
          .locator('.workspace-stats dd')
          .first()
          .evaluate((element) => getComputedStyle(element).fontWeight),
      ).toBe('500')
      expect(
        await page
          .locator('.workspace-stats dd')
          .first()
          .evaluate((element) => getComputedStyle(element).fontVariantNumeric),
      ).toBe('tabular-nums')

      await page.locator('.workspace-settings details:first-child summary').click()
      const renameButton = page.getByRole('button', { name: 'Rename' })
      await renameButton.focus()
      expect(await renameButton.evaluate((element) => getComputedStyle(element).outlineColor)).toBe(
        'rgb(23, 23, 23)',
      )

      const compareLink = page.getByRole('link', { name: 'Compare' })
      await compareLink.click()
      await page.locator('[data-comparison]').waitFor()
      const comparisonUrl = page.url()
      expect(
        await page.locator('body').evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(17, 17, 17)')
      expect(
        await page.locator('body').evaluate((element) => getComputedStyle(element).colorScheme),
      ).toBe('dark')
      expect(await page.locator('body').innerText()).not.toMatch(/Two available sites are needed/)

      await Promise.all(
        (
          [
            ['Left', 'ArrowLeft', '←'],
            ['Swap', 's', 'S'],
            ['Skip', 'ArrowDown', '↓'],
            ['Right', 'ArrowRight', '→'],
          ] as const
        ).map(async ([name, shortcut, keycap]) => {
          const control = page.getByRole('button', { name, exact: true })
          expect(await control.getAttribute('aria-keyshortcuts')).toBe(shortcut)
          expect(await control.locator('kbd').innerText()).toBe(keycap)
          expect(await control.locator('kbd').getAttribute('aria-hidden')).toBe('true')
        }),
      )
      expect(await page.locator('.site-status-left button').getAttribute('aria-keyshortcuts')).toBe(
        'z',
      )
      expect(await page.locator('.site-status-left button kbd').innerText()).toBe('Z')
      expect(
        await page.locator('.site-status-right button').getAttribute('aria-keyshortcuts'),
      ).toBe('x')
      expect(await page.locator('.site-status-right button kbd').innerText()).toBe('X')

      const comparisonContext = page.locator('.comparison-context')
      expect(await comparisonContext.getAttribute('href')).toBe(new URL(collectionUrl).pathname)
      expect(await comparisonContext.innerText()).toMatch(/Untitled collection\s+0 comparisons/)

      const comparisonStage = page.locator('[data-comparison]')
      const divider = page.locator('[data-divider]')
      expect(await divider.evaluate((element) => element.tagName)).toBe('DIV')
      expect(await divider.getAttribute('tabindex')).toBeNull()
      expect(await comparisonStage.getAttribute('tabindex')).toBe('-1')
      await divider.click()
      await page.waitForFunction(
        () => document.activeElement?.hasAttribute('data-comparison') === true,
      )

      const originalLeftDomain = await page.locator('.site-status-left a').innerText()
      const originalRightDomain = await page.locator('.site-status-right a').innerText()
      await page.keyboard.press('ArrowLeft')
      const undoButton = page.getByRole('button', { name: 'Undo', exact: true })
      await undoButton.waitFor()
      expect(await undoButton.locator('kbd').innerText()).toBe('U')
      expect(await undoButton.locator('kbd').getAttribute('aria-hidden')).toBe('true')
      expect(await page.locator('.comparison-hint').innerText()).toMatch(/Choice saved/)
      expect(await comparisonContext.innerText()).toMatch(/1 comparison/)
      await undoButton.waitFor({ state: 'hidden' })
      await page.getByText('Drag the divider to inspect both sites', { exact: true }).waitFor()
      await page.keyboard.press('u')
      await page.getByText('Last action undone', { exact: true }).waitFor()
      expect(await comparisonContext.innerText()).toMatch(/0 comparisons/)
      expect(await page.locator('.site-status-left a').innerText()).toBe(originalLeftDomain)
      expect(await page.locator('.site-status-right a').innerText()).toBe(originalRightDomain)

      await page.locator('.site-status-left button').click()
      await page.getByRole('heading', { name: 'Two available sites are needed' }).waitFor()
      const emptyViewCollection = page.getByRole('link', { name: 'View collection' })
      const emptyViewRanking = page.getByRole('link', { name: 'View ranking' })
      expect(await emptyViewCollection.getAttribute('href')).toBe(collectionPath)
      expect(await emptyViewRanking.getAttribute('href')).toBe(rankingPath)
      const emptyStateUndo = page.getByRole('button', { name: 'Undo last action' })
      await emptyStateUndo.waitFor()
      await emptyStateUndo.click()
      await page.locator('[data-comparison]').waitFor()
      expect(await page.locator('.site-status-left a').innerText()).toBe(originalLeftDomain)
      expect(await page.locator('.site-status-right a').innerText()).toBe(originalRightDomain)

      await page.setViewportSize({ width: 639, height: 844 })
      await page.goto(comparisonUrl)
      await page.getByRole('heading', { name: 'Comparison needs a wider window' }).waitFor()
      expect(await page.locator('[data-comparison]').count()).toBe(0)
      expect(await page.locator('iframe').count()).toBe(0)
      expect(await page.locator('.app-header').count()).toBe(0)
      expect(await page.locator('.comparison-width-state').innerText()).toMatch(
        /at least 640 pixels wide/,
      )
      expect(await page.getByRole('link', { name: 'View collection' }).getAttribute('href')).toBe(
        collectionPath,
      )
      expect(await page.getByRole('link', { name: 'View ranking' }).getAttribute('href')).toBe(
        rankingPath,
      )
      await page.setViewportSize({ width: 640, height: 844 })
      await page.locator('[data-comparison]').waitFor()

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(collectionUrl)
      await page.getByRole('heading', { name: 'Untitled collection' }).waitFor()
      const mobileMainWidth = await page
        .locator('.workspace-main')
        .evaluate((element) => element.getBoundingClientRect().width)
      expect(mobileMainWidth).toBe(366)
      expect(await page.locator('.workspace-stats').innerText()).toMatch(/Comparisons\s+0/)
      expect(await page.locator('.app-header, .header-menu').count()).toBe(0)
      const mobileLibraryLink = page
        .getByRole('navigation', { name: 'Breadcrumb' })
        .getByRole('link', { name: /Library/ })
      expect(
        await mobileLibraryLink.evaluate((element) => element.getBoundingClientRect().height),
      ).toBe(48)
      const rankingLink = page.getByRole('link', { name: 'Ranking' })
      expect(await rankingLink.evaluate((element) => element.getBoundingClientRect().height)).toBe(
        48,
      )

      await page.setViewportSize({ width: 320, height: 700 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        await page.evaluate(() => window.innerWidth),
      )
      expect(
        await page
          .locator('.workspace-main')
          .evaluate((element) => element.getBoundingClientRect().width),
      ).toBe(296)

      await rankingLink.click()
      const rankingUrl = page.url()
      await page.getByRole('heading', { name: 'Ranking', exact: true }).waitFor()
      await page.getByRole('heading', { name: 'No ranking yet' }).waitFor()
      expect(await page.locator('.ranking-table').count()).toBe(0)
      const rankingBreadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' })
      expect(await rankingBreadcrumb.innerText()).toMatch(/Library\s*\/\s*Untitled collection/)
      const rankingCollectionLink = rankingBreadcrumb.getByRole('link', {
        name: 'Untitled collection',
      })
      expect(await rankingCollectionLink.getAttribute('href')).toBe(collectionPath)
      const firstComparisonLink = page.getByRole('link', { name: 'Start comparing' })
      await page.setViewportSize({ width: 640, height: 844 })
      await firstComparisonLink.click()
      await page.locator('[data-comparison]').waitFor()
      await page.keyboard.press('ArrowLeft')
      await page.getByText('Choice saved', { exact: true }).waitFor()

      await page.goto(rankingUrl)
      await page.locator('.ranking-table').waitFor()
      expect(
        await page
          .getByRole('columnheader', { name: 'Position' })
          .evaluate((element) => getComputedStyle(element).textAlign),
      ).toBe('right')
      expect(
        await page
          .getByRole('columnheader', { name: 'Score' })
          .evaluate((element) => getComputedStyle(element).textAlign),
      ).toBe('right')
      expect(
        await page
          .getByRole('columnheader', { name: 'Comparisons' })
          .evaluate((element) => getComputedStyle(element).textAlign),
      ).toBe('right')
      const numericCells = await page.locator('.numeric-cell').all()
      await Promise.all(
        numericCells.map(async (cell) => {
          expect(await cell.evaluate((element) => getComputedStyle(element).textAlign)).toBe(
            'right',
          )
        }),
      )
      const rankPositions = await page.locator('.rank-position').all()
      await Promise.all(
        rankPositions.map(async (cell) => {
          expect(await cell.evaluate((element) => getComputedStyle(element).textAlign)).toBe(
            'right',
          )
        }),
      )

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(rankingUrl)
      await page.locator('.ranking-table').waitFor()
      expect(
        await page
          .locator('.comparison-column')
          .first()
          .evaluate((element) => getComputedStyle(element).display),
      ).toBe('none')
      expect(
        await page
          .locator('.site-domain')
          .first()
          .evaluate((element) => getComputedStyle(element).fontSize),
      ).toBe('14px')
      const rankingWidth = await page
        .locator('.workspace-main')
        .evaluate((element) => element.getBoundingClientRect().width)
      expect(rankingWidth).toBe(mobileMainWidth)
    })
  })

  it('keeps missing collection states navigable without global chrome', async () => {
    await Promise.all(
      [
        '/collections/missing-local-collection',
        '/collections/missing-local-collection/ranking',
        '/collections/missing-local-collection/compare',
      ].map((path) =>
        withPage(async (page) => {
          await page.goto(`${baseUrl}${path}`)
          await page.getByRole('heading', { name: 'Collection not found' }).waitFor()
          expect(await page.locator('.app-header, .header-menu').count()).toBe(0)
          const returnHome = page.getByRole('link', { name: 'Return home' })
          expect(await returnHome.getAttribute('href')).toBe('/')
        }),
      ),
    )
  })

  it('starts and reopens the bundled demo collection and exercises the interactive home preview', async () => {
    await withPage(async (page) => {
      await page.goto(`${baseUrl}/`)
      const startDemo = page.getByRole('button', { name: 'Open demo' })
      await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>('.home-demo-control')
        return button?.disabled === false
      })
      await startDemo.click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)
      await page.locator('[data-comparison]').waitFor()

      await page.goBack()
      await page.waitForURL(`${baseUrl}/`)
      const startComparing = page.getByRole('button', { name: 'Start comparing' })
      let reopenedDemo = page.getByRole('button', { name: 'Open demo' })
      await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>('.home-submit')
        return button?.disabled === false
      })
      expect(await startComparing.isEnabled()).toBe(true)
      expect(await reopenedDemo.isEnabled()).toBe(true)
      expect(await page.locator('body').innerText()).not.toMatch(/Opening…/)
      expect(await page.getByRole('link', { name: /Personal sites demo/ }).count()).toBe(1)

      await page.getByLabel('Links').fill('https://example.com\nhttps://example.org')
      await startComparing.click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)
      await page.locator('[data-comparison]').waitFor()

      await page.goBack()
      await page.waitForURL(`${baseUrl}/`)
      reopenedDemo = page.getByRole('button', { name: 'Open demo' })
      await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>('.home-demo-control')
        return button?.disabled === false
      })
      expect(await reopenedDemo.isEnabled()).toBe(true)
      await reopenedDemo.click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)
      await page.locator('[data-comparison]').waitFor()

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${baseUrl}/`)
      const mobileHomeWidth = await page
        .locator('.home-main')
        .evaluate((element) => element.getBoundingClientRect().width)
      expect(mobileHomeWidth).toBe(366)
      const demoLink = page.getByRole('link', { name: /Personal sites demo/ })
      await demoLink.waitFor()
      expect(await demoLink.innerText()).toMatch(/34 sites/)
      expect(await demoLink.count()).toBe(1)

      await page.getByRole('button', { name: 'Open demo' }).click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)
      await page.goto(`${baseUrl}/`)
      await page.getByRole('link', { name: /Personal sites demo/ }).waitFor()
      expect(await page.getByRole('link', { name: /Personal sites demo/ }).count()).toBe(1)

      await page.setViewportSize({ width: 320, height: 700 })
      await page.goto(`${baseUrl}/`)
      const homeHeading = page.getByRole('heading', { name: 'Compare websites side by side.' })
      await homeHeading.waitFor()
      expect(await homeHeading.evaluate((element) => getComputedStyle(element).fontSize)).toBe(
        await page
          .locator('.home-summary')
          .evaluate((element) => getComputedStyle(element).fontSize),
      )
      expect(await homeHeading.evaluate((element) => getComputedStyle(element).fontWeight)).toBe(
        '600',
      )
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        await page.evaluate(() => window.innerWidth),
      )
      expect(
        await page
          .locator('.home-main')
          .evaluate((element) => element.getBoundingClientRect().width),
      ).toBe(296)
      expect(await homeHeading.evaluate((element) => element.getBoundingClientRect().top)).toBe(40)

      const preview = page.locator('.home-preview')
      expect(await preview.evaluate((element) => getComputedStyle(element).boxShadow)).toBe('none')
      expect(await preview.locator('button, a, input, select, textarea, [tabindex]').count()).toBe(
        0,
      )
      expect(await preview.locator('.home-preview-scenes').getAttribute('aria-hidden')).toBe('true')
      expect(
        await preview
          .locator('.home-preview-scenes')
          .evaluate((element) => getComputedStyle(element).pointerEvents),
      ).toBe('none')
      expect(
        await page
          .locator('.home-preview-left')
          .evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(198, 104, 69)')
      expect(
        await page
          .locator('.home-preview-right')
          .evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(49, 90, 103)')

      const previewGeometry = await preview.evaluate((element) => {
        const previewBounds = element.getBoundingClientRect()
        const bounds = (selector: string) => {
          const target = element.querySelector<HTMLElement>(selector)
          if (!target) {
            throw new Error(`Missing preview element: ${selector}`)
          }
          return target.getBoundingClientRect()
        }
        const midpoint = previewBounds.left + previewBounds.width / 2
        const leftScene = bounds('.home-preview-left')
        const rightScene = bounds('.home-preview-right')
        const leftObject = bounds('.home-preview-object-left')
        const rightObject = bounds('.home-preview-object-right')
        const leftDetail = bounds('.home-preview-site-detail-left')
        const rightDetail = bounds('.home-preview-site-detail-right')
        const leftStatus = bounds('.home-preview-status-left')
        const rightStatus = bounds('.home-preview-status-right')
        const dock = bounds('.home-preview-dock')
        const divider = element.querySelector<HTMLElement>('[data-home-divider]')
        const overlays = [leftStatus, rightStatus, dock]

        return {
          height: previewBounds.height,
          scenesFillPreview:
            leftScene.width >= previewBounds.width - 2 &&
            rightScene.width >= previewBounds.width - 2,
          leftObjectCrossesMidpoint: leftObject.left < midpoint && leftObject.right > midpoint,
          rightObjectCrossesMidpoint: rightObject.left < midpoint && rightObject.right > midpoint,
          leftRevealIsConcealed: leftDetail.left > midpoint,
          rightRevealIsConcealed: rightDetail.right < midpoint,
          overlaysStayInside: overlays.every(
            (overlay) =>
              overlay.left >= previewBounds.left &&
              overlay.right <= previewBounds.right &&
              overlay.top >= previewBounds.top &&
              overlay.bottom <= previewBounds.bottom,
          ),
          dockClearsStatuses: dock.top >= leftStatus.bottom && dock.top >= rightStatus.bottom,
          dockMidpointTargetsDivider:
            document
              .elementFromPoint(midpoint, dock.top + dock.height / 2)
              ?.closest('[data-home-divider]') === divider,
        }
      })
      expect(previewGeometry.height).toBe(176)
      expect(previewGeometry.scenesFillPreview).toBe(true)
      expect(previewGeometry.leftObjectCrossesMidpoint).toBe(true)
      expect(previewGeometry.rightObjectCrossesMidpoint).toBe(true)
      expect(previewGeometry.leftRevealIsConcealed).toBe(true)
      expect(previewGeometry.rightRevealIsConcealed).toBe(true)
      expect(previewGeometry.overlaysStayInside).toBe(true)
      expect(previewGeometry.dockClearsStatuses).toBe(true)
      expect(previewGeometry.dockMidpointTargetsDivider).toBe(true)

      const homeDivider = preview.locator('[data-home-divider]')
      expect(await homeDivider.evaluate((element) => element.tagName)).toBe('DIV')
      expect(await homeDivider.getAttribute('tabindex')).toBeNull()
      expect(await homeDivider.getAttribute('role')).toBeNull()
      expect(await homeDivider.getAttribute('aria-hidden')).toBe('true')

      const initialClipPaths = await preview.evaluate((element) => ({
        left: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-left')!).clipPath,
        right: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-right')!)
          .clipPath,
      }))
      const previewBox = await preview.boundingBox()
      expect(previewBox).not.toBeNull()
      await page.mouse.move(
        previewBox!.x + previewBox!.width / 2,
        previewBox!.y + previewBox!.height / 2,
      )
      await page.mouse.down()
      await page.mouse.move(
        previewBox!.x + previewBox!.width * 0.8,
        previewBox!.y + previewBox!.height / 2,
      )
      await page.mouse.up()

      expect(await preview.evaluate((element) => document.activeElement === element)).toBe(true)
      expect(await homeDivider.evaluate((element) => document.activeElement === element)).toBe(
        false,
      )
      const draggedState = await preview.evaluate((element) => ({
        percent: Number.parseFloat(element.style.getPropertyValue('--divider')),
        left: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-left')!).clipPath,
        right: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-right')!)
          .clipPath,
      }))
      expect(draggedState.percent).toBeGreaterThan(75)
      expect(draggedState.left).not.toBe(initialClipPaths.left)
      expect(draggedState.right).not.toBe(initialClipPaths.right)

      await page.keyboard.press('ArrowRight')
      await preview.locator('.vote-feedback.is-visible.feedback-right').waitFor()
      expect(
        await preview.evaluate((element) =>
          Number.parseFloat(element.style.getPropertyValue('--divider')),
        ),
      ).toBe(draggedState.percent)
      await preview.locator('.vote-feedback.is-visible').waitFor({ state: 'hidden' })
      await page.keyboard.press('ArrowLeft')
      await preview.locator('.vote-feedback.is-visible.feedback-left').waitFor()
      await preview.locator('.vote-feedback.is-visible').waitFor({ state: 'hidden' })

      await page.keyboard.press('s')
      await page.getByText('Sides switched', { exact: true }).waitFor({ timeout: 3000 })
      const swappedPreview = await preview.evaluate((element) => ({
        percent: Number.parseFloat(element.style.getPropertyValue('--divider')),
        leftSiteClip: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-left')!)
          .clipPath,
        rightSiteClip: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-right')!)
          .clipPath,
        leftDomain: element
          .querySelector('.home-preview-status-left .home-preview-status-domain')
          ?.textContent?.trim(),
        rightDomain: element
          .querySelector('.home-preview-status-right .home-preview-status-domain')
          ?.textContent?.trim(),
      }))
      expect(swappedPreview.percent).toBe(50)
      expect(swappedPreview.leftSiteClip).toBe(initialClipPaths.right)
      expect(swappedPreview.rightSiteClip).toBe(initialClipPaths.left)
      expect(swappedPreview.leftDomain).toBe('fieldnotes.test')
      expect(swappedPreview.rightDomain).toBe('studio.test')

      await page.getByLabel('Links').focus()
      await page.keyboard.press('s')
      expect(
        await preview.locator('.home-preview-status-left .home-preview-status-domain').innerText(),
      ).toBe('fieldnotes.test')

      await preview.focus()
      await page.keyboard.press('s')
      const restoredPreview = await preview.evaluate((element) => ({
        leftSiteClip: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-left')!)
          .clipPath,
        rightSiteClip: getComputedStyle(element.querySelector<HTMLElement>('.home-preview-right')!)
          .clipPath,
        leftDomain: element
          .querySelector('.home-preview-status-left .home-preview-status-domain')
          ?.textContent?.trim(),
        rightDomain: element
          .querySelector('.home-preview-status-right .home-preview-status-domain')
          ?.textContent?.trim(),
      }))
      expect(restoredPreview.leftSiteClip).toBe(initialClipPaths.left)
      expect(restoredPreview.rightSiteClip).toBe(initialClipPaths.right)
      expect(restoredPreview.leftDomain).toBe('studio.test')
      expect(restoredPreview.rightDomain).toBe('fieldnotes.test')
      await page
        .getByText('Drag the divider to inspect both sites', { exact: true })
        .waitFor({ timeout: 3000 })

      await page.getByRole('button', { name: 'Open demo' }).focus()
      await page.keyboard.press('s')
      expect(
        await preview.locator('.home-preview-status-left .home-preview-status-domain').innerText(),
      ).toBe('studio.test')
    })
  })

  it('exports and restores the complete browser library', async () => {
    await withPage(async (page) => {
      await page.goto(`${baseUrl}/`)
      await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>('.home-submit')
        return button?.disabled === false
      })
      await page.locator('input[name="bookmarks"]').setInputFiles({
        name: 'bookmarks.html',
        mimeType: 'text/html',
        buffer: Buffer.from(`
          <DL><p><DT><H3>Inspiration</H3><DL><p>
            <DT><A HREF="https://first.test">First</A>
            <DT><A HREF="https://second.test">Second</A>
          </DL><p></DL>
        `),
      })
      const folderSelect = page.getByLabel('Folder')
      await folderSelect.waitFor()
      expect(await folderSelect.evaluate((element) => getComputedStyle(element).appearance)).toBe(
        'none',
      )
      const folderChevron = page.locator('.home-folder-select svg')
      expect(await folderChevron.count()).toBe(1)
      expect(
        await folderChevron.evaluate((element) => getComputedStyle(element).pointerEvents),
      ).toBe('none')

      const compareFolder = page.getByRole('button', { name: 'Compare folder' })
      const startComparing = page.getByRole('button', { name: 'Start comparing' })
      const openDemo = page.getByRole('button', { name: 'Open demo' })
      await page.mouse.move(0, 0)
      expect(await compareFolder.getAttribute('class')).toMatch(/home-control-secondary/)
      expect(
        await compareFolder.evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(255, 255, 255)')
      expect(await compareFolder.evaluate((element) => getComputedStyle(element).color)).toBe(
        'rgb(23, 23, 23)',
      )
      expect(
        await startComparing.evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(23, 23, 23)')
      expect(await openDemo.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
        'rgba(0, 0, 0, 0)',
      )
      expect(
        await page
          .locator('.home-control:not(.home-control-secondary):not(.home-demo-control)')
          .count(),
      ).toBe(1)

      await page.getByLabel('Links').fill('https://first.test\nhttps://second.test')
      await page.getByRole('button', { name: 'Start comparing' }).click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)
      await page.goto(`${baseUrl}/`)
      await page.getByRole('link', { name: /Untitled collection/ }).waitFor()

      const downloadPromise = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Export backup' }).click()
      const download = await downloadPromise
      const backupPath = await download.path()
      expect(backupPath).toBeTruthy()

      await page.getByLabel('Links').fill('https://third.test\nhttps://fourth.test')
      await page.getByRole('button', { name: 'Start comparing' }).click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)
      await page.goto(`${baseUrl}/`)
      await page.waitForFunction(
        () => document.querySelectorAll('.home-library-list a').length === 2,
      )

      await page.locator('input[name="backup"]').setInputFiles(backupPath!)
      await page.getByText(/This backup contains 1 collection and 2 websites/).waitFor()
      await page.getByRole('button', { name: 'Replace library' }).click()
      await page.getByText('Restored 1 collection and 2 websites.', { exact: true }).waitFor()
      expect(await page.locator('.home-library-list a').count()).toBe(1)
      expect(
        await page
          .locator('.home-library-list a > span:first-child')
          .getByText('Untitled collection 2', { exact: true })
          .count(),
      ).toBe(0)
    })
  })

  it.each(['left', 'right'] as const)(
    'credits the visible %s site after a swap and ignores extra keys during the write',
    async (side) => {
      await withPage(async (page) => {
        await page.route('https://*.test/**', (route) => route.fulfill({ body: 'Fixture' }))
        await page.goto(baseUrl)
        await page.locator('.home-submit:enabled').waitFor()
        await page.getByLabel('Links').fill('https://one.test\nhttps://two.test')
        await page.getByRole('button', { name: 'Start comparing' }).click()
        await page.locator('[data-comparison]').waitFor()

        const left = page.locator('.site-status-left a')
        const right = page.locator('.site-status-right a')
        const originalLeft = await left.getAttribute('href')
        const originalRight = await right.getAttribute('href')
        await page.keyboard.press('s')
        await page.getByText('Sides switched', { exact: true }).waitFor()
        expect(await left.getAttribute('href')).toBe(originalRight)
        expect(await right.getAttribute('href')).toBe(originalLeft)
        const winner = side === 'left' ? originalRight : originalLeft
        const loser = side === 'left' ? originalLeft : originalRight

        const release = await holdLibraryWrites(page)
        try {
          await page.keyboard.press(side === 'left' ? 'ArrowLeft' : 'ArrowRight')
          await page.locator('.comparison-choices button:disabled').first().waitFor()
          const burst = ['ArrowLeft', 'ArrowRight', 'ArrowDown', 's', 'u', 'z', 'x']
          await Promise.all(burst.map((key) => page.keyboard.press(key)))
          expect(await page.locator('[data-comparison] button:enabled').count()).toBe(0)
          expect(await page.locator('.comparison-context-count').innerText()).toBe('0 comparisons')
          expect(await left.getAttribute('href')).toBe(originalRight)
          expect(await right.getAttribute('href')).toBe(originalLeft)
        } finally {
          await release.evaluate((resume) => resume())
        }

        await page.getByText('Choice saved', { exact: true }).waitFor()
        expect(await page.locator('.comparison-context-count').innerText()).toBe('1 comparison')
        await page.goto(page.url().replace(/\/compare$/, '/ranking'))
        await page.locator('.ranking-table').waitFor()
        const rows = page.locator('.ranking-table tbody tr')
        expect(
          await rows.evaluateAll((elements) =>
            elements.map((row) => ({
              url: row.querySelector('a')?.href,
              score: row.querySelector('.numeric-cell')?.textContent,
              comparisons: row.querySelector('.comparison-column')?.textContent,
              unavailable: row.classList.contains('is-unavailable'),
            })),
          ),
        ).toEqual([
          { url: winner, score: '1020', comparisons: '1', unavailable: false },
          { url: loser, score: '980', comparisons: '1', unavailable: false },
        ])
      })
    },
  )

  it('synchronizes comparison votes across browser tabs live via BroadcastChannel', async () => {
    await withPage(async (tab1) => {
      const tab2 = await openComparisonTabs(tab1)
      await tab2.getByRole('button', { name: /^Left/ }).click()
      await tab2.locator('.comparison-context-count').getByText('1 comparison').waitFor()

      // Tab 1 receives the BroadcastChannel update and can vote without a stale-pair error.
      await tab1.locator('.comparison-context-count').getByText('1 comparison').waitFor()
      await tab1.getByRole('button', { name: /^Right/ }).click()
      await tab1.locator('.comparison-context-count').getByText('2 comparisons').waitFor()
      expect(await tab1.getByText('This comparison is no longer current.').count()).toBe(0)
    })
  })

  it('commits only the first of two competing votes on the same pair', async () => {
    await withPage(async (first) => {
      const second = await openComparisonTabs(first)
      const winner = await first.locator('.site-status-left a').getAttribute('href')
      await queueComparisonActions(first, 'ArrowLeft', second, 'ArrowRight')
      await Promise.all([expectComparisonCount(first, 1), expectComparisonCount(second, 1)])
      await second.goto(second.url().replace(/\/compare$/, '/ranking'))
      const rows = second.locator('.ranking-table tbody tr')
      await rows.first().waitFor()
      expect(await rows.first().locator('a').getAttribute('href')).toBe(winner)
      expect(await rows.locator('.numeric-cell').allTextContents()).toEqual([
        '1020',
        '1',
        '980',
        '1',
      ])
    })
  })

  it.each([
    ['ArrowRight', 'u', 2],
    ['u', 'ArrowRight', 0],
  ] as const)(
    'resolves concurrent %s then %s against the displayed history',
    async (firstKey, secondKey, count) => {
      await withPage(async (first) => {
        const second = await openComparisonTabs(first)
        await first.keyboard.press('ArrowLeft')
        await Promise.all([expectComparisonCount(first, 1), expectComparisonCount(second, 1)])
        await queueComparisonActions(first, firstKey, second, secondKey)
        await Promise.all([
          expectComparisonCount(first, count),
          expectComparisonCount(second, count),
        ])
        await second.reload()
        await expectComparisonCount(second, count)
        await second.keyboard.press('ArrowLeft')
        await Promise.all([
          expectComparisonCount(first, count + 1),
          expectComparisonCount(second, count + 1),
        ])
      })
    },
  )

  it('keeps deletion final with an in-flight vote and an open ranking in other tabs', async () => {
    await withPage(async (compare) => {
      const settings = await openComparisonTabs(compare)
      await compare.keyboard.press('ArrowLeft')
      await Promise.all([expectComparisonCount(compare, 1), expectComparisonCount(settings, 1)])
      await settings.locator('.comparison-context').click()
      await settings.getByText('Delete collection', { exact: true }).first().click()
      const ranking = await compare.context().newPage()
      await ranking.goto(compare.url().replace(/\/compare$/, '/ranking'))
      await ranking.locator('.ranking-table').waitFor()

      const release = await holdLibraryWrites(compare)
      try {
        await compare.keyboard.press('ArrowRight')
        await compare.locator('.comparison-choices button:disabled').first().waitFor()
        await settings.getByRole('button', { name: 'Delete collection' }).click()
        await settings.locator('.settings-danger button:disabled').waitFor()
      } finally {
        await release.evaluate((resume) => resume())
      }
      await settings.waitForURL(`${baseUrl}/`)
      await Promise.all(
        [compare, ranking].map(async (tab) => {
          const missing = tab.getByRole('heading', { name: 'Collection not found' })
          await missing.waitFor({ timeout: 5000 })
          await tab.reload()
          await missing.waitFor()
        }),
      )
      await settings.reload()
      await settings.locator('.home-submit:enabled').waitFor()
      expect(await settings.locator('.home-library-list a').count()).toBe(0)
    })
  })

  it.each(['vote', 'restore'] as const)(
    'protects against a vote racing a backup restore of the same pair (%s first)',
    async (first) => {
      await withPage(async (compare) => {
        const home = await openComparisonTabs(compare)
        await home.goto(baseUrl)
        const download = home.waitForEvent('download')
        await home.getByRole('button', { name: 'Export backup' }).click()
        const backup = await download
        const file = (await backup.path())!
        const input = home.locator('input[name="backup"]')
        await input.setInputFiles(file)
        const replace = home.locator('.home-backup-confirmation button:last-child')
        const vote = compare.getByRole('button', { name: /^Left/ })
        const restored = home.getByText('Restored 1 collection and 2 websites.', { exact: true })

        if (first === 'vote') {
          await queueClicks(vote, replace)
          await expectComparisonCount(compare, 1)
          await home
            .getByRole('alert')
            .filter({ hasText: /library changed/i })
            .waitFor({ timeout: 5000 })
          await compare.reload()
          await expectComparisonCount(compare, 1)
          // A fresh confirmation can still intentionally replace a newer library.
          await input.setInputFiles(file)
          await replace.click()
        } else {
          await queueClicks(replace, vote)
        }

        await restored.waitFor({ timeout: 5000 })
        await expectComparisonCount(compare, 0)
        await compare.reload()
        await expectComparisonCount(compare, 0)
        await vote.click()
        await expectComparisonCount(compare, 1)
      })
    },
  )

  it.each(['restore', 'remove'] as const)(
    'keeps the first result when tabs race to restore and remove a site (%s first)',
    async (first) => {
      await withPage(async (settings) => {
        const ranking = await openComparisonTabs(settings)
        const winner = await settings.locator('.site-status-left a').getAttribute('href')
        await settings.keyboard.press('ArrowLeft')
        await expectComparisonCount(settings, 1)
        await settings.keyboard.press('z')
        await settings.locator('.workspace-state-actions').waitFor()
        await settings.goto(settings.url().replace(/\/compare$/, ''))
        await settings.getByText('Unavailable websites (1)').click()
        await ranking.goto(ranking.url().replace(/\/compare$/, '/ranking'))
        const restore = settings.locator('.unavailable-actions button:first-child')
        const remove = ranking.getByRole('button', { name: /^Remove / })
        const restored = first === 'restore'
        await queueClicks(restored ? restore : remove, restored ? remove : restore)
        const stats = restored ? ['2', '2', '0', '1'] : ['1', '1', '0', '0']
        const checkResult = async () => {
          await expect
            .poll(() => settings.locator('.workspace-stats dd').allTextContents())
            .toEqual(stats)
          if (restored) {
            await ranking
              .locator('.ranking-table:not(:has(.is-unavailable))')
              .waitFor({ timeout: 5000 })
            const rows = ranking.locator('tbody tr')
            expect(await rows.first().locator('a').getAttribute('href')).toBe(winner)
            expect(await rows.locator('.numeric-cell').allTextContents()).toEqual([
              '1020',
              '1',
              '980',
              '1',
            ])
          } else {
            await ranking.locator('.ranking-empty-state').waitFor({ timeout: 5000 })
          }
        }
        await checkResult()
        await Promise.all([settings.reload(), ranking.reload()])
        await checkResult()
      })
    },
  )

  it('restores and removes unavailable sites, exports rankings as Markdown and CSV, and deletes a collection', async () => {
    await withPage(async (page) => {
      await page.goto(`${baseUrl}/`)
      await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>('.home-submit')
        return button?.disabled === false
      })
      await page.getByLabel('Links').fill('https://one.test\nhttps://two.test\nhttps://three.test')
      await page.getByRole('button', { name: 'Start comparing' }).click()
      await page.waitForURL(/\/collections\/[^/]+\/compare$/)

      // Record one vote, then mark the current left site unavailable.
      await page.getByRole('button', { name: /^Left/ }).click()
      await page.locator('.comparison-context-count').getByText('1 comparison').waitFor()
      const unavailableDomain = await page.locator('.site-status-left a').innerText()
      await page.locator('.site-status-left button').click()
      await page.locator('.comparison-hint').getByText('Site removed from comparisons').waitFor()

      // Go to Ranking, export Markdown & CSV, and restore the unavailable site in place.
      await page.locator('.comparison-context').click()
      await page.waitForURL(/\/collections\/[^/]+$/)
      await page.getByRole('link', { name: 'Ranking' }).click()
      await page.locator('.ranking-table').waitFor()

      const mdDownloadPromise = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Export ranking as Markdown' }).click()
      const mdDownload = await mdDownloadPromise
      expect(mdDownload.suggestedFilename()).toBe('untitled-collection-ranking.md')

      const csvDownloadPromise = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Export ranking as CSV' }).click()
      const csvDownload = await csvDownloadPromise
      expect(csvDownload.suggestedFilename()).toBe('untitled-collection-ranking.csv')

      await page.getByRole('button', { name: `Restore ${unavailableDomain}` }).click()
      await page.waitForFunction(() => document.querySelectorAll('tr.is-unavailable').length === 0)

      // Mark unavailable again, then remove it from the Collection settings panel and delete the collection.
      await page.getByRole('link', { name: 'Compare' }).click()
      await page.locator('[data-comparison]').waitFor()
      const removedDomain = await page.locator('.site-status-left a').innerText()
      await page.locator('.site-status-left button').click()
      await page.locator('.comparison-hint').getByText('Site removed from comparisons').waitFor()

      await page.locator('.comparison-context').click()
      await page.waitForURL(/\/collections\/[^/]+$/)
      await page.getByText('Unavailable websites (1)').click()
      await page.locator('.unavailable-item').getByText(removedDomain).waitFor()
      await page.locator('.unavailable-item').getByRole('button', { name: 'Remove' }).click()
      await page.waitForFunction(() => document.querySelectorAll('.unavailable-item').length === 0)

      await page.locator('.workspace-settings summary', { hasText: 'Delete collection' }).click()
      await page.getByRole('button', { name: 'Delete collection' }).click()
      await page.waitForURL(`${baseUrl}/`)
      expect(await page.locator('.home-library-list a').count()).toBe(0)
    })
  })
})
