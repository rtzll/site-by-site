import { bindings, defineConfig } from 'cf/config'

export default defineConfig(({ mode, isPreview }) => {
  const preview = isPreview || mode === 'preview'
  return {
    worker: {
      name: 'site-by-site-christianrotzoll-com',
      entrypoint: './workers/app.ts',
      compatibilityDate: '2026-07-18',
      compatibilityFlags: ['nodejs_compat'],
      workersDev: preview,
      previewUrls: true,
      domains: preview ? [] : ['site-by-site.christianrotzoll.com'],
      assets: { htmlHandling: 'none', runWorkerFirst: ['/', '/index.html'] },
      env: { ASSETS: bindings.assets() },
      observability: { enabled: true, headSamplingRate: 1 },
    },
  }
})
