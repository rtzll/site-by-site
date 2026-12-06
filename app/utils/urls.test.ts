import { describe, expect, it } from 'vite-plus/test'

import { extractUrls, normalizeUrl } from './urls.ts'

describe('URL importing', () => {
  it('extracts URLs from prose, markdown, and bare domains', () => {
    const urls = extractUrls(`
      Alpha https://Example.com/path#section
      [Beta](https://beta.test/work?view=all)
      Gamma: www.gamma.test, and gamma.test.
      Duplicate https://example.com/path
    `)

    expect(urls.map((url) => url.normalizedUrl)).toEqual([
      'https://example.com/path',
      'https://beta.test/work?view=all',
      'https://www.gamma.test/',
      'https://gamma.test/',
    ])
  })

  it('rejects unsafe protocols and credentials', () => {
    // oxlint-disable-next-line eslint/no-script-url
    expect(normalizeUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeUrl('https://name:secret@example.com')).toBeNull()
  })
})
