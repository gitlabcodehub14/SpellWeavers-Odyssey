import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const MIME_TYPES: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json',
};

function staticAssetsPlugin(): Plugin {
  const assetsRoot = path.resolve(process.cwd(), 'assets');

  return {
    name: 'serve-and-copy-assets',
    configureServer(server) {
      server.middlewares.use('/assets', (req, res, next) => {
        const rawUrl = (req.url || '/').split('?')[0];
        const safeRel = path.normalize(decodeURIComponent(rawUrl)).replace(/^(\.\.[/\\])+/, '');
        const filePath = path.join(assetsRoot, safeRel);
        if (!filePath.startsWith(assetsRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          return next();
        }
        const ext = path.extname(filePath).toLowerCase();
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      const distAssets = path.resolve(process.cwd(), 'dist', 'assets');
      if (fs.existsSync(assetsRoot)) {
        fs.cpSync(assetsRoot, distAssets, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [staticAssetsPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
