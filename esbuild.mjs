import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';

const common = { bundle: true, sourcemap: false, logLevel: 'info' };

await build({
  ...common,
  entryPoints: ['src/extension/extension.ts'],
  outfile: 'dist/extension.js',
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
});

const webviews = ['sidebar', 'detail'].map((n) => `src/webview/${n}.ts`).filter(existsSync);
if (webviews.length > 0) {
  await build({
    ...common,
    entryPoints: webviews,
    outdir: 'dist/webview',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
  });
}

if (existsSync('remote')) {
  mkdirSync('dist/remote', { recursive: true });
  cpSync('remote', 'dist/remote', { recursive: true });
}

// The package is "type": "module" so Node runs the TypeScript tests as ES modules; the extension bundle is
// CommonJS, so the folder it lives in says so.
writeFileSync('dist/package.json', '{ "type": "commonjs" }\n');
