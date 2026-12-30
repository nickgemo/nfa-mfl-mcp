// Bundle the Worker analytics with the standard MCP tool registrations.
// The CLI and HTTP transports share dist/server.js. No TS loader at runtime.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/server.ts'],
  outfile: 'dist/server.js',
  bundle: true,
  platform: 'node',
  target: 'node20',
  packages: 'external',
  format: 'esm',
});
