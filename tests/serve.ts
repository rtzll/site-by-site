import { preview } from 'vite'

await preview({
  preview: { host: '127.0.0.1', port: Number(process.argv[2]), strictPort: true },
})
