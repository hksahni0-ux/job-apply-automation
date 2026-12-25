import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The customer web app (React). `npm run build` writes ../dist, which the
// Cloudflare Worker serves; `npm run dev` proxies the API to `wrangler dev`.
const API = 'http://localhost:8787'
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { '/api': API, '/auth': API, '/app/email/callback': API },
  },
})
