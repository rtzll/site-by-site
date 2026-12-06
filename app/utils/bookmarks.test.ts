import { describe, expect, it } from 'vite-plus/test'

import { parseBookmarkHtml } from './bookmarks.ts'

describe('bookmark HTML', () => {
  it('discovers nested folders and includes child links in parent counts', () => {
    const folders = parseBookmarkHtml(`
      <!DOCTYPE NETSCAPE-Bookmark-file-1>
      <DL><p>
        <DT><H3>Website inspiration</H3>
        <DL><p>
          <DT><A HREF="https://one.test">One</A>
          <DT><H3>Typography &amp; type</H3>
          <DL><p><DT><A HREF="https://type.test">Type</A></DL><p>
        </DL><p>
        <DT><H3>Empty folder</H3><DL><p></DL><p>
      </DL><p>
    `)

    expect(folders.map((folder) => [folder.path, folder.urls.length])).toEqual([
      ['Website inspiration', 2],
      ['Website inspiration / Typography & type', 1],
      ['Empty folder', 0],
    ])
  })

  it('decodes uppercase hex entities and preserves out-of-range numeric entities', () => {
    const folders = parseBookmarkHtml(`
      <DL><p>
        <DT><H3>Bob&#X27;s &#99999999; Links</H3>
        <DL><p><DT><A HREF="https://one.test/?a=1&amp;b=2">One</A></DL><p>
      </DL><p>
    `)

    expect(folders).toEqual([
      {
        name: "Bob's &#99999999; Links",
        path: "Bob's &#99999999; Links",
        urls: ['https://one.test/?a=1&b=2'],
      },
    ])
  })
})
