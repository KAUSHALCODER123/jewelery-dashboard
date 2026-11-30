import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react(), {
    name: 'shared-electron-calc',
    transform(code, id) {
      if (/electron[\\/]calc\.cjs$/.test(id))
        return { code: code.replace('module.exports = {', 'export default {'), map: null }
    },
  }],
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5173, strictPort: true },
})
