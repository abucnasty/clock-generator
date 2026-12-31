import { configDefaults, defineConfig } from 'vitest/config'

try {
    process.loadEnvFile(new URL('.env', import.meta.url));
} catch {
    // no .env file: FACTORIO_PATH and FACTORIO_HARNESS_SAVE must already be set in the environment
}

/** The game-backed tests only: they record scaffold builds in a headless Factorio, one game at a time */
export default defineConfig({
  plugins: [],
  test: {
    include: ['tests/game/**/*.game.test.ts'],
    exclude: [...configDefaults.exclude, 'dist/*'],
    // the game data from resources/, as the Node entry points read it
    setupFiles: ['src/data/factorio-data-file.ts', 'tests/core/on-core.setup.ts'],
    env: { CLOCK_CORE_REQUIRED: '1' },
    fileParallelism: false,
    // no transformed files kept on disk: each run reads the tests and the simulator as they are
    fsModuleCache: false,
    silent: false,
  },
});
