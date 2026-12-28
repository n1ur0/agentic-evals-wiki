import { defineConfig } from 'vite'

// CSS-only build. HTML is emitted by scripts/build.mjs so Vite never injects a module graph.
// WIKI_DIST_DIR overrides the output directory (default ./dist); scripts/build.mjs
// and tools/budgets.mjs read the same variable so a test build stays isolated.
export default defineConfig({
  base: './',
  publicDir: false,
  appType: 'mpa',
  build: {
    outDir: process.env.WIKI_DIST_DIR || 'dist',
    emptyOutDir: true,
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    sourcemap: false,
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        assetFileNames: 'assets/[name][extname]',
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name].js',
      },
    },
  },
})
