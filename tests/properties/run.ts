import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { parseArgs } from 'node:util'

import { createBuilder, preview } from 'vite-plus'

const { values } = parseArgs({
  options: {
    'time-limit': { type: 'string', default: '60s' },
    suite: { type: 'string', default: 'comparison' },
    reproduce: { type: 'string' },
  },
})
if (values.suite !== 'comparison' && values.suite !== 'library') {
  throw new Error('Choose --suite=comparison or --suite=library')
}

const builder = await createBuilder({
  plugins: [
    {
      name: 'omit-external-fonts',
      transformIndexHtml: (html) => html.replaceAll(/<link [^>]*https:\/\/rsms\.me[^>]*>/g, ''),
    },
  ],
})
await builder.buildApp()

const server = await preview({
  preview: { host: '127.0.0.1' },
  plugins: [
    {
      name: 'comparison-fixtures',
      enforce: 'pre',
      configurePreviewServer({ middlewares }) {
        middlewares.use('/fixtures', (request, response) => {
          response.setHeader('Content-Type', 'text/plain; charset=utf-8')
          response.end(`Site ${request.url}`)
        })
      },
    },
  ],
})

try {
  const origin = server.resolvedUrls?.local[0]
  if (!origin) {
    throw new Error('Could not determine the local preview URL')
  }
  const options = values.reproduce
    ? ['--reproduce', values.reproduce]
    : ['--time-limit', values['time-limit'], '--exit-on-violation']
  const test = spawn(
    'bombadil',
    ['browser', 'test', '--headless', ...options, origin, `tests/properties/${values.suite}.ts`],
    { stdio: 'inherit' },
  )
  const [code] = await once(test, 'exit')
  process.exitCode = code ?? 1
} finally {
  await server.close()
}
