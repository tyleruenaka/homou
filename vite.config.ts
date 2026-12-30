import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const root = import.meta.dirname
const port = Number(process.env.CRM_WEB_PORT ?? 4748)
export default defineConfig({
  root: path.join(root, 'web'),
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.join(root, 'web/src'), '@shared': path.join(root, 'shared') } },
  build: { outDir: path.join(root, 'dist'), emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  cacheDir: path.join(root, `node_modules/.vite-${port}`),
  server: { port, strictPort: true, host: '127.0.0.1', proxy: { '^(/w/[a-z0-9]{8})?/(api|site-preview)/': `http://127.0.0.1:${process.env.CRM_PORT ?? 4747}` } },
})
