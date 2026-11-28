import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    include: ['app/**/*.e2e.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
