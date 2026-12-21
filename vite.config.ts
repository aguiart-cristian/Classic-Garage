import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Gera o service worker (sw.js) com a lista completa de arquivos do build,
 * garantindo que o aplicativo inteiro funcione offline após a primeira visita.
 */
function serviceWorkerPlugin(): Plugin {
  const publicDir = join(process.cwd(), 'public');
  const listPublic = (dir: string): string[] => {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) out.push(...listPublic(full));
      else out.push(relative(publicDir, full).replace(/\\/g, '/'));
    }
    return out;
  };
  return {
    name: 'classic-garage-sw',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = new Set<string>(['./', 'index.html']);
      for (const fileName of Object.keys(bundle)) {
        if (fileName.endsWith('.map') || fileName === 'sw.js') continue;
        files.add(fileName);
      }
      for (const f of listPublic(publicDir)) {
        if (f === 'sw.js') continue;
        files.add(f);
      }
      const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version?: string };
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
      const version = `${pkg.version || '1.0.0'}-${stamp}`;
      const template = readFileSync(join(process.cwd(), 'src', 'sw', 'sw-template.js'), 'utf8');
      const source = template
        .replace('__PRECACHE_LIST__', JSON.stringify([...files].sort(), null, 2))
        .replace('__BUILD_VERSION__', JSON.stringify(version));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [preact(), serviceWorkerPlugin()],
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: { host: true },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
} as any);
