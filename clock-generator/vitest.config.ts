import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configDefaults, defineConfig, type Plugin } from 'vitest/config'
import DurationSequencer from './ci/duration-sequencer';
import { builtFileOf } from './ci/fresh-build';
import shared_tests from './ci/shared-tests.json';
import { source_tests } from './ci/source-tests';

const exclude = [
    ...configDefaults.exclude,
    'dist/*',
    // sweeps and recordings, and now and then a built copy of the generator with its tests
    '.scratch/**',
    // the game-backed tests record builds in Factorio and take a while: `npm run test:game` runs them
    '**/*.game.test.ts',
];
// the tests read the game data from resources/, as the Node entry points do
const setup_files = ['src/data/factorio-data-file.ts', 'tests/compile-cache.setup.ts'];
/**
 * Where Node keeps the compiled code of the modules it loads itself: dist/, node_modules/ and Vitest. Each test file has a
 * process of its own and loads some 300 modules before its first test: without the cache, compiling them takes 80 ms of about
 * 190, reading and parsing the game data 8 ms. Node checks the content of a module before it uses its entry.
 */
const compile_cache = process.env.NODE_COMPILE_CACHE ?? path.resolve(__dirname, 'node_modules/.cache/unit-compile-cache');
// the replay files that run on the Rust core (tests/core/replays.json `on_core`)
const core_replays = Object.keys((JSON.parse(fs.readFileSync(path.resolve(__dirname, 'tests/core/replays.json'), 'utf8')) as { on_core: Record<string, unknown> }).on_core);

/**
 * How many test files run at once. VITEST_MAX_WORKERS sets it when it is set (Vitest reads it itself and lets it win over
 * this file), so a guarded job or a CI runner can pick its own. The default is six, or one fewer than the cores where
 * there are fewer: measured on a 16-core desktop, the generation tests took 539 s with 2 workers, 280 s with 4, 206 s
 * with 6, 211 s with 8 and 188 s with 12 (peak 1.5, 2.1, 2.9, 3.4 and 4.4 GiB), and the unit tests 49 s, 31 s, 25 s and
 * 23 s with 2, 4, 6 and 8; beyond six the slowest test file, not the workers, sets the time.
 */
const max_workers = Number.parseInt(process.env.VITEST_MAX_WORKERS ?? '', 10) || Math.max(1, Math.min(6, os.availableParallelism() - 1));

const src = path.resolve(__dirname, 'src');
const dist = path.resolve(__dirname, 'dist');

/**
 * The tests run the engine as tsc builds it (dist/, which Node loads by itself), not the TypeScript of src/ as Vite
 * transforms it for the tests: transformed, every name a module imports is read through a getter, and two getters for a
 * name that comes through an `export *` index file, which the simulation does in every tick. The generation tests took
 * 1.8 times as long that way (346 s against 186 s with 3 workers), and each unit test file loads in about a fifth of the
 * time from dist/. The tests themselves are still transformed; what they import from src/ comes from dist/, and so does
 * everything that imports. ci/fresh-build.ts stops the run when dist/ is missing or older than src/.
 */
function engineFromBuild(): Plugin {
    return {
        name: 'engine-from-build',
        enforce: 'pre',
        async resolveId(source, importer, options) {
            // the test files and the setup file come without an importer
            const id = importer ? (await this.resolve(source, importer, { ...options, skipSelf: true }))?.id : source;
            return id && id.startsWith(src + path.sep) && id.endsWith('.ts') && !id.endsWith('.test.ts') ? builtFileOf(id) : null;
        },
    };
}

/** What a project that runs the build has beside its tests: dist/ is loaded by Node, not by Vite */
const on_build = {
    globalSetup: ['ci/fresh-build.ts'],
    server: { deps: { external: [new RegExp(`^${dist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`)] } },
};
const on_source = Object.keys(source_tests);
const ofCore = (file: string) => file.startsWith('tests/core/');
/** What a project of the core's tests has, on the build or on the source: they skip or fail when the add-on is missing */
const on_core = {
    setupFiles: [...setup_files, 'tests/core/on-core.setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
};

/**
 * The projects: `npm test` runs the unit tests, which take under a minute (`unit`, `unit-shared` for those that share
 * their processes, and `unit-source` for the few that cannot run the build); `npm run test:generation` the generation
 * tests, which generate the clock alternatives of whole samples and take as long as the slowest of them (a few minutes,
 * most of it one test); `npm run test:all` runs both. The generation tests are the files named `*.generation.test.ts`.
 * Pull requests run the unit tests; pull requests to master (unless they change documentation only) and releases run
 * the generation tests too, in shards (.github/workflows/test.yml). `core-replay` runs in `npm test` beside the unit
 * tests: the replays that run on the Rust core's add-on (tests/core/README.md). CI requires the add-on for them.
 * `core-replay-source` holds those of them that cannot run the build.
 */
export default defineConfig({
    plugins: [],
    test: {
        // each project takes these settings over (Vitest's `extends`, on by default), so they hold for all tests
        silent: true,
        maxWorkers: max_workers,
        // Vitest would clear the calls of every mock before each test, but a test may count calls made before it
        clearMocks: false,
        // no transformed files kept on disk: Vitest would not see that engineFromBuild() or source_tests now answers otherwise
        fsModuleCache: false,
        // set when a test process starts, so that it holds for Vitest's own modules too
        env: { NODE_COMPILE_CACHE: compile_cache },
        // `--shard` deals the files out by their measured duration instead of the hash of their paths (CI)
        sequence: { sequencer: DurationSequencer },
        projects: [
            {
                plugins: [engineFromBuild()],
                test: {
                    name: 'generation',
                    include: ['src/**/*.generation.test.ts'],
                    exclude,
                    setupFiles: [...setup_files, 'tests/native-session.setup.ts'],
                    ...on_build,
                    // one sample takes three minutes on a desktop, and the GitHub runner is two to three times slower
                    testTimeout: 900_000,
                    hookTimeout: 900_000,
                },
            },
            {
                plugins: [engineFromBuild()],
                test: {
                    name: 'unit',
                    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
                    exclude: [...exclude, '**/*.generation.test.ts', 'tests/core/**', ...on_source, ...shared_tests],
                    setupFiles: setup_files,
                    ...on_build,
                    // a few tests simulate a build for seconds, longer on the GitHub runner with every core busy
                    testTimeout: 60_000,
                    hookTimeout: 60_000,
                },
            },
            {
                // unit tests that share their processes, so that the engine is loaded once for each process and not for each file: the files
                // of ci/shared-tests.json. A file that is not there has a process of its own
                plugins: [engineFromBuild()],
                test: {
                    name: 'unit-shared',
                    include: shared_tests,
                    exclude,
                    isolate: false,
                    // first the state of the process, then what a unit test has: its hook has to run after all others
                    setupFiles: ['tests/shared-process.setup.ts', ...setup_files],
                    // Node refuses a written file, a process and a thread, which another file could notice
                    execArgv: ['--disable-warning=PERM0001', '--permission', '--allow-fs-read=*', '--allow-addons', `--allow-fs-write=${compile_cache}`],
                    ...on_build,
                    testTimeout: 60_000,
                    hookTimeout: 60_000,
                },
            },
            {
                // the few that need the TypeScript of src/ (ci/source-tests.ts)
                test: {
                    name: 'unit-source',
                    include: on_source.filter(file => !ofCore(file)),
                    exclude,
                    setupFiles: setup_files,
                    testTimeout: 60_000,
                    hookTimeout: 60_000,
                },
            },
            {
                // `npm test` runs it too: the replays of the kept game recordings that run on the Rust core, and the frozen answers
                // (tests/core/README.md); local tests skip with a reason if the add-on is missing in optional mode
                plugins: [engineFromBuild()],
                test: {
                    name: 'core-replay',
                    include: [...core_replays, 'tests/core/**/*.test.ts'],
                    exclude: [...exclude, ...on_source],
                    ...on_core,
                    ...on_build,
                },
            },
            {
                // the tests of the core that need the TypeScript of src/ (ci/source-tests.ts)
                test: {
                    name: 'core-replay-source',
                    include: on_source.filter(ofCore),
                    exclude,
                    ...on_core,
                },
            },
        ],
    },
});
