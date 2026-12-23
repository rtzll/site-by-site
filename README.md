# Site by Site

[Site by Site](https://site-by-site.christianrotzoll.com) turns side-by-side website choices into a personal ranking.

Import a browser bookmarks file, paste a list of URLs, or start with the bundled 34-site demo. Collections, choices, and rankings stay in IndexedDB in your browser.

The homepage demo and link preview use adapted photos of a [desk lamp by Aashish Chandra](https://unsplash.com/photos/LoD801xyx2A) and [mountains by Alessio Soggetti](https://unsplash.com/photos/PdGBci-4jR8) under the [Unsplash License](https://unsplash.com/license).

## Tech Stack

- **Framework**: [Effect UI](https://ui.effect.website/) with Effect v4
- **Storage**: IndexedDB via `idb` (local-first in your browser)
- **Runtime**: [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- **Tooling**: [Vite+](https://viteplus.dev/) through the `vp` CLI

## Development

Requires Node.js 24.11 or newer and the Vite+ `vp` CLI. Vite+ uses the project's pinned pnpm version.

```sh
vp install --frozen-lockfile
vp run dev
```

Run the built Worker locally with Vite preview:

```sh
vp run preview
```

Run the complete verification suite with:

```sh
vp run check
```

This runs formatting, Oxlint, Vitest (unit, component, and Cloudflare Worker tests), TypeScript typechecking, Knip, and the production Vite build.

Run the browser end-to-end Playwright suite with:

```sh
vp run test:e2e
```

The Playwright tests hold IndexedDB writes while sending rapid shortcuts or competing actions from multiple tabs. They check that only the first vote on a pair counts, a delayed Undo cannot erase a newer vote, and deleting a collection clears it from open comparison and ranking tabs.

### Browser property tests

With Chrome or Chromium installed, run either [Bombadil](https://antithesishq.github.io/bombadil/) suite separately from `vp run check`.

```sh
vp run test:properties
vp run test:properties --suite=library
```

Each run builds and previews the Worker locally, imports four local fixture pages, and explores the UI for up to 60 seconds in a fresh headless browser.

- The default [comparison suite](tests/properties/comparison.ts) tracks votes by visible URL across swaps, skips, Undo, reloads, and availability changes. It checks each site's Elo and comparison count when Ranking opens and tries extra shortcuts during saves.
- The [library suite](tests/properties/library.ts) creates up to three collections with the same URLs. It checks that edits, votes, site removals, and deletion leave other collections unchanged. It also restores backups through the UI and compares every exported record, ignoring only the export timestamp.

The run stops on the first violation and prints a trace path. Inspect the screenshots or replay the trace against a fresh preview using the same suite. Random pair selection and timing can make replays diverge.

```sh
vp run test:properties --time-limit=2m
vp exec bombadil browser inspect /path/to/trace.bin
vp run test:properties --reproduce /path/to/trace.bin
vp run test:properties --suite=library --reproduce /path/to/library-trace.bin
```

## Comparison controls

| Action                                  | Control                          |
| --------------------------------------- | -------------------------------- |
| Choose the left or right site           | `←` / `→`                        |
| Skip the pair                           | `↓`                              |
| Swap sides                              | `S`                              |
| Mark the left or right site unavailable | `Z` / `X`                        |
| Undo the last action                    | `U`                              |
| Reveal one site                         | Hold `1` / `2`                   |
| Inspect or reset the split              | Drag or double-click the divider |

If an embedded website takes keyboard focus, click the divider to resume using shortcuts. Comparisons require a window at least 640 pixels wide.

## Data and limitations

The Worker serves the application but does not receive imported URLs, choices, or ranking data. Clearing browser site data removes the local library, so the home page supports exporting and restoring a JSON backup.

Restoring a backup replaces the entire library. If another tab changes the library after you select a file, the restore stops. Review the changes and select the file again to confirm replacement. A successful restore keeps the saved pairs and rejects votes submitted against the previous library.

Websites are loaded directly in no-referrer iframes. Some sites block embedding with CSP or `X-Frame-Options`; use **Didn’t load?** to exclude one from future pairs.

## Deployment

For a manual production deployment:

```sh
vp run deploy
```

Cloudflare GitHub integration settings:

| Setting                       | Value                          |
| ----------------------------- | ------------------------------ |
| Production branch             | `main`                         |
| Build command                 | Leave empty                    |
| Deploy command                | `pnpm exec cf deploy`          |
| Non-production deploy command | `pnpm exec cf previews deploy` |
| Root directory                | `.`                            |

The Cloudflare Worker name must match `site-by-site-christianrotzoll-com` in `cloudflare.config.ts`.
