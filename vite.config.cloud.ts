import { defineConfig, mergeConfig } from 'vite'
import base from './vite.config'

/** The hosted build: the same app, entered through src/cloud/main.tsx. */
export default mergeConfig(base, defineConfig({
  base: '/',
  build: {
    outDir: 'dist-cloud',
    emptyOutDir: true,
    rollupOptions: {
      input: 'cloud.html',
      // React changes far less often than the app, so browsers keep it across updates.
      output: { manualChunks: { react: ['react', 'react-dom'] } },
    },
  },
}))
