import { Cause, Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Head, Router, UiSchema } from 'effect/ui'
import { Html, HtmlFiles, HtmlHead } from 'effect/ui/html'

import { HomePreview } from '../components/home-preview.ts'
import { LibraryBackup } from '../components/library-backup.ts'
import { demoWebsiteUrls } from '../data/demo-websites.ts'
import { CollectionsQuery, CreateCollection, OpenDemoCollection } from '../data/library-queries.ts'
import { BookmarkFolder, CollectionSummary, formatLibraryError } from '../domain/library.ts'
import { AppRoute, collectionHref } from '../routes.ts'
import { parseBookmarkHtml } from '../utils/bookmarks.ts'
import { extractUrls } from '../utils/urls.ts'

const homeUrl = 'https://site-by-site.christianrotzoll.com/'
const shareTitle = 'Site by Site · Rank your bookmarks, two at a time'
const shareImage = `${homeUrl}social.jpg`
const shareAlt =
  'Rank your bookmarks, two at a time. A slider compares a lighting shop with a mountain journal.'
const description =
  'Compare two websites, pick your favorite and build a ranking of your bookmarks. Your choices stay in this browser.'

const Message = UiSchema.TaggedEnum({
  ChangedLinksText: { value: Schema.String },
  SubmittedLinks: { text: Schema.String },
  BookmarkDragEntered: {},
  BookmarkDragLeft: {},
  SelectedBookmarkFile: { file: Schema.instanceOf(File) },
  ParsedBookmarkFolders: { folders: Schema.Array(BookmarkFolder) },
  FailedBookmarkFile: { message: Schema.String },
  SelectedFolder: { path: Schema.String },
  ClickedImportFolder: {},
  ClickedOpenDemo: {},
  CreatedCollection: { collection: CollectionSummary },
  FailedAction: { message: Schema.String },
})

const ReadBookmarkFile = Command.make(
  'home/ReadBookmarkFile',
  { args: { file: Schema.instanceOf(File) }, mode: 'switch' },
  ({ file }) => {
    if (file.size > 25_000_000) {
      return Effect.succeed(
        Message.FailedBookmarkFile({ message: 'That bookmarks file is larger than 25 MB.' }),
      )
    }
    return HtmlFiles.readAsText(file).pipe(
      Effect.match({
        onSuccess: (text) => {
          const folders = parseBookmarkHtml(text).filter((folder) => folder.urls.length > 0)
          if (folders.length === 0) {
            return Message.FailedBookmarkFile({
              message: 'No bookmark folders containing website URLs were found.',
            })
          }
          return Message.ParsedBookmarkFolders({ folders })
        },
        onFailure: () =>
          Message.FailedBookmarkFile({ message: 'That bookmarks file could not be read.' }),
      }),
    )
  },
)

export const HomePage = Html.component({
  name: 'HomePage',
  model: Schema.Struct({
    linksText: Schema.String,
    draggingBookmarkFile: Schema.Boolean,
    bookmarkFolders: Schema.Array(BookmarkFolder),
    selectedFolderPath: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
  queries: {
    collections: {
      query: CollectionsQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({
    linksText: '',
    draggingBookmarkFile: false,
    bookmarkFolders: [],
    selectedFolderPath: null,
    error: null,
  }),
  update: {
    ChangedLinksText: ($, { value }) => $.evolve({ linksText: value }),
    SubmittedLinks: ($, { text }) => {
      if (!AsyncResult.isSuccess($.queries.collections)) {
        return $.model
      }
      const urls = extractUrls(text || $.model.linksText)
      if (urls.length < 2) {
        return $.evolve({ error: 'Add at least two valid website URLs.' })
      }
      return $.evolve({ error: null }).run(
        CreateCollection.make({ sourceType: 'paste', websites: urls }).pipe(
          Command.match({
            onSuccess: (collection) => Message.CreatedCollection({ collection }),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'The collection could not be saved.'),
              }),
          }),
        ),
      )
    },
    BookmarkDragEntered: ($) => $.evolve({ draggingBookmarkFile: true }),
    BookmarkDragLeft: ($) => $.evolve({ draggingBookmarkFile: false }),
    SelectedBookmarkFile: ($, { file }) =>
      $.evolve({ draggingBookmarkFile: false }).run(ReadBookmarkFile.make({ file })),
    ParsedBookmarkFolders: ($, { folders }) =>
      $.evolve({
        bookmarkFolders: folders,
        selectedFolderPath: folders[0]?.path ?? null,
        error: null,
      }),
    FailedBookmarkFile: ($, { message }) => $.evolve({ error: message }),
    SelectedFolder: ($, { path }) => $.evolve({ selectedFolderPath: path }),
    ClickedImportFolder: ($) => {
      if (!AsyncResult.isSuccess($.queries.collections)) {
        return $.model
      }
      const folder = $.model.bookmarkFolders.find(
        (candidate) => candidate.path === $.model.selectedFolderPath,
      )
      if (!folder) {
        return $.model
      }
      const websites = extractUrls(folder.urls.join('\n'))
      if (websites.length < 2) {
        return $.evolve({ error: 'Choose a folder containing at least two valid websites.' })
      }
      return $.evolve({ error: null }).run(
        CreateCollection.make({
          name: folder.name,
          sourceType: 'bookmarks',
          websites,
        }).pipe(
          Command.match({
            onSuccess: (collection) => Message.CreatedCollection({ collection }),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'The bookmarks could not be saved.'),
              }),
          }),
        ),
      )
    },
    ClickedOpenDemo: ($) => {
      if (!AsyncResult.isSuccess($.queries.collections)) {
        return $.model
      }
      return $.evolve({ error: null }).run(
        OpenDemoCollection.make().pipe(
          Command.match({
            onSuccess: (collection) => Message.CreatedCollection({ collection }),
            onFailure: (error) =>
              Message.FailedAction({
                message: formatLibraryError(error, 'The demo collection could not be opened.'),
              }),
          }),
        ),
      )
    },
    CreatedCollection: ($, { collection }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Compare({ params: { collectionId: collection.id } })).pipe(
          Command.asNoop,
        ),
      ),
    FailedAction: ($, { message }) => $.evolve({ error: message }),
  },
  head: () => [
    Head.title('Site by Site · Rank website inspiration'),
    HtmlHead.bodyClass('home-body'),
    HtmlHead.meta({ name: 'theme-color', content: '#ffffff' }),
    HtmlHead.link({ rel: 'canonical', href: homeUrl }),
    HtmlHead.meta({ name: 'description', content: description }),
    HtmlHead.meta({ property: 'og:type', content: 'website' }),
    HtmlHead.meta({ property: 'og:url', content: homeUrl }),
    HtmlHead.meta({ property: 'og:title', content: shareTitle }),
    HtmlHead.meta({ property: 'og:description', content: description }),
    HtmlHead.meta({ property: 'og:image', content: shareImage }),
    HtmlHead.meta({ property: 'og:image:width', content: '1200' }),
    HtmlHead.meta({ property: 'og:image:height', content: '630' }),
    HtmlHead.meta({ property: 'og:image:alt', content: shareAlt }),
    HtmlHead.meta({ name: 'twitter:card', content: 'summary_large_image' }),
    HtmlHead.meta({ name: 'twitter:image', content: shareImage }),
    HtmlHead.meta({ name: 'twitter:image:alt', content: shareAlt }),
  ],
  view: (h, model) => {
    const libraryReady = AsyncResult.isSuccess(h.queries.collections)
    const collections = libraryReady ? h.queries.collections.value : []
    const queryError = AsyncResult.isFailure(h.queries.collections)
      ? Option.match(Cause.findErrorOption(h.queries.collections.cause), {
          onSome: (error) => formatLibraryError(error, 'Your local library could not be opened.'),
          onNone: () => 'Your local library could not be opened.',
        })
      : null
    const errorMessage = model.error ?? queryError

    const importingBookmarks = h.isRunning(CreateCollection, { sourceType: 'bookmarks' })
    const importingLinks = h.isRunning(CreateCollection, { sourceType: 'paste' })
    const openingDemo = h.isRunning(OpenDemoCollection)
    const working = importingBookmarks || importingLinks || openingDemo

    return h.div.class('app-shell home-shell').children(
      h.main.class('home-main isolate').children(
        h.section
          .class('home-entry')
          .attr('aria-labelledby', 'home-heading')
          .children(
            h.h1
              .class('home-heading')
              .id('home-heading')
              .children('Compare websites side by side.'),
            HomePreview(h, { props: {} }),
            h.p
              .class('home-summary')
              .children(
                'Add bookmarks or paste links. Each choice builds a ranking stored only in this browser.',
              ),
            h.p
              .class('home-width-note')
              .children(
                'Comparing needs a screen at least 640 pixels wide. Add sites here, then compare on a tablet or computer.',
              ),
            errorMessage !== null &&
              h.p.class('home-error').attr('role', 'alert').children(errorMessage),
            h.div.class('home-import').children(
              h.section
                .class('home-import-method')
                .attr('aria-labelledby', 'bookmark-heading')
                .children(
                  h.div
                    .class('home-method-heading')
                    .children(
                      h.h2.id('bookmark-heading').children('Bookmarks'),
                      h.span('HTML · 25 MB max'),
                    ),
                  h.label
                    .class('home-drop-zone', model.draggingBookmarkFile && 'is-dragging')
                    .dropTarget({ accepts: ['Files'], dropEffect: 'copy' })
                    .on('dragenter', Message.BookmarkDragEntered())
                    .on('dragleave', Message.BookmarkDragLeft())
                    .on('drop', ({ files }) =>
                      files[0] ? Message.SelectedBookmarkFile({ file: files[0] }) : undefined,
                    )
                    .children(
                      h.input
                        .class('drop-input')
                        .attrs({ type: 'file', name: 'bookmarks', accept: '.html,text/html' })
                        .value('')
                        .disabled(!libraryReady)
                        .on('change', ({ files }) =>
                          files[0] ? Message.SelectedBookmarkFile({ file: files[0] }) : undefined,
                        ),
                      h.span('Drop a bookmarks file or choose one'),
                    ),
                  model.bookmarkFolders.length > 0 &&
                    h.div.class('home-folder-picker').children(
                      h.label.attr('for', 'bookmark-folder').children('Folder'),
                      h.div.class('home-folder-controls').children(
                        h.span.class('home-folder-select').children(
                          h.select
                            .id('bookmark-folder')
                            .attr('name', 'bookmark-folder')
                            .value(model.selectedFolderPath ?? '')
                            .on('change', ({ value }) => Message.SelectedFolder({ path: value }))
                            .children(
                              model.bookmarkFolders.map((folder) =>
                                h.option
                                  .key(folder.path)
                                  .attr('value', folder.path)
                                  .children(`${folder.path} · ${folder.urls.length}`),
                              ),
                            ),
                          h.svg
                            .attrs({
                              viewBox: '0 0 8 5',
                              width: '8',
                              height: '5',
                              fill: 'none',
                              'aria-hidden': 'true',
                            })
                            .children(
                              h.path.attrs({ d: 'M.5.5 4 4 7.5.5', stroke: 'currentColor' }),
                            ),
                        ),
                        h.button
                          .class('home-control home-control-secondary')
                          .attr('type', 'button')
                          .disabled(working || !libraryReady)
                          .on('click', Message.ClickedImportFolder())
                          .children(importingBookmarks ? 'Saving…' : 'Compare folder'),
                      ),
                    ),
                ),
              h.form
                .class('home-import-method home-links-form')
                .on('submit', ({ fields }) => Message.SubmittedLinks({ text: fields.urls ?? '' }))
                .children(
                  h.div
                    .class('home-method-heading')
                    .children(h.label.attr('for', 'urls').children('Links'), h.span('Two or more')),
                  h.textarea
                    .id('urls')
                    .attrs({
                      name: 'urls',
                      rows: '4',
                      placeholder: 'https://example.com\nhttps://another.example',
                      required: '',
                    })
                    .value(model.linksText)
                    .on('input', ({ value }) => Message.ChangedLinksText({ value })),
                  h.button
                    .class('home-control home-submit')
                    .attr('type', 'submit')
                    .disabled(working || !libraryReady)
                    .children(importingLinks ? 'Saving locally…' : 'Start comparing'),
                ),
              h.section
                .class('home-import-method home-demo-method')
                .attr('aria-labelledby', 'demo-heading')
                .children(
                  h.div
                    .class('home-method-heading')
                    .children(
                      h.h2.id('demo-heading').children('Demo'),
                      h.span(`${demoWebsiteUrls.length} personal sites`),
                    ),
                  h.button
                    .class('home-control home-demo-control')
                    .attr('type', 'button')
                    .disabled(working || !libraryReady)
                    .on('click', Message.ClickedOpenDemo())
                    .children(openingDemo ? 'Opening…' : 'Open demo'),
                ),
            ),
          ),
        collections.length > 0 &&
          h.section
            .class('home-library')
            .attr('aria-labelledby', 'saved-heading')
            .children(
              h.div
                .class('home-library-heading')
                .children(h.h2.id('saved-heading').children('Saved in this browser')),
              h.div.class('home-library-list').children(
                collections.map((saved) =>
                  h.a
                    .key(saved.id)
                    .attr('href', collectionHref(saved.id))
                    .children(
                      h.span(saved.name),
                      h.span
                        .class('home-library-meta')
                        .children(
                          `${saved.websiteCount} sites · ${saved.comparisonCount} comparisons`,
                        ),
                    ),
                ),
              ),
            ),
        LibraryBackup(h, {
          props: {
            libraryReady,
            revision: collections.map(({ id, revision }) => ({ id, revision })),
            busy: working,
          },
        }),
      ),
    )
  },
})
