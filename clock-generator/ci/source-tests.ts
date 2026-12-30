const MOCKS = 'replaces a module (vi.mock), which does not reach the files that Node loads from dist/';
const RELOADS = 'loads the engine anew (vi.resetModules), which Node does not do for the files of dist/';

/**
 * The unit tests that run the TypeScript of src/ as Vite transforms it, each with the reason. All others run the build in dist/
 * (vitest.config.ts). tests/ci/source-tests.test.ts fails when a test that needs to be here is not.
 */
export const source_tests: Readonly<Record<string, string>> = {
    'src/config/inserter-coverage-validator.test.ts': RELOADS,
    'src/crafting/alternatives/backward-scheduling-alone.test.ts': MOCKS,
    'src/crafting/alternatives/empty-planning-run.test.ts': MOCKS,
    'src/crafting/shared-lanes/feeder-entry-search.test.ts': MOCKS,
    'src/crafting/alternatives/no-enable-windows.test.ts': MOCKS,
    'src/crafting/shared-lanes/output-lines-judge.test.ts': MOCKS,
    'src/crafting/plan/primitive-bootstrap.test.ts': MOCKS,
    'src/crafting/search/models/ordinary-wiring.test.ts': MOCKS,
    'src/crafting/search/models/ordinary.test.ts': MOCKS,
    'src/crafting/plan/slot-limited-chest-clock.test.ts': MOCKS,
    'src/crafting/alternatives/staged-exhaustive.test.ts': MOCKS,
    'tests/core/output-share-backoff-primitive.test.ts': MOCKS,
};
