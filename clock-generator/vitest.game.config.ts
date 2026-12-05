import { configDefaults, defineConfig } from 'vitest/config'

try {
    process.loadEnvFile(new URL('.env', import.meta.url));
} catch {
    // no .env file: FACTORIO_PATH and FACTORIO_HARNESS_SAVE must already be set in the environment
}

/**
 * CLOCK_GAME_ON_CORE=1: the simulator side of each game test runs on the Rust core's add-on (tests/core/on-core.setup.ts;
 * build it first with `npm run build:core-addon`), observed: a test the core cannot answer goes to TypeScript, and with
 * CLOCK_CORE_TESTS_OUT=<file> a line a test says which (CLOCK_CORE_WATCH=strict fails it instead)
 */
const onCore = process.env.CLOCK_GAME_ON_CORE === '1';

/** The game-backed tests only: they record scaffold builds in a headless Factorio, one game at a time */
export default defineConfig({
  plugins: [],
  test: {
    include: ['tests/game/**/*.game.test.ts'],
    exclude: [...configDefaults.exclude, 'dist/*'],
    // the game data from resources/, as the Node entry points read it
    setupFiles: ['src/data/factorio-data-file.ts', ...(onCore ? ['tests/core/on-core.setup.ts'] : [])],
    ...(onCore && { env: { CLOCK_CORE_WATCH: process.env.CLOCK_CORE_WATCH ?? 'observe' } }),
    fileParallelism: false,
    silent: true,
  },
});
