import { Effect, Schema } from 'effect'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html, HtmlFiles } from 'effect/ui/html'

import { ExportBackup, RestoreBackup, SyncCrossTabLibrary } from '../data/library-queries.ts'
import {
  LibraryRevision,
  LocalLibraryExport,
  formatLibraryError,
  parseLocalLibraryExport,
} from '../domain/library.ts'
import { countLabel } from './shared.ts'

const BackupState = UiSchema.TaggedEnum({
  Idle: {},
  Confirming: { backup: LocalLibraryExport, expected: LibraryRevision },
  Restored: { message: Schema.String },
  Failed: { message: Schema.String },
})

const Message = UiSchema.TaggedEnum({
  ClickedExport: {},
  Exported: {},
  FailedExport: { message: Schema.String },
  SelectedBackupFile: { file: Schema.instanceOf(File) },
  ParsedBackup: { backup: LocalLibraryExport, expected: LibraryRevision },
  FailedBackupFile: { message: Schema.String },
  ClickedCancel: {},
  ClickedRestore: {},
  RestoredLibrary: { collectionCount: Schema.Finite, websiteCount: Schema.Finite },
  FailedRestore: { message: Schema.String, stale: Schema.Boolean },
})

const ReadBackupFile = Command.make(
  'backup/ReadFile',
  { args: { file: Schema.instanceOf(File), expected: LibraryRevision }, mode: 'switch' },
  ({ file, expected }) => {
    if (file.size > 100_000_000) {
      return Effect.succeed(
        Message.FailedBackupFile({ message: 'That backup is larger than 100 MB.' }),
      )
    }
    return HtmlFiles.readAsText(file).pipe(
      Effect.mapError(() => 'That backup could not be read.'),
      Effect.flatMap((text) =>
        Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
          Effect.mapError(() => 'That backup could not be read.'),
        ),
      ),
      Effect.flatMap((parsed) =>
        parseLocalLibraryExport(parsed).pipe(Effect.mapError((error) => formatLibraryError(error))),
      ),
      Effect.match({
        onSuccess: (backup) => Message.ParsedBackup({ backup, expected }),
        onFailure: (message) => Message.FailedBackupFile({ message }),
      }),
    )
  },
)

export const LibraryBackup = Html.component({
  name: 'LibraryBackup',
  props: Schema.Struct({
    libraryReady: Schema.Boolean,
    revision: LibraryRevision,
    busy: Schema.Boolean,
  }),
  model: BackupState,
  message: Message,
  restore: false,
}).make({
  init: () => BackupState.Idle(),
  update: {
    ClickedExport: ($) => {
      if (!$.props.libraryReady || $.props.revision.length === 0 || $.props.busy) {
        return $.model
      }
      return $.set(BackupState.Idle()).run(
        ExportBackup.make().pipe(
          Command.match({
            onSuccess: () => Message.Exported(),
            onFailure: (error) =>
              Message.FailedExport({
                message: formatLibraryError(error, 'The backup could not be exported.'),
              }),
          }),
        ),
      )
    },
    Exported: ($) => $.model,
    FailedExport: ($, { message }) => $.set(BackupState.Failed({ message })),
    SelectedBackupFile: ($, { file }) =>
      $.set(BackupState.Idle()).run(ReadBackupFile.make({ file, expected: $.props.revision })),
    ParsedBackup: ($, { backup, expected }) => $.set(BackupState.Confirming({ backup, expected })),
    FailedBackupFile: ($, { message }) => $.set(BackupState.Failed({ message })),
    ClickedCancel: ($) => $.set(BackupState.Idle()),
    ClickedRestore: ($) => {
      if (!$.props.libraryReady || $.props.busy || $.model._tag !== 'Confirming') {
        return $.model
      }
      return $.run(
        RestoreBackup.make({ backup: $.model.backup, expected: $.model.expected }).pipe(
          Command.match({
            onSuccess: ({ collectionCount, websiteCount }) =>
              Message.RestoredLibrary({ collectionCount, websiteCount }),
            onFailure: (error) =>
              Message.FailedRestore({
                message: formatLibraryError(error, 'The library could not be restored.'),
                stale: error._tag === 'LibraryChangedError',
              }),
          }),
        ),
      )
    },
    RestoredLibrary: ($, { collectionCount, websiteCount }) =>
      $.set(
        BackupState.Restored({
          message: `Restored ${countLabel(collectionCount, 'collection')} and ${countLabel(websiteCount, 'website')}.`,
        }),
      ),
    FailedRestore: ($, { message, stale }) => {
      const next = $.set(BackupState.Failed({ message }))
      return stale ? next.run(Command.map(SyncCrossTabLibrary.make(), () => Component.noop)) : next
    },
  },
  view: (h, model) => {
    const restoring = h.isRunning(RestoreBackup)
    const exporting = h.isRunning(ExportBackup)
    const controlsDisabled = h.props.busy || restoring || exporting

    return h.section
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
              .disabled(!h.props.libraryReady || h.props.revision.length === 0 || controlsDisabled)
              .on('click', Message.ClickedExport())
              .children('Export backup'),
            h.label.class('home-backup-file').children(
              h.span('Restore backup'),
              h.input
                .class('sr-only')
                .attrs({ type: 'file', name: 'backup', accept: '.json,application/json' })
                .value('')
                .disabled(!h.props.libraryReady || controlsDisabled)
                .on('change', ({ files }) =>
                  files[0] ? Message.SelectedBackupFile({ file: files[0] }) : undefined,
                ),
            ),
          ),
        ),
        BackupState.match(model, {
          Idle: () => null,
          Confirming: ({ backup }) =>
            h.div.class('home-backup-confirmation').children(
              h.p
                .attr('role', 'status')
                .children(
                  `This backup contains ${countLabel(backup.collections.length, 'collection')} and ${countLabel(backup.websites.length, 'website')}. ${
                    h.props.revision.length > 0
                      ? `Restoring it replaces the ${countLabel(h.props.revision.length, 'collection')} currently saved in this browser.`
                      : 'Your browser library is currently empty.'
                  }`,
                ),
              h.div(
                h.button
                  .attr('type', 'button')
                  .disabled(controlsDisabled)
                  .on('click', Message.ClickedCancel())
                  .children('Cancel'),
                h.button
                  .attr('type', 'button')
                  .disabled(controlsDisabled)
                  .on('click', Message.ClickedRestore())
                  .children(
                    restoring
                      ? 'Restoring…'
                      : h.props.revision.length > 0
                        ? 'Replace library'
                        : 'Restore library',
                  ),
              ),
            ),
          Restored: ({ message }) =>
            h.p.class('home-backup-message').attr('role', 'status').children(message),
          Failed: ({ message }) =>
            h.p.class('home-backup-message').attr('role', 'alert').children(message),
        }),
      )
  },
})
