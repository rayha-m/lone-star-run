import { defineConfig, type Plugin } from 'vite';

/**
 * `npm run build` bundles everything (for Vercel / GitHub Pages).
 * `npm run build:cdn` leaves three.js and Rapier out of the bundle and loads
 * them from jsDelivr via an import map, producing a small self-authored bundle.
 */
const CDN = {
  three: 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js',
  'three/examples/jsm/': 'https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/',
  '@dimforge/rapier3d-compat': 'https://cdn.jsdelivr.net/npm/@dimforge/rapier3d-compat@0.21.0/dist/rapier.mjs',
  peerjs: 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/+esm',
  mqtt: 'https://cdn.jsdelivr.net/npm/mqtt@5.17.0/dist/mqtt.esm.js',
};

function importMap(): Plugin {
  return {
    name: 'cdn-import-map',
    transformIndexHtml: (html) =>
      html.replace('<head>', `<head>\n    <script type="importmap">${JSON.stringify({ imports: CDN })}</script>`),
  };
}

export default defineConfig(({ mode }) => {
  const cdn = mode === 'cdn';
  return {
    base: './',
    plugins: cdn ? [importMap()] : [],
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 6000,
      outDir: cdn ? 'dist-cdn' : 'dist',
      rollupOptions: {
        // two pages: the game, and the phone controller (pad.html)
        input: { main: 'index.html', pad: 'pad.html' },
        ...(cdn ? { external: (id: string) => id === 'three' || id.startsWith('three/') || id === '@dimforge/rapier3d-compat' || id === 'peerjs' || id === 'mqtt' } : {}),
      },
    },
  };
});
