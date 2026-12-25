// The files of the project `unit-shared` share their processes, so a file must leave its process as it found it: this fails the file
// that does not, by comparing the state after it with the state before it (ci/process-state.ts). Node itself refuses these files a
// written file, a process or a thread (`execArgv` in vitest.config.ts).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll } from 'vitest';
import { builtFileOf } from '../ci/fresh-build';
import { changesOf, freezeAll, processState, watchEngineModules, type ProcessState } from '../ci/process-state';

/**
 * The variables of the engine that may differ after a file, by the module in dist/. The engine keeps them from one generation to the
 * next in the page and in Node too: work kept by all that it depends on, and numbers that only have to differ from those before.
 */
const kept_by_engine: Readonly<Record<string, readonly string[]>> = {
    // work kept by its inputs
    'entities/traits/build-traits.js': ['roles_by_fields'],
    'crafting/plan/unclocked-run-build.js': ['passed_builds'],
    'crafting/plan/core-result-stock.js': ['registries', 'registry_revision'],
    'crafting/shared-lanes/judged-config-hash.js': ['hashes'],
    'crafting/candidates/exhaust.js': ['planned'],
    // one copy of equal values
    'state/reason-table.js': ['IDS', 'TEXTS'],
    'crafting/assessment/return-witness.js': ['interned_items', 'interned_ids', 'interned_states', 'interned_item_counts', 'interned_hands', 'interned_lanes', 'interned_machines', 'interned_covered'],
    // counters
    'crafting/plan/unclocked-run-types.js': ['next_trial_wiring_key'],
    'crafting/plan/run-backend.js': ['counts'],
    'crafting/search/node-host.js': ['sequence'],
    'node/route.js': ['sequence'],
};
const may_differ = new Set(Object.entries(kept_by_engine).flatMap(([file, names]) => names.map(name => `${name} in dist/${file}`)));

/** What this process keeps from file to file: Vitest runs this setup file anew for each */
const kept = process as typeof process & { shared_test_state?: { left: ProcessState; clean: boolean } };

/** The programs of the engine, which start when they are loaded */
const programs = new Set(['record-in-factorio.ts', 'rule-calls.ts', 'verify-recording.ts']);

/** Loads the whole engine and does what it puts off to its first use, so that this counts for no test file */
function loadEngine(): void {
    watchEngineModules();
    const src = path.resolve(__dirname, '../src');
    const load = createRequire(builtFileOf(path.join(src, 'index.ts')));
    load('./data/factorio-data-file');
    load('./index');
    // by its sources: dist/ can still hold the build of a source that is gone
    for (const file of fs.readdirSync(src, { recursive: true, encoding: 'utf8' })) {
        if (/(?<!\.test|\.d)\.ts$/.test(file) && !programs.has(file)) load(builtFileOf(path.join(src, file)));
    }
    const { ADDON_FILE } = load('./node/native') as typeof import('../src/node/native');
    const { FactorioDataService } = load('./data/factorio-data-service') as typeof import('../src/data/factorio-data-service');
    FactorioDataService.isFluid('water');
    FactorioDataService.itemInventoryRankOrThrow({ name: 'iron-plate' } as Parameters<typeof FactorioDataService.itemInventoryRankOrThrow>[0]);
    freezeAll((FactorioDataService as unknown as { factorio_data: object }).factorio_data);
    if (fs.existsSync(process.env.CLOCK_CORE_ADDON ?? ADDON_FILE)) (load('./crafting/plan/run-backend') as typeof import('../src/crafting/plan/run-backend')).currentRunBackend();
}

if (kept.shared_test_state === undefined) loadEngine();
// The state is read again after a file that left something, or that failed while it was loaded and had no check: the next file is not
// at fault for that, nor for a spy that Vitest takes back between the two
if (kept.shared_test_state?.clean !== true) kept.shared_test_state = { left: processState(may_differ), clean: true };
const shared = kept.shared_test_state;
shared.clean = false;

// the first hook of a file runs after all its others
afterAll(() => {
    const before = shared.left;
    shared.left = processState(may_differ);
    const changes = changesOf(before, shared.left);
    shared.clean = changes.length === 0;
    if (changes.length > 0) {
        throw new Error(`This file shares its process with others (ci/shared-tests.json) and leaves changed: ${changes.join(', ')}. `
            + 'Put it back after the tests, or take the file off that list. What the engine keeps on purpose belongs in kept_by_engine (tests/shared-process.setup.ts).');
    }
});
