import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `vite build`               -> dist/            (regular static site, relative paths)
// `vite build --mode single` -> dist-single/     (one self-contained index.html)
export default defineConfig(({ mode }) => {
  const single = mode === 'single';
  return {
    base: './',
    plugins: single ? [viteSingleFile()] : [],
    build: {
      target: 'es2022',
      outDir: single ? 'dist-single' : 'dist',
      chunkSizeWarningLimit: 2500,
      assetsInlineLimit: single ? 100000000 : 4096,
    },
    server: { host: true, port: 5173 },
    preview: { host: true, port: 4173 },
  };
});
