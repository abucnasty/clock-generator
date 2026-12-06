// The Rust core behind the run seam for a test file (the replays of the kept game recordings, and the game tests where
// CLOCK_GAME_ON_CORE=1): core mode with every proven part (core-result.ts `PROVEN_CORE_PARTS`), the add-on loaded as the
// blast loads it (scripts/blast/blast.core.ts). Each test is watched: the runs that reached the seam and the hooks, what the
// core answered, what went to TypeScript and why, and the ticks TypeScript's own tick loops made (`SimulationTick` and the
// tests' `TickByHand`). A test is on the core only where the core answered a run and TypeScript made no tick.
import fs from 'fs';
import path from 'path';
import { loadCore, openCoreJob } from '../../scripts/blast/blast.core';
import { installRunBackend, runBackendCounts, type RunBackend, type ShadowCounts } from '../../src/crafting/plan/run-backend';
import { PROVEN_CORE_PARTS, setExactRuns, setMergedParts, setPlanningRuns } from '../../src/crafting/plan/core-result';
import { SimulationTick } from '../../src/crafting/runner/simulation-tick';
import { TickByHand } from '../../src/crafting/runner/tick-by-hand.fixture';

const CORE_WORKSPACE = path.resolve(__dirname, '../../../clock-generator-core');

/** The add-on: CLOCK_CORE_ADDON, else the one `npm run build:core-addon` builds */
export const coreAddonFile = (): string => path.resolve(process.env.CLOCK_CORE_ADDON ?? path.join(CORE_WORKSPACE, 'target/engine-node.node'));
const RADIUS_FILE = path.join(CORE_WORKSPACE, 'data/pickup-radius.json');

/** Why the core cannot be installed here, or undefined. CLOCK_CORE_REQUIRED=1 makes a missing add-on an error. */
export function coreMissing(): string | undefined {
    const file = coreAddonFile();
    if (fs.existsSync(file)) return undefined;
    const reason = `no core add-on at ${file}: build it with \`npm run build:core-addon\``;
    if (process.env.CLOCK_CORE_REQUIRED === '1') throw new Error(reason);
    return reason;
}

/** What one test did on the core */
export interface TestOnCore {
    /** Runs that reached the seam, and the hooks above it */
    runs: number;
    hook_runs: number;
    /** Runs the core answered (the seam and the hooks) */
    answered: number;
    /** Runs TypeScript made, by reason (the seam and the hooks) */
    fallback: Record<string, number>;
    /** TypeScript's errors thrown from the core's refusal, TypeScript making none of them */
    mirrored: number;
    /** Reads of a member the core does not give */
    live_reads: Record<string, number>;
    /** Ticks of TypeScript's own tick loops (fallback runs, and any test or check that ticks the simulator itself) */
    ts_ticks: number;
    /** Part requests the core answered (core-part.ts: one part of a build, no tick) */
    part_answered: number;
}

/** Where a test stands: `core` (the core answered a run or a part, TypeScript made no tick), `typescript` (TypeScript ticked or a run fell back), `none` (no run, no tick) */
export type CoreVerdict = 'core' | 'typescript' | 'none';

export function verdictOf(on: TestOnCore): CoreVerdict {
    const fell_back = Object.values(on.fallback).some(count => count > 0);
    if (on.ts_ticks > 0 || fell_back || Object.keys(on.live_reads).length > 0) return 'typescript';
    return on.answered + on.mirrored + on.part_answered > 0 ? 'core' : 'none';
}

const HOOKS = ['copies_hook', 'alone_hook', 'ladder_hook', 'span_hook', 'takes_hook'] as const;

function add(into: Record<string, number>, from: Record<string, number>, prefix = '') {
    for (const [reason, count] of Object.entries(from)) into[prefix + reason] = (into[prefix + reason] ?? 0) + count;
}

function onCoreOf(counts: ShadowCounts | undefined, ts_ticks: number, part_answered: number): TestOnCore {
    const on: TestOnCore = { runs: 0, hook_runs: 0, answered: 0, fallback: {}, mirrored: 0, live_reads: {}, ts_ticks, part_answered };
    if (counts === undefined) return on;
    on.runs = counts.runs;
    on.answered = counts.core_mode.answered;
    on.mirrored = counts.core_mode.mirrored;
    add(on.fallback, counts.core_mode.fallback);
    add(on.live_reads, counts.core_mode.live_reads);
    for (const hook of HOOKS) {
        const counted = counts[hook];
        on.hook_runs += counted.runs;
        on.answered += counted.answered;
        add(on.fallback, counted.fallback, `${hook}: `);
    }
    return on;
}

let ticks = 0;
let counting = false;
/** The open job's call, while one is open (a part request goes to it) */
let open_call: ((request: string) => string) | undefined;
/** The installed backend, while a job is open (`askingMembers` asks through it) */
let installed: RunBackend | undefined;
let part_answered = 0;
let direct_runs = 0;

/** A complete native run whose recording is inspected directly by an offline replay. */
export function recordedCoreRun(text: string): Record<string, any> {
    if (!open_call) throw new Error('a native replay needs an open core job');
    const answer = JSON.parse(open_call(text));
    if (answer?.ok !== true) throw new Error(`the native simulator refused the replay: ${answer?.refused ?? 'missing answer'}`);
    direct_runs++;
    return answer;
}

/**
 * Runs `body` with every run request asking the core for `members` too (a recorder the core keeps only where asked by
 * name, such as `wake_activations`): each answer is given to `read` first, then those members are taken out of it, so the
 * run's result is made as without them. Throws where no job is open.
 */
export function askingMembers<T>(members: Record<string, boolean>, read: (answer: any) => void, body: () => T): T {
    const backend = installed;
    if (backend === undefined) throw new Error('no core job is open: members are asked inside a test of the core-replay project');
    backend.alter = request => {
        const asked = JSON.parse(request);
        return JSON.stringify({ ...asked, members: { ...asked.members, ...members } });
    };
    backend.alterAnswer = answer => {
        read(answer);
        for (const member of Object.keys(members)) delete answer[member];
    };
    try {
        return body();
    } finally {
        delete backend.alter;
        delete backend.alterAnswer;
    }
}

/**
 * Sends a part request (`{"kind": "part", ...}`, the core's part.rs) to the open job and gives its answer text; counted as
 * the core's answer. Throws where no job is open (the setup file skips every test then).
 */
export function callCorePart(request: string): string {
    if (open_call === undefined) throw new Error('no core job is open: a part request is made inside a test of the core-replay project');
    const text = open_call(request);
    part_answered++;
    return text;
}

/** Counts every tick of TypeScript's tick loops from here on (once a module instance) */
function countTypeScriptTicks() {
    if (counting) return;
    counting = true;
    for (const loop of [SimulationTick.prototype, TickByHand.prototype]) {
        const own = loop.executeForTick;
        loop.executeForTick = function (this: unknown) {
            ticks++;
            return own.call(this);
        };
    }
}

/**
 * Opens a core job and installs it in core mode with the proven parts; `watch()` starts a test's counts again and `read()`
 * gives them; `close()` uninstalls the backend and closes the job.
 */
export function openCoreForTests(): { watch(): void; read(): TestOnCore; close(): void } {
    const binding = loadCore(coreAddonFile());
    const job = openCoreJob(binding, RADIUS_FILE);
    const parts = PROVEN_CORE_PARTS;
    setExactRuns(parts.exact);
    setMergedParts(parts.merged);
    setPlanningRuns(parts.planning);
    const backend: RunBackend = { mode: 'core', core: job.call, log: () => { }, unread: true, refuseAhead: true, ...parts.hooks };
    countTypeScriptTicks();
    open_call = job.call.run;
    installed = backend;
    return {
        watch() {
            // installing again starts the counts again
            installRunBackend(backend);
            ticks = 0;
            part_answered = 0;
            direct_runs = 0;
        },
        read: () => {
            const result = onCoreOf(runBackendCounts(), ticks, part_answered);
            result.runs += direct_runs;
            result.answered += direct_runs;
            return result;
        },
        close() {
            open_call = undefined;
            installed = undefined;
            installRunBackend(undefined);
            setPlanningRuns(false);
            setExactRuns(false);
            setMergedParts({ exports: false, sharing: false, output_belt: false });
            job.close();
        },
    };
}
