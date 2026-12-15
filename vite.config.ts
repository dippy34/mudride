import { defineConfig, type Plugin } from 'vite';

// `vite build --mode artifact` makes a build for hosts that only allow a page's own files plus a few
// public CDNs: three.js, postprocessing and n8ao load from jsDelivr through an import map (exact
// versions, same as package.json) and the fonts come from Google Fonts instead of being bundled.
const CDN_IMPORTS = {
  three: 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js',
  'three/addons/': 'https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/',
  'three/examples/jsm/': 'https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/',
  postprocessing: 'https://cdn.jsdelivr.net/npm/postprocessing@6.39.6/build/index.js',
  n8ao: 'https://cdn.jsdelivr.net/npm/n8ao@2.1.1/dist/N8AO.js',
};
const FONTS_CSS = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:ital,wght@0,600;0,700;0,800;1,800&family=Inter:wght@400;500;600;700&display=swap';
const isCdnModule = (id: string) => id === 'three' || id.startsWith('three/') || id === 'postprocessing' || id === 'n8ao';

function artifactBuild(): Plugin {
  return {
    name: 'mudride-artifact-build',
    enforce: 'pre',
    resolveId(id) { return id.startsWith('@fontsource/') ? '\0no-bundled-font' : null; },
    load(id) { return id === '\0no-bundled-font' ? '' : null; },
    transformIndexHtml(html) {
      return html.replace('<head>', `<head>
<script type="importmap">${JSON.stringify({ imports: CDN_IMPORTS })}</script>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="${FONTS_CSS}" />`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const artifact = mode === 'artifact';
  return {
    base: './',
    plugins: artifact ? [artifactBuild()] : [],
    build: {
      target: 'es2022',
      outDir: artifact ? 'dist-artifact' : 'dist',
      chunkSizeWarningLimit: 2000,
      assetsInlineLimit: 0,
      rollupOptions: artifact
        ? { external: isCdnModule }
        : {
          output: {
            manualChunks: {
              three: ['three'],
              postfx: ['postprocessing', 'n8ao'],
            },
          },
        },
    },
    server: { host: true },
  };
});
