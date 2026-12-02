# Site by Site

[Site by Site](https://site-by-site.christianrotzoll.com) turns side-by-side website choices into a personal ranking.

Import a browser bookmarks file, paste a list of URLs, or start with the bundled 34-site demo. Collections, choices, and rankings stay in IndexedDB in your browser.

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

Run the built Worker locally through Wrangler:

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

Websites are loaded directly in no-referrer iframes. Some sites block embedding with CSP or `X-Frame-Options`; use **Didn’t load?** to exclude one from future pairs.

## Deployment

For a manual production deployment:

```sh
vp run deploy
```

Cloudflare GitHub integration settings:

| Setting                       | Value                                |
| ----------------------------- | ------------------------------------ |
| Production branch             | `main`                               |
| Build command                 | `pnpm run build`                     |
| Deploy command                | `pnpm exec wrangler deploy`          |
| Non-production deploy command | `pnpm exec wrangler versions upload` |
| Root directory                | `.`                                  |

The Cloudflare Worker name must match `site-by-site-christianrotzoll-com` in `wrangler.jsonc`.
