import { Command, Component, Head, Router, UiSchema } from '@effect/ui'
import { Html, HtmlCommand, HtmlFiles, HtmlHead, HtmlSubscription } from '@effect/ui/html'
import { Effect, Option, Schema } from 'effect'

import { clampPercent, countLabel } from '../components/shared.ts'
import { demoWebsiteUrls } from '../data/demo-websites.ts'
import {
  BookmarkFolderSchema,
  CollectionSummarySchema,
  CreateCollection,
  ExportBackup,
  LoadCollections,
  LocalLibraryExportSchema,
  OpenDemoCollection,
  RestoreBackup,
} from '../data/library-service.ts'
import { parseLocalLibraryExport } from '../data/local-library.ts'
import { AppRoute, collectionHref } from '../routes.ts'
import { parseBookmarkHtml } from '../utils/bookmarks.ts'
import { extractUrls } from '../utils/urls.ts'

const PendingActionSchema = Schema.NullOr(
  Schema.Literals(['import-bookmarks', 'import-links', 'open-demo', 'restore-backup']),
)

const HomeFeedbackSchema = Schema.NullOr(Schema.Literals(['left', 'right']))

const Message = UiSchema.TaggedEnum({
  LoadedCollections: { collections: Schema.Array(CollectionSummarySchema) },
  FailedLoadCollections: { message: Schema.String },
  ChangedLinksText: { value: Schema.String },
  SubmittedLinks: { text: Schema.String },
  BookmarkDragEntered: {},
  BookmarkDragLeft: {},
  SelectedBookmarkFile: { file: Schema.instanceOf(File) },
  ParsedBookmarkFolders: { folders: Schema.Array(BookmarkFolderSchema) },
  FailedBookmarkFile: { message: Schema.String },
  SelectedFolder: { path: Schema.String },
  ClickedImportFolder: {},
  ClickedOpenDemo: {},
  CreatedCollection: { collection: CollectionSummarySchema },
  FailedAction: { message: Schema.String },
  ClickedExportBackup: {},
  ExportedBackup: {},
  FailedExportBackup: { message: Schema.String },
  SelectedBackupFile: { file: Schema.instanceOf(File) },
  ParsedBackupFile: { backup: LocalLibraryExportSchema },
  FailedBackupFile: { message: Schema.String },
  ClickedCancelBackup: {},
  ClickedRestoreBackup: {},
  RestoredBackup: {
    collectionCount: Schema.Number,
    websiteCount: Schema.Number,
    collections: Schema.Array(CollectionSummarySchema),
  },
  FailedRestoreBackup: { message: Schema.String },
  StartedHomeDrag: { x: Schema.Number },
  MeasuredHomePreview: { left: Schema.Number, width: Schema.Number, clientX: Schema.Number },
  MovedHomeDrag: { x: Schema.Number },
  EndedHomeDrag: {},
  ResetHomeDivider: {},
  PressedHomeChoice: { choice: Schema.Literals(['left', 'right']) },
  ClearedHomeFeedback: {},
  PressedHomeSwap: {},
  ClearedHomeSwapAck: {},
})

const HomePreviewRef = Html.ref('HomePreview', 'div')

const ClearHomeFeedback = Command.make('home/ClearHomeFeedback', { mode: 'switch' }, () =>
  Effect.sleep('240 millis').pipe(Effect.as(Message.ClearedHomeFeedback())),
)

const ClearHomeSwapAck = Command.make('home/ClearHomeSwapAck', { mode: 'switch' }, () =>
  Effect.sleep('1 second').pipe(Effect.as(Message.ClearedHomeSwapAck())),
)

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

const ReadBackupFile = Command.make(
  'home/ReadBackupFile',
  { args: { file: Schema.instanceOf(File) }, mode: 'switch' },
  ({ file }) => {
    if (file.size > 100_000_000) {
      return Effect.succeed(
        Message.FailedBackupFile({ message: 'That backup is larger than 100 MB.' }),
      )
    }
    return HtmlFiles.readAsText(file).pipe(
      Effect.match({
        onSuccess: (text) => {
          try {
            const backup = parseLocalLibraryExport(JSON.parse(text))
            return Message.ParsedBackupFile({ backup })
          } catch (error) {
            return Message.FailedBackupFile({
              message: error instanceof Error ? error.message : 'That backup could not be read.',
            })
          }
        },
        onFailure: () => Message.FailedBackupFile({ message: 'That backup could not be read.' }),
      }),
    )
  },
)

function isInteractiveTargetFocused(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  const active = document.activeElement
  return (
    active instanceof Element &&
    active.closest('a, button, input, select, summary, textarea, [contenteditable="true"]') !== null
  )
}

export const HomePage = Html.component({
  name: 'HomePage',
  model: Schema.Struct({
    libraryReady: Schema.Boolean,
    collections: Schema.Array(CollectionSummarySchema),
    working: Schema.Boolean,
    pendingAction: PendingActionSchema,
    error: Schema.NullOr(Schema.String),
    linksText: Schema.String,
    draggingBookmarkFile: Schema.Boolean,
    bookmarkFolders: Schema.Array(BookmarkFolderSchema),
    selectedFolderPath: Schema.NullOr(Schema.String),
    homeDividerPercent: Schema.Number,
    draggingHomeDivider: Schema.Boolean,
    previewLeft: Schema.Number,
    previewWidth: Schema.Number,
    homeFeedbackChoice: HomeFeedbackSchema,
    homeSidesSwapped: Schema.Boolean,
    homeSwapAcknowledgement: Schema.Boolean,
    pendingBackup: Schema.NullOr(LocalLibraryExportSchema),
    backupStatus: Schema.NullOr(Schema.String),
    backupError: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      libraryReady: false,
      collections: [],
      working: false,
      pendingAction: null,
      error: null,
      linksText: '',
      draggingBookmarkFile: false,
      bookmarkFolders: [],
      selectedFolderPath: null,
      homeDividerPercent: 50,
      draggingHomeDivider: false,
      previewLeft: 0,
      previewWidth: 0,
      homeFeedbackChoice: null,
      homeSidesSwapped: false,
      homeSwapAcknowledgement: false,
      pendingBackup: null,
      backupStatus: null,
      backupError: null,
    }).run(
      LoadCollections.make().pipe(
        Command.match({
          onSuccess: (collections) => Message.LoadedCollections({ collections }),
          onFailure: ({ message }) => Message.FailedLoadCollections({ message }),
        }),
      ),
    ),
  update: {
    LoadedCollections: ($, { collections }) =>
      $.evolve({ libraryReady: true, collections, error: null }),
    FailedLoadCollections: ($, { message }) => $.evolve({ libraryReady: false, error: message }),
    ChangedLinksText: ($, { value }) => $.evolve({ linksText: value }),
    SubmittedLinks: ($, { text }) => {
      if (!$.model.libraryReady || $.model.working) {
        return $.model
      }
      const urls = extractUrls(text || $.model.linksText)
      if (urls.length < 2) {
        return $.evolve({ error: 'Add at least two valid website URLs.' })
      }
      return $.evolve({
        working: true,
        pendingAction: 'import-links' as const,
        error: null,
      }).run(
        CreateCollection.make({ sourceType: 'paste', websites: urls }).pipe(
          Command.match({
            onSuccess: (collection) => Message.CreatedCollection({ collection }),
            onFailure: ({ message }) => Message.FailedAction({ message }),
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
      if (!$.model.libraryReady || $.model.working) {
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
      return $.evolve({
        working: true,
        pendingAction: 'import-bookmarks' as const,
        error: null,
      }).run(
        CreateCollection.make({
          name: folder.name,
          sourceType: 'bookmarks',
          websites,
        }).pipe(
          Command.match({
            onSuccess: (collection) => Message.CreatedCollection({ collection }),
            onFailure: ({ message }) => Message.FailedAction({ message }),
          }),
        ),
      )
    },
    ClickedOpenDemo: ($) => {
      if (!$.model.libraryReady || $.model.working) {
        return $.model
      }
      return $.evolve({
        working: true,
        pendingAction: 'open-demo' as const,
        error: null,
      }).run(
        OpenDemoCollection.make().pipe(
          Command.match({
            onSuccess: (collection) => Message.CreatedCollection({ collection }),
            onFailure: ({ message }) => Message.FailedAction({ message }),
          }),
        ),
      )
    },
    CreatedCollection: ($, { collection }) =>
      $.evolve({ working: false, pendingAction: null }).run(
        Router.push(AppRoute, AppRoute.Compare({ params: { collectionId: collection.id } })).pipe(
          Command.asNoop,
        ),
      ),
    FailedAction: ($, { message }) =>
      $.evolve({ working: false, pendingAction: null, error: message }),
    ClickedExportBackup: ($) => {
      if (!$.model.libraryReady || $.model.collections.length === 0 || $.model.working) {
        return $.model
      }
      return $.evolve({ backupError: null, backupStatus: null }).run(
        ExportBackup.make().pipe(
          Command.match({
            onSuccess: () => Message.ExportedBackup(),
            onFailure: ({ message }) => Message.FailedExportBackup({ message }),
          }),
        ),
      )
    },
    ExportedBackup: ($) => $.model,
    FailedExportBackup: ($, { message }) => $.evolve({ backupError: message }),
    SelectedBackupFile: ($, { file }) =>
      $.evolve({ pendingBackup: null, backupStatus: null, backupError: null }).run(
        ReadBackupFile.make({ file }),
      ),
    ParsedBackupFile: ($, { backup }) => $.evolve({ pendingBackup: backup }),
    FailedBackupFile: ($, { message }) => $.evolve({ backupError: message }),
    ClickedCancelBackup: ($) => $.evolve({ pendingBackup: null, backupError: null }),
    ClickedRestoreBackup: ($) => {
      if (!$.model.libraryReady || !$.model.pendingBackup || $.model.working) {
        return $.model
      }
      return $.evolve({
        working: true,
        pendingAction: 'restore-backup' as const,
        backupError: null,
        backupStatus: null,
      }).run(
        RestoreBackup.make({ backup: $.model.pendingBackup }).pipe(
          Command.match({
            onSuccess: ({ summary, collections }) =>
              Message.RestoredBackup({
                collectionCount: summary.collectionCount,
                websiteCount: summary.websiteCount,
                collections,
              }),
            onFailure: ({ message }) => Message.FailedRestoreBackup({ message }),
          }),
        ),
      )
    },
    RestoredBackup: ($, { collectionCount, websiteCount, collections }) =>
      $.evolve({
        working: false,
        pendingAction: null,
        collections,
        pendingBackup: null,
        backupStatus: `Restored ${countLabel(collectionCount, 'collection')} and ${countLabel(websiteCount, 'website')}.`,
      }),
    FailedRestoreBackup: ($, { message }) =>
      $.evolve({ working: false, pendingAction: null, backupError: message }),
    StartedHomeDrag: ($, { x }) => {
      const nextPercent =
        $.model.previewWidth > 0
          ? clampPercent(((x - $.model.previewLeft) / $.model.previewWidth) * 100)
          : $.model.homeDividerPercent
      return $.evolve({
        draggingHomeDivider: true,
        homeDividerPercent: nextPercent,
      }).run(
        HtmlCommand.focus(HomePreviewRef, () => Component.noop, { preventScroll: true }),
        HtmlCommand.measure(HomePreviewRef, (rect) =>
          Option.isSome(rect) && rect.value.width > 0
            ? Message.MeasuredHomePreview({
                left: rect.value.left,
                width: rect.value.width,
                clientX: x,
              })
            : Component.noop,
        ),
      )
    },
    MeasuredHomePreview: ($, { left, width, clientX }) =>
      $.evolve({
        previewLeft: left,
        previewWidth: width,
        homeDividerPercent: clampPercent(((clientX - left) / width) * 100),
      }),
    MovedHomeDrag: ($, { x }) => {
      if (!$.model.draggingHomeDivider || $.model.previewWidth <= 0) {
        return $.model
      }
      return $.evolve({
        homeDividerPercent: clampPercent(((x - $.model.previewLeft) / $.model.previewWidth) * 100),
      })
    },
    EndedHomeDrag: ($) => $.evolve({ draggingHomeDivider: false }),
    ResetHomeDivider: ($) => $.evolve({ homeDividerPercent: 50 }),
    PressedHomeChoice: ($, { choice }) =>
      $.evolve({ homeFeedbackChoice: choice }).run(ClearHomeFeedback.make()),
    ClearedHomeFeedback: ($) => $.evolve({ homeFeedbackChoice: null }),
    PressedHomeSwap: ($) =>
      $.evolve({
        homeSidesSwapped: !$.model.homeSidesSwapped,
        homeSwapAcknowledgement: true,
        homeFeedbackChoice: null,
        homeDividerPercent: 50,
      }).run(Command.interrupt(ClearHomeFeedback), ClearHomeSwapAck.make()),
    ClearedHomeSwapAck: ($) => $.evolve({ homeSwapAcknowledgement: false }),
  },
  subscriptions: () => [
    HtmlSubscription.onDocument(
      'keydown',
      (payload) => {
        if (
          payload.defaultPrevented ||
          payload.meta ||
          payload.ctrl ||
          payload.alt ||
          payload.repeat ||
          payload.editable ||
          isInteractiveTargetFocused()
        ) {
          return undefined
        }
        if (payload.key === 'ArrowLeft') {
          return Message.PressedHomeChoice({ choice: 'left' })
        }
        if (payload.key === 'ArrowRight') {
          return Message.PressedHomeChoice({ choice: 'right' })
        }
        if (payload.key.toLowerCase() === 's') {
          return Message.PressedHomeSwap()
        }
        return undefined
      },
      { preventDefault: true },
    ),
  ],
  head: () => [
    Head.title('Site by Site · Rank website inspiration'),
    HtmlHead.bodyClass('home-body'),
    HtmlHead.meta({ name: 'theme-color', content: '#ffffff' }),
  ],
  view: (h, model) =>
    h.div.class('app-shell home-shell').children(
      h.main.class('home-main isolate').children(
        h.section
          .class('home-entry')
          .attr('aria-labelledby', 'home-heading')
          .children(
            h.h1
              .class('home-heading')
              .id('home-heading')
              .children('Compare websites side by side.'),
            h.div
              .ref(HomePreviewRef)
              .class('home-preview')
              .style({ '--divider': `${model.homeDividerPercent}%` })
              .attrs({ tabindex: '-1', 'data-home-comparison': '' })
              .children(
                h.div
                  .class('home-preview-scenes')
                  .attr('aria-hidden', 'true')
                  .children(
                    h.div
                      .class(
                        'home-preview-side home-preview-left',
                        model.homeSidesSwapped
                          ? 'home-preview-visible-right'
                          : 'home-preview-visible-left',
                      )
                      .children(
                        h.div
                          .class('home-preview-page home-preview-page-left')
                          .children(
                            h.p.class('home-preview-site-eyebrow').children('Edition 04'),
                            h.strong
                              .class('home-preview-site-title')
                              .children('Objects for', h.br, 'quiet rooms.'),
                            h.div.class('home-preview-object home-preview-object-left'),
                            h.div
                              .class('home-preview-site-detail home-preview-site-detail-left')
                              .children(h.span('Oak'), h.span('Linen'), h.span('Steel')),
                            h.p.class('home-preview-site-meta').children('Made slowly in Berlin.'),
                          ),
                      ),
                    h.div
                      .class(
                        'home-preview-side home-preview-right',
                        model.homeSidesSwapped
                          ? 'home-preview-visible-left'
                          : 'home-preview-visible-right',
                      )
                      .children(
                        h.div
                          .class('home-preview-page home-preview-page-right')
                          .children(
                            h.p.class('home-preview-site-eyebrow').children('Field note 12'),
                            h.strong
                              .class('home-preview-site-title')
                              .children('Ideas for', h.br, 'loud places.'),
                            h.div.class('home-preview-object home-preview-object-right'),
                            h.div
                              .class('home-preview-site-detail home-preview-site-detail-right')
                              .children(
                                h.span('52.5200° N'),
                                h.span('13.4050° E'),
                                h.span('Night / 24°C'),
                              ),
                            h.p
                              .class('home-preview-site-meta')
                              .children('Recorded after midnight.'),
                          ),
                      ),
                    h.div
                      .class('home-preview-status home-preview-status-left')
                      .children(
                        h.span
                          .class('home-preview-status-domain')
                          .children(model.homeSidesSwapped ? 'fieldnotes.test' : 'studio.test'),
                        h.span
                          .class('home-preview-status-action')
                          .children(
                            h.span
                              .class('home-preview-status-action-label')
                              .children('Didn’t load?'),
                            h.kbd.class('home-preview-key').children('Z'),
                          ),
                      ),
                    h.div
                      .class('home-preview-status home-preview-status-right')
                      .children(
                        h.span
                          .class('home-preview-status-domain')
                          .children(model.homeSidesSwapped ? 'studio.test' : 'fieldnotes.test'),
                        h.span
                          .class('home-preview-status-action')
                          .children(
                            h.span
                              .class('home-preview-status-action-label')
                              .children('Didn’t load?'),
                            h.kbd.class('home-preview-key').children('X'),
                          ),
                      ),
                    h.div
                      .class('home-preview-dock')
                      .children(
                        h.p(
                          model.homeSwapAcknowledgement
                            ? 'Sides switched'
                            : 'Drag the divider to inspect both sites',
                        ),
                        h.div
                          .class('home-preview-actions')
                          .children(
                            h.span('Left ', h.kbd.class('home-preview-key').children('←')),
                            h.span('Swap ', h.kbd.class('home-preview-key').children('S')),
                            h.span('Skip ', h.kbd.class('home-preview-key').children('↓')),
                            h.span('Right ', h.kbd.class('home-preview-key').children('→')),
                          ),
                      ),
                    h.div.class(
                      'vote-feedback',
                      model.homeFeedbackChoice !== null && 'is-visible',
                      model.homeFeedbackChoice !== null && `feedback-${model.homeFeedbackChoice}`,
                    ),
                  ),
                h.div
                  .class('home-preview-divider')
                  .attrs({ 'aria-hidden': 'true', 'data-home-divider': '' })
                  .on('pointerdown', ({ x }) => Message.StartedHomeDrag({ x }), {
                    capturePointer: true,
                  })
                  .on('pointermove', ({ x }) => Message.MovedHomeDrag({ x }))
                  .on('pointerup', Message.EndedHomeDrag())
                  .on('pointercancel', Message.EndedHomeDrag())
                  .on('dblclick', Message.ResetHomeDivider())
                  .children(h.span.class('divider-line'), h.span.class('divider-handle')),
              ),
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
            model.error !== null &&
              h.p.class('home-error').attr('role', 'alert').children(model.error),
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
                        .disabled(!model.libraryReady)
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
                          .disabled(model.working || !model.libraryReady)
                          .on('click', Message.ClickedImportFolder())
                          .children(
                            model.pendingAction === 'import-bookmarks'
                              ? 'Saving…'
                              : 'Compare folder',
                          ),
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
                    .disabled(model.working || !model.libraryReady)
                    .children(
                      model.pendingAction === 'import-links'
                        ? 'Saving locally…'
                        : 'Start comparing',
                    ),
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
                    .disabled(model.working || !model.libraryReady)
                    .on('click', Message.ClickedOpenDemo())
                    .children(model.pendingAction === 'open-demo' ? 'Opening…' : 'Open demo'),
                ),
            ),
          ),
        model.collections.length > 0 &&
          h.section
            .class('home-library')
            .attr('aria-labelledby', 'saved-heading')
            .children(
              h.div
                .class('home-library-heading')
                .children(h.h2.id('saved-heading').children('Saved in this browser')),
              h.div.class('home-library-list').children(
                model.collections.map((saved) =>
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
        h.section
          .class('home-backup')
          .attr('aria-labelledby', 'backup-heading')
          .children(
            h.div.class('home-backup-row').children(
              h.div
                .class('home-backup-copy')
                .children(
                  h.h2.id('backup-heading').children('Library backup'),
                  h.p('Move or recover everything saved in this browser.'),
                ),
              h.div.class('home-backup-controls').children(
                h.button
                  .attr('type', 'button')
                  .disabled(!model.libraryReady || model.collections.length === 0 || model.working)
                  .on('click', Message.ClickedExportBackup())
                  .children('Export backup'),
                h.label.class('home-backup-file').children(
                  h.span('Restore backup'),
                  h.input
                    .class('sr-only')
                    .attrs({ type: 'file', name: 'backup', accept: '.json,application/json' })
                    .value('')
                    .disabled(!model.libraryReady || model.working)
                    .on('change', ({ files }) =>
                      files[0] ? Message.SelectedBackupFile({ file: files[0] }) : undefined,
                    ),
                ),
              ),
            ),
            model.pendingBackup !== null &&
              h.div.class('home-backup-confirmation').children(
                h.p
                  .attr('role', 'status')
                  .children(
                    `This backup contains ${countLabel(model.pendingBackup.collections.length, 'collection')} and ${countLabel(model.pendingBackup.websites.length, 'website')}. ${
                      model.collections.length > 0
                        ? `Restoring it replaces the ${countLabel(model.collections.length, 'collection')} currently saved in this browser.`
                        : 'Your browser library is currently empty.'
                    }`,
                  ),
                h.div(
                  h.button
                    .attr('type', 'button')
                    .disabled(model.working)
                    .on('click', Message.ClickedCancelBackup())
                    .children('Cancel'),
                  h.button
                    .attr('type', 'button')
                    .disabled(model.working)
                    .on('click', Message.ClickedRestoreBackup())
                    .children(
                      model.pendingAction === 'restore-backup'
                        ? 'Restoring…'
                        : model.collections.length > 0
                          ? 'Replace library'
                          : 'Restore library',
                    ),
                ),
              ),
            model.backupError !== null &&
              h.p.class('home-backup-message').attr('role', 'alert').children(model.backupError),
            model.backupStatus !== null &&
              h.p.class('home-backup-message').attr('role', 'status').children(model.backupStatus),
          ),
      ),
    ),
})
