import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src',
  base: '/',
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: 'es2021',
    minify: process.env.TAURI_ENV_DEBUG === 'true' ? false : 'esbuild',
    outDir: '../src-tauri/target/frontend-dist',
    emptyOutDir: true,
  },
});
