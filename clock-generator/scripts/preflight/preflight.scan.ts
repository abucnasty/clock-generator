// The scan of the verification preflight (CEB-1) over the blast's jobs. Outside the generator: it reads what the generator
// publishes and calls the exported preflight; it wraps and patches nothing inside the generator. preflight-scan.sh installs it
// into the worktree's tests/game/builds/.scratch/ beside the blast's job list (blast.blastrun.ts, whose own test is skipped
// without BLAST_OUT) and runs it with the blast's vitest.scratch-dist.config.ts; it is not run from scripts/.
//
// Env: PREFLIGHT_OUT (folder; one JSON per job), PREFLIGHT_MODE (`obligations`, `published`, `conservation`, `inflight`, or `terminal_coverage`), PREFLIGHT_SHARD (`i/n`, from
// 1: the jobs whose index in the sorted list is i-1 modulo n), BLAST_GROUPS (as the blast; preflight-scan.sh sets all eight).
//
// `obligations`: per job, the preflight of the submitted config and of its normalized copy, each called alone with every
//   native run refused and counted (the run backend installed here refuses runJob and runJobBatch), the tick ledger open and
//   a 17-tick calibration counted outside it, and the static output-lines queries counted. Both configs are deep-frozen and
//   their canonical hashes taken before and after. Needs a worktree with the preflight (src/crafting/preflight/).
// `published`: per job, the generation as the blast makes it (its native session), and what it publishes: the selected
//   index, each alternative's id, clock identity, windows and `checked_lanes`, the generation's ticks by the tick ledger,
//   the native Find events where the build emits any, and the result's top-level `preflight` where the build has one.
// `conservation` (CEB-3): per job, the solid-input conservation rows of the normalized config and, for each row that awaits a
//   state, the check of an empty stock and of one item of each ingredient, each called with every native run refused and
//   counted and the tick ledger open; the config deep-frozen and its canonical hash taken before and after; and the build
//   without its outside supply as the rows read it, for the classification outside the generator (conservation-compare.py).
// `inflight` (CEB-5): per job, the in-flight inventory bound rows of the normalized config beside CEB-3's rows and, for each row
//   that awaits a state (frozen and hashed before and after), checks on both sides of each bound (raw, and even where the row allows it) and pickup visits on both
//   sides of each gate, each with the status it must have; every call with every native run refused and counted and the tick
//   ledger open; the config and the proposals deep-frozen and hashed before and after; and the build without its outside
//   supply, for the classification outside the generator (inflight-compare.py).
import fs from 'fs'; import path from 'path'; import { createHash } from 'crypto';
import { test } from 'vitest';
import { loadJobs, keyOf } from './blast.blastrun';
import { generateClockAlternatives } from '../../../../src/crafting/generate-blueprint';
import { clockIdentity } from '../../../../src/crafting/clock-identity';
import { ConfigSchema } from '../../../../src/config/schema';
import { withoutOutsideSupply } from '../../../../src/config/outside-supply';
import { withTickLedger, beginTickLoop, type TickLedgerCount } from '../../../../src/crafting/tick-ledger';
import { installRunBackend, runBackendCounts } from '../../../../src/crafting/plan/run-backend';
import { registerOutputLinesPreflight } from '../../../../src/config/output-lines-plan';
import { ADDON_FILE, loadCore, openNativeSession } from '../../../../src/core-node';

const OUT = process.env.PREFLIGHT_OUT;
const MODE = process.env.PREFLIGHT_MODE ?? 'obligations';
const [SHARD, SHARDS] = (process.env.PREFLIGHT_SHARD ?? '1/1').split('/').map(Number);
const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

/** JSON with every object's keys sorted, as the blast hashes a config; anything that is not plain data is named */
function canonical(x: unknown): unknown {
    if (x === null || typeof x !== 'object') return typeof x === 'function' ? `<function ${(x as any).name}>` : x;
    if (Array.isArray(x)) return x.map(canonical);
    if (x instanceof Map) return { '<Map>': [...x.entries()].map(([k, v]) => [canonical(k), canonical(v)]) };
    if (x instanceof Set) return { '<Set>': [...x.values()].map(canonical) };
    const proto = Object.getPrototypeOf(x);
    const named = proto && proto !== Object.prototype ? { '<class>': proto.constructor?.name } : {};
    return Object.fromEntries([...Object.entries(named), ...Object.keys(x).sort().map(k => [k, canonical((x as any)[k])])]);
}
const sha = (x: unknown) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const canonicalSha = (x: unknown) => sha(JSON.stringify(canonical(x)));

function deepFreeze<T>(x: T): T {
    if (x !== null && typeof x === 'object' && !Object.isFrozen(x)) {
        for (const value of Object.values(x)) deepFreeze(value);
        Object.freeze(x);
    }
    return x;
}

/** The native calls while the preflight runs: every run refused and counted, each static output-lines query counted */
function blocked<T>(work: () => T): { result: T; native_run_calls: number; geometry_queries: number; ledger_rows: TickLedgerCount['rows']; backend_counts: unknown } {
    const binding = loadCore(process.env.CLOCK_CORE_ADDON ?? ADDON_FILE);
    let native_run_calls = 0, geometry_queries = 0;
    const refuse = (): never => { native_run_calls++; throw new Error('preflight scan: a native run is refused'); };
    installRunBackend({ core: { run: refuse, batch: refuse } });
    registerOutputLinesPreflight(text => { geometry_queries++; return binding.outputLinesPreflight(text); });
    let ledger: TickLedgerCount | undefined;
    try {
        const result = withTickLedger(count => { ledger = count; }, work, { read_shadows: false });
        return { result, native_run_calls, geometry_queries, ledger_rows: ledger?.rows ?? [], backend_counts: runBackendCounts() ?? null };
    } finally {
        installRunBackend(undefined);
        registerOutputLinesPreflight(undefined);
    }
}

/** The calibration: a 17-tick loop is visible to the same ledger outside the preflight */
function calibration(): number {
    let count: TickLedgerCount | undefined;
    withTickLedger(sink => { count = sink; }, () => beginTickLoop('simulate_step', () => 17)?.close(), { read_shadows: false });
    return count?.rows.reduce((sum, row) => sum + row.ticks, 0) ?? 0;
}

async function obligationsOf(config: any, options: unknown) {
    const file = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'preflight', 'verification-preflight.ts');
    if (!fs.existsSync(file)) throw new Error('this worktree has no preflight (src/crafting/preflight/verification-preflight.ts)');
    const { preflightOf } = await import(file);
    const config_sha256 = canonicalSha(options === undefined ? config : { config, options });
    const submitted_before = canonicalSha(config);
    deepFreeze(config);
    const normalized = deepFreeze(ConfigSchema.parse(config));
    const normalized_before = canonicalSha(normalized);
    const submitted = blocked(() => preflightOf(config));
    const of_normalized = blocked(() => preflightOf(normalized));
    return {
        config_sha256, calibration_ticks: calibration(),
        hashes: { submitted_before, submitted_after: canonicalSha(config), normalized_before, normalized_after: canonicalSha(normalized) },
        native: { submitted: { ...submitted, result: undefined }, normalized: { ...of_normalized, result: undefined } },
        same_on_normalized: sha(JSON.stringify(canonical(submitted.result))) === sha(JSON.stringify(canonical(of_normalized.result))),
        preflight: submitted.result,
    };
}

async function conservationOf(config: any, options: unknown) {
    const file = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'preflight', 'solid-input-conservation.ts');
    if (!fs.existsSync(file)) throw new Error('this worktree has no solid-input conservation (src/crafting/preflight/solid-input-conservation.ts)');
    const { solidInputConservationOf, checkSolidInputConservation } = await import(file);
    const config_sha256 = canonicalSha(options === undefined ? config : { config, options });
    const normalized = deepFreeze(ConfigSchema.parse(config));
    const normalized_before = canonicalSha(normalized);
    const derived = blocked(() => solidInputConservationOf(normalized));
    const rows: any[] = derived.result.status === 'computed' ? derived.result.machines : [];
    const proposals = rows.filter(row => row.status === 'awaiting_state').flatMap(row => [0, 1].map(each => ({
        machine_id: row.machine_id, proposed_stocks: Object.fromEntries(row.ingredients.map((it: any) => [it.item.name, each])),
        initial_stock: { kind: 'empty' }, extra_flows: { kind: 'none' },
    })));
    const checked = blocked(() => proposals.map(proposal => ({ proposal, result: checkSolidInputConservation(derived.result, proposal) })));
    return {
        config_sha256, calibration_ticks: calibration(),
        hashes: { normalized_before, normalized_after: canonicalSha(normalized) },
        native: { derive: { ...derived, result: undefined }, check: { ...checked, result: undefined } },
        conservation: derived.result, checks: checked.result,
        stripped: withoutOutsideSupply(normalized),
    };
}

async function inflightOf(config: any, options: unknown) {
    const file = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'preflight', 'in-flight-inventory-bound.ts');
    if (!fs.existsSync(file)) throw new Error('this worktree has no in-flight inventory bound (src/crafting/preflight/in-flight-inventory-bound.ts)');
    const { inFlightInventoryBoundOf, checkInFlightInventoryBound, pickupAdmittedAtVisit } = await import(file);
    const { solidInputConservationOf } = await import(path.resolve(path.dirname(file), 'solid-input-conservation.ts'));
    const config_sha256 = canonicalSha(options === undefined ? config : { config, options });
    const normalized = deepFreeze(ConfigSchema.parse(config));
    const normalized_before = canonicalSha(normalized);
    const derived = blocked(() => inFlightInventoryBoundOf(normalized));
    const rows_before = canonicalSha(deepFreeze(derived.result));
    const conservation = solidInputConservationOf(normalized);
    const rows: any[] = derived.result.status === 'computed' ? derived.result.machines : [];
    const confirmations = { unchanged_setup: true, research_as_derived: true, complete_feeder_coverage: true, audited_pickup_gate: true, closed_history: true };
    const proposals: { proposal: any; expected: string; what: string }[] = [];
    const visits: { machine_id: number; input: any; visit: any; expected: string; what: string }[] = [];
    for (const row of rows.filter(it => it.status === 'awaiting_state')) {
        const hands = Object.fromEntries(row.incoming_arm_ids.map((id: number) => [String(id), null]));
        const stocks = (given: Record<string, string | number>) => Object.fromEntries(row.inputs.map((it: any) => [it.item.name, BigInt(given[it.item.name] ?? 0).toString()]));
        const add = (what: string, given: Record<string, string | number>, expected: string, even = false) => proposals.push({
            what, expected, proposal: { machine_id: row.machine_id, initial: { kind: 'empty' }, proposed: { stocks: stocks(given), hands }, confirmations,
                ...(even && { even_proof: { exclusively_even_deliveries: true } }) },
        });
        add('zero', {}, 'not_ruled_out');
        add('every input at its raw ceiling', Object.fromEntries(row.inputs.map((it: any) => [it.item.name, it.raw_ceiling])), 'not_ruled_out');
        for (const input of row.inputs) {
            add(`${input.item.name} one above its raw ceiling`, { [input.item.name]: (BigInt(input.raw_ceiling) + 1n).toString() }, 'ruled_out');
            if (input.even.eligible) {
                add(`${input.item.name} at its even ceiling, with the even proof`, { [input.item.name]: input.even.ceiling }, 'not_ruled_out', true);
                add(`${input.item.name} one above its even ceiling, with the even proof`, { [input.item.name]: (BigInt(input.even.ceiling) + 1n).toString() }, 'ruled_out', true);
            }
            const at = (what: string, stock: number, output: number, expected: string) =>
                visits.push({ machine_id: row.machine_id, input: input.item, visit: { item: input.item, stock, output }, expected, what });
            at('X = L − 1, O = B − 1', input.limit - 1, row.output_threshold - 1, 'admitted');
            at('X = L', input.limit, 0, 'blocked');
            at('O = B', 0, row.output_threshold, 'blocked');
        }
    }
    // the proposals go in as plain JSON with string counts; numbers are converted to bigint by the check's own validation
    const frozen = deepFreeze(proposals.map(it => ({ ...it, proposal: { ...it.proposal, proposed: { ...it.proposal.proposed,
        stocks: Object.fromEntries(Object.entries(it.proposal.proposed.stocks).map(([k, v]) => [k, BigInt(v as string)])) } } })));
    const proposals_before = canonicalSha(JSON.parse(JSON.stringify(frozen, (_k, v) => typeof v === 'bigint' ? `${v}n` : v)));
    const checked = blocked(() => frozen.map(it => ({ what: it.what, machine_id: it.proposal.machine_id, expected: it.expected,
        result: checkInFlightInventoryBound(derived.result, it.proposal) })));
    const proposals_after = canonicalSha(JSON.parse(JSON.stringify(frozen, (_k, v) => typeof v === 'bigint' ? `${v}n` : v)));
    const visited = blocked(() => visits.map(it => ({ ...it, result: pickupAdmittedAtVisit(rows.find(row => row.machine_id === it.machine_id), it.input, it.visit) })));
    return {
        config_sha256, calibration_ticks: calibration(),
        hashes: { normalized_before, normalized_after: canonicalSha(normalized), proposals_before, proposals_after, rows_before, rows_after: canonicalSha(derived.result) },
        native: { derive: { ...derived, result: undefined }, check: { ...checked, result: undefined }, visit: { ...visited, result: undefined } },
        in_flight: derived.result, conservation, checks: checked.result, visits: visited.result,
        stripped: withoutOutsideSupply(normalized),
    };
}

async function terminalCoverageScanOf(config: any, options: unknown) {
    const file = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'preflight', 'terminal-coverage.ts');
    const preflightFile = path.resolve(__dirname, '../../../..', 'src', 'crafting', 'preflight', 'verification-preflight.ts');
    if (!fs.existsSync(file)) throw new Error('this worktree has no terminal coverage (src/crafting/preflight/terminal-coverage.ts)');
    const { terminalCoverageOf } = await import(file);
    const { preflightOf } = await import(preflightFile);
    const config_sha256 = canonicalSha(options === undefined ? config : { config, options });
    const submitted_before = canonicalSha(config);
    deepFreeze(config);
    const normalized = deepFreeze(ConfigSchema.parse(config));
    const normalized_before = canonicalSha(normalized);
    const via_preflight = blocked(() => preflightOf(config));
    const direct = blocked(() => terminalCoverageOf(normalized));
    return {
        config_sha256, calibration_ticks: calibration(),
        hashes: { submitted_before, submitted_after: canonicalSha(config), normalized_before, normalized_after: canonicalSha(normalized) },
        native: { preflight: { ...via_preflight, result: undefined }, direct: { ...direct, result: undefined } },
        matches_preflight: canonicalSha(via_preflight.result?.terminal_coverage) === canonicalSha(direct.result),
        terminal_coverage: direct.result,
    };
}

function publishedOf(config: any, options: Record<string, unknown> | undefined) {
    const events: any[] = [];
    let ticks: any;
    const close = openNativeSession();
    let generated: any;
    try {
        // the maker log is a published sink: its `ticks` event counts the generation's ticks, and a build with native Find
        // (CLOCK_FIND_PREVIEW) emits its find_* events there; master emits none
        generated = generateClockAlternatives(config, { logger: quiet, ...options, maker_log: (event: any) => {
            if (event?.event === 'ticks') ticks = event;
            else if (typeof event?.event === 'string' && event.event.startsWith('find_')) events.push(event);
        } } as any);
    } finally {
        close();
    }
    const alternatives = generated.alternatives.map((a: any) => {
        const exported = a.result.subtick ?? a.result;
        const check = a.result.stability_check;
        return { id: a.id, holds: check?.as_built?.holds ?? check?.holds ?? null, clock_sha256: sha(clockIdentity(exported)), windows_sha256: sha(a.result.clock_windows),
            checked_lanes_sha256: canonicalSha(a.checked_lanes ?? null), checked_lanes: a.checked_lanes ?? null };
    });
    return {
        config_sha256: canonicalSha(options === undefined ? config : { config, options }),
        selected_index: generated.selected_index, why_not_stable: generated.why_not_stable ?? null,
        ticks: ticks === undefined ? null : ticks.rows.reduce((sum: number, row: any) => sum + row.ticks, 0),
        find_events: events,
        alternatives,
        ...('preflight' in generated && { preflight: generated.preflight }),
    };
}

test.skipIf(!OUT)('preflight scan', async () => {
    fs.mkdirSync(OUT!, { recursive: true });
    const jobs = (await loadJobs()).sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
    if (SHARD === 1) fs.writeFileSync(path.join(OUT!, '_jobs.json'), JSON.stringify(jobs.map(keyOf)));
    for (const [index, job] of jobs.entries()) {
        if (index % SHARDS !== SHARD - 1) continue;
        const key = keyOf(job);
        const started = Date.now();
        let body: object;
        try {
            const config = await job.config();
            body = MODE === 'published' ? publishedOf(config, job.options as any)
                : MODE === 'conservation' ? await conservationOf(config, job.options)
                : MODE === 'inflight' ? await inflightOf(config, job.options)
                : MODE === 'terminal_coverage' ? await terminalCoverageScanOf(config, job.options)
                : await obligationsOf(config, job.options);
        } catch (error: any) {
            body = { error: `${error?.name}: ${error?.message}` };
        }
        const tmp = path.join(OUT!, `.${key}.json.${process.pid}.tmp`);
        fs.writeFileSync(tmp, JSON.stringify({ key, mode: MODE, seconds: (Date.now() - started) / 1000, ...body }));
        fs.renameSync(tmp, path.join(OUT!, `${key}.json`));
    }
}, 24 * 3600_000);
