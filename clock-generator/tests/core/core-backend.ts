import fs from 'fs';
import path from 'path';
import { loadCore, openCoreJob } from '../../src/node';
import { currentRunBackend, installRunBackend, runBackendCounts, type RunBackend } from '../../src/crafting/plan/run-backend';
import { registerOutputLinesPreflight } from '../../src/config/output-lines-plan';

const CORE_WORKSPACE = path.resolve(__dirname, '../../../clock-generator-core');

/** The add-on: CLOCK_CORE_ADDON, else the one `npm run build:core-addon` builds */
export const coreAddonFile = (): string => path.resolve(process.env.CLOCK_CORE_ADDON ?? path.join(CORE_WORKSPACE, 'target/engine-node.node'));

/** Why the core cannot be installed here, or undefined. CLOCK_CORE_REQUIRED=1 makes a missing add-on an error. */
export function coreMissing(): string | undefined {
    const file = coreAddonFile();
    if (fs.existsSync(file)) return undefined;
    const reason = `no core add-on at ${file}: build it with \`npm run build:core-addon\``;
    if (process.env.CLOCK_CORE_REQUIRED === '1') throw new Error(reason);
    return reason;
}

/** Successful native requests made by a test. */
export interface TestOnCore { answered: number; part_answered: number }

export function verdictOf(on: TestOnCore): 'core' | 'none' {
    return on.answered + on.part_answered > 0 ? 'core' : 'none';
}

let openCall: ((request: string) => string) | undefined;
let installed: RunBackend | undefined;
let part_answered = 0;
let direct_runs = 0;

/** A complete native run whose recording is inspected directly by an offline replay. */
export function recordedCoreRun(text: string): Record<string, any> {
    const call = openCall ?? currentRunBackend()?.core.run;
    if (!call) throw new Error('a native replay needs an open core job');
    const answer = JSON.parse(call(text));
    if (answer?.ok !== true) throw new Error(`the native simulator refused the replay: ${answer?.refused ?? 'missing answer'}`);
    direct_runs++;
    return answer;
}

type CoreTestRequest = { config: string; options: string; members?: Record<string, boolean>; copies?: string };

/**
 * Runs `body` with matching run requests asking the core for `members` too (a recorder the core keeps only where asked by
 * name, such as `wake_activations`): each answer is given to `read` first, then those members are taken out of it, so the
 * run's result is made as without them. Throws where no job is open.
 */
export function askingMembers<T>(
    members: Record<string, boolean>,
    read: (answer: any, request: CoreTestRequest) => void,
    body: () => T,
    matches?: (request: CoreTestRequest) => boolean,
): T {
    const backend = installed ?? currentRunBackend();
    if (backend === undefined) throw new Error('no core job is open: members are asked inside a test of the core-replay project');
    const original = backend.core;
    backend.core = { run(request) {
        const asked: CoreTestRequest = JSON.parse(request);
        if (matches && !matches(asked)) return original.run(request);
        const answer = JSON.parse(original.run(JSON.stringify({ ...asked, members: { ...asked.members, ...members } })));
        if (answer.ok) {
            read(answer, asked);
            for (const member of Object.keys(members)) if (!asked.members?.[member]) delete answer[member];
        }
        return JSON.stringify(answer);
    } };
    try {
        return body();
    } finally {
        backend.core = original;
    }
}

/**
 * Sends a part request (`{"kind": "part", ...}`, the core's part.rs) to the open job and gives its parsed answer; counted as
 * the core's answer. Throws where no job is open (the setup file skips every test then).
 */
export function callCorePartParsed(request: string): Record<string, unknown> {
    const call = openCall ?? currentRunBackend()?.core.run;
    if (call === undefined) throw new Error('a part request needs an open native simulator job');
    const answer = JSON.parse(call(request)) as Record<string, unknown>;
    if (answer?.ok === true) part_answered++;
    return answer;
}

/**
 * Sends a part request (`{"kind": "part", ...}`, the core's part.rs) to the open job and gives its answer text; counted as
 * the core's answer. Throws where no job is open (the setup file skips every test then).
 */
export function callCorePart(request: string): string {
    const call = openCall ?? currentRunBackend()?.core.run;
    if (call === undefined) throw new Error('a part request needs an open native simulator job');
    const text = call(request);
    if (JSON.parse(text)?.ok === true) part_answered++;
    return text;
}

/**
 * What watchNativeTicks reads of an answer. The core writes the loop ledger last, so of an answer that ends with one the ledger alone
 * is parsed: those of one generation are 280 MB of text. Every other answer is parsed whole.
 */
function countedPartOf(text: string): any {
    const at = text.lastIndexOf(LEDGER_MEMBER);
    if (at !== -1 && text.startsWith('{"ok":true,') && !text.includes('"phase_crossings":')) {
        try {
            return { ok: true, loop_ledger: JSON.parse(text.slice(at + LEDGER_MEMBER.length, -1)) };
        } catch {
            // the ledger is not the last member
        }
    }
    return JSON.parse(text);
}
const LEDGER_MEMBER = '"loop_ledger":';

/** Counts work from the native answers at the job boundary, independently of the generation ledger. */
export function watchNativeTicks() {
    const backend = currentRunBackend();
    if (!backend) throw new Error("native tick observation needs an open simulator job");
    const original = backend.core;
    let total = 0;
    function read(text: string): string {
        const answer = countedPartOf(text);
        if (answer.ok && answer.loop_ledger) {
            for (const name of ["prepare", "backpressure_prepare", "fill", "warm_up", "span", "extra_span", "loss"]) {
                total += answer.loop_ledger[name]?.stepped ?? 0;
            }
        } else if (answer.ok && typeof answer.ticks === "number") total += answer.ticks;
        if (answer.phase_crossings?.length) total += answer.phase_crossings.at(-1).tick;
        return text;
    }
    backend.core = {
        run: request => read(original.run(request)),
    };
    return {ticks: () => total, close: () => { backend.core = original; }};
}

/** Each test gets fresh counters on the same native job. */
export function openCoreForTests(): { watch(): void; read(): TestOnCore; close(): void } {
    const binding = loadCore(coreAddonFile());
    const job = openCoreJob(binding);
    const backend: RunBackend = { core: job.call };
    registerOutputLinesPreflight(config => binding.outputLinesPreflight(config));
    openCall = job.call.run;
    installed = backend;
    return {
        watch() {
            installRunBackend(backend);
            part_answered = 0;
            direct_runs = 0;
        },
        read() {
            const answered = Object.values(runBackendCounts()?.answered ?? {}).reduce((sum, count) => sum + count, direct_runs);
            return { answered, part_answered };
        },
        close() {
            openCall = undefined;
            installed = undefined;
            installRunBackend(undefined);
            job.close();
        },
    };
}
