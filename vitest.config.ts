import { defineConfig } from 'vitest/config';
import { arucoExports } from './vite.config';
export default defineConfig({ plugins: [arucoExports()], test: { include: ['tests/unit/**/*.test.ts'], environment: 'node', server: { deps: { inline: ['js-aruco2'] } } } });
