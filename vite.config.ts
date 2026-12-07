import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/ws': {
        target: 'ws://localhost:8787',
        ws: true
      },
      '/health': {
        target: 'http://localhost:8787'
      }
    }
  },
  build: {
    outDir: 'dist',
    assetsInlineLimit: 8192,
    minify: 'esbuild',
    sourcemap: false
  }
});
