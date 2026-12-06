import { describe, expect, it } from 'vite-plus/test'

import { extractUrls } from '../utils/urls.ts'
import { demoWebsiteUrls } from './demo-websites.ts'

describe('bundled demo websites', () => {
  it('contains the 34 unique ready sites from the Personal Sites export', () => {
    const websites = extractUrls(demoWebsiteUrls.join('\n'))

    expect(demoWebsiteUrls).toHaveLength(34)
    expect(websites).toHaveLength(34)
    expect(websites.every((website) => website.normalizedUrl.startsWith('https://'))).toBe(true)
  })
})
