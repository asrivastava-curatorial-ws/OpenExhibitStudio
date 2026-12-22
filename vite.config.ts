import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { cpSync } from 'node:fs';
const page = (name: string) => `${name}.html`;

/**
 * js-aruco2 publishes its modules by assigning to `this` at the top level (CommonJS in Node,
 * globals in old browsers). In an ES bundle `this` is undefined there, so the assignments are
 * turned into ordinary CommonJS exports.
 */
export function arucoExports(): Plugin {
  return {
    name: 'aruco-exports',
    enforce: 'pre',
    transform(code, id) {
      if (!/js-aruco2[\\/]src[\\/](cv|aruco)\.js$/.test(id)) return null;
      return code
        .replace('var CV = this.CV || require(\'./cv\').CV;', "var CV = require('./cv').CV;")
        .replace(/^this\.AR = AR;$/m, 'module.exports.AR = AR;')
        .replace(/^this\.CV = CV;$/m, 'module.exports.CV = CV;');
    },
  };
}

/**
 * The Arduino/ESP32 firmware and its block editor ship inside the app: the core serves the
 * editor at /firmware/blockly/ and writes the sketches to the data folder for Arduino CLI.
 */
function firmware(): Plugin {
  return {
    name: 'firmware',
    apply: 'build',
    closeBundle() {
      cpSync('firmware', 'dist/firmware', { recursive: true, filter: (src) => !/node_modules|\.DS_Store/.test(src) });
    },
  };
}

export default defineConfig({
  plugins: [arucoExports(), preact(), firmware()],
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsDir: 'app',
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      input: { studio: page('studio'), runner: page('runner'), join: page('join'), present: page('present'), board: page('board'), download: page('download'), streams: page('streams'), remote: page('remote'), tour: page('tour'), ar: page('ar'), passport: page('passport'), simframe: page('simframe'), staff: page('staff') },
    },
  },
  server: { port: 5173, strictPort: true },
});
