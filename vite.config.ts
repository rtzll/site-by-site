import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  plugins: [cloudflare({ viteEnvironment: { name: 'ssr' } })],
  environments: {
    client: { build: { outDir: 'build/client' } },
    ssr: { build: { outDir: 'build/server' } },
  },
})
