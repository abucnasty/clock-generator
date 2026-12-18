#!/usr/bin/env node
'use strict';
/**
 * Regenerate `src/crafting/fixtures/historical-transition-values.json.zst` through the same generation path that
 * `src/crafting/sequence/state-transition-history.test.ts` reads, and report every moved run and transition.
 *
 * Usage (from clock-generator/, after `npm run build` and `npm run build:core-addon`):
 *   node scripts/refresh-transition-history.js            # regenerate and write the archive
 *   node scripts/refresh-transition-history.js --dry-run  # report differences without writing
 *   node scripts/refresh-transition-history.js --report <path.json>
 */
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { ROOT, dist, quiet } = require('./lib.js');
const { readCommittedJson, writeCommitted } = require('../tests/committed-data.cjs');

const FIXTURE = path.join(ROOT, 'src/crafting/fixtures/historical-transition-values.json.zst');

function decodeArchive(archive) {
    const { decodeCorpus } = dist('crafting/plan/run-corpus.js');
    const values = [];
    for (const [kind, ...fields] of archive.nodes) {
        if (kind === 'array') values.push(fields.map(i => values[i]));
        else if (kind === 'object') {
            const value = {};
            for (let i = 0; i < fields.length; i += 2) value[fields[i]] = values[fields[i + 1]];
            values.push(value);
        } else if (kind === 'scalar') values.push(decodeCorpus(JSON.stringify(fields[0])));
        else throw new Error(`Unknown transition fixture node ${kind}`);
    }
    const decoded = {};
    for (const [name, rowIndices] of Object.entries(archive.rows)) {
        decoded[name] = rowIndices.map(i => values[i]);
    }
    return decoded;
}

function encodeArchive(meta, inputs, runsByJob) {
    const { encodeCorpus } = dist('crafting/plan/run-corpus.js');
    const nodes = [];
    const indexByKey = new Map();

    function addNode(node) {
        const key = JSON.stringify(node);
        const existing = indexByKey.get(key);
        if (existing !== undefined) return existing;
        const idx = nodes.length;
        nodes.push(node);
        indexByKey.set(key, idx);
        return idx;
    }

    function intern(value) {
        if (value === null || typeof value !== 'object') {
            const encoded = encodeCorpus(value);
            if (encoded.live.length > 0) throw new Error(`Non-plain value at ${encoded.live[0]}`);
            return addNode(['scalar', JSON.parse(encoded.text)]);
        }
        if (Array.isArray(value)) {
            return addNode(['array', ...value.map(intern)]);
        }
        const fields = [];
        for (const key of Object.keys(value).sort()) {
            if (value[key] === undefined) continue;
            fields.push(key, intern(value[key]));
        }
        return addNode(['object', ...fields]);
    }

    const rows = {};
    for (const [name, list] of Object.entries(runsByJob)) {
        rows[name] = list.map(intern);
    }
    return { source: meta.source, schedule_source: meta.schedule_source, inputs, rows, nodes };
}

function historicalStates(history) {
    const isWorkingOrWaiting = state => state === 'working' || state === 'waiting_for_space_in_destination';
    return {
        ...history,
        entities: history.entities.map(entity => {
            if (entity.entity_type !== 'drill') return entity;
            const enabled = state => isWorkingOrWaiting(state) ? 'working' : state;
            const initial = enabled(entity.initial_factorio_state);
            const factorio_states = [];
            for (const entry of entity.factorio_states) {
                const state = enabled(entry.state);
                const last = factorio_states.at(-1);
                if (state === (last?.state ?? initial)) {
                    if (last) last.duration_ticks += entry.duration_ticks;
                } else factorio_states.push({ ...entry, state });
            }
            return { ...entity, initial_factorio_state: initial, factorio_states };
        }),
    };
}

function stripUndefined(value) {
    if (Array.isArray(value)) return value.map(stripUndefined);
    if (value !== null && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (v !== undefined) out[k] = stripUndefined(v);
        }
        return out;
    }
    return value;
}

function diffHistories(oldRuns, newRuns) {
    const diffs = [];
    const maxLen = Math.max(oldRuns.length, newRuns.length);
    for (let runIndex = 0; runIndex < maxLen; runIndex++) {
        const before = oldRuns[runIndex];
        const after = newRuns[runIndex];
        if (!before || !after) {
            diffs.push({ run: runIndex, kind: !before ? 'added' : 'removed' });
            continue;
        }
        const hBefore = stripUndefined(historicalStates(before));
        const hAfter = stripUndefined(historicalStates(after));
        if (isDeepStrictEqual(hBefore, hAfter)) continue;
        const entityChanges = [];
        // a run lists only the entities with a history, so an entity that gains or loses its history shifts the others:
        // pair the entities by id, not by place
        const beforeById = new Map(hBefore.entities.map(entity => [entity.entity_id, entity]));
        const afterById = new Map(hAfter.entities.map(entity => [entity.entity_id, entity]));
        const ids = [...new Set([...hAfter.entities, ...hBefore.entities].map(entity => entity.entity_id))];
        for (const id of ids) {
            const eb = beforeById.get(id);
            const ea = afterById.get(id);
            if (isDeepStrictEqual(eb, ea)) continue;
            const transitions = [];
            const tb = eb?.transitions ?? [];
            const ta = ea?.transitions ?? [];
            const maxT = Math.max(tb.length, ta.length);
            for (let ti = 0; ti < maxT; ti++) {
                if (!isDeepStrictEqual(tb[ti], ta[ti])) {
                    transitions.push({ index: ti, before: tb[ti] ?? null, after: ta[ti] ?? null });
                }
            }
            const factorioStates = [];
            const fb = eb?.factorio_states ?? [];
            const fa = ea?.factorio_states ?? [];
            const maxF = Math.max(fb.length, fa.length);
            for (let fi = 0; fi < maxF; fi++) {
                if (!isDeepStrictEqual(fb[fi], fa[fi])) {
                    factorioStates.push({ index: fi, before: fb[fi] ?? null, after: fa[fi] ?? null });
                }
            }
            entityChanges.push({
                entity_id: ea?.entity_id ?? eb?.entity_id,
                entity_type: ea?.entity_type ?? eb?.entity_type,
                initial_status: eb?.initial_status !== ea?.initial_status ? { before: eb?.initial_status, after: ea?.initial_status } : undefined,
                initial_factorio_state: eb?.initial_factorio_state !== ea?.initial_factorio_state
                    ? { before: eb?.initial_factorio_state, after: ea?.initial_factorio_state } : undefined,
                transitions,
                factorio_states: factorioStates,
            });
        }
        diffs.push({
            run: runIndex,
            total_ticks: before.total_ticks !== after.total_ticks ? { before: before.total_ticks, after: after.total_ticks } : undefined,
            entities: entityChanges,
        });
    }
    return diffs;
}

function trackUnarchivedRequests() {
    const { planningPeriodOf } = dist('config/planning-period.js');
    const makers = dist('crafting/maker-log.js');
    const generation = dist('crafting/generate-clock.js');
    const { TIGHTEN_SELECTED_MAKER } = dist('crafting/tighten-selected-task.js');
    const regionLayer = dist('crafting/region-layer.js');

    let unarchived = false;
    function outsideArchive(work) {
        const previous = unarchived;
        unarchived = true;
        try { return work(); } finally { unarchived = previous; }
    }

    const origTimedMaker = makers.timedMaker;
    makers.timedMaker = (id, work) =>
        (/^lcm-\d+$/.test(id) || id === TIGHTEN_SELECTED_MAKER) ? outsideArchive(() => origTimedMaker(id, work)) : origTimedMaker(id, work);

    const origGenerate = generation.generateClockForConfig;
    generation.generateClockForConfig = (config, options) => {
        const overrides = config.overrides;
        const tiling = planningPeriodOf(config) !== undefined && overrides?.terminal_swing_count !== undefined
            && overrides?.derive_clock_windows === false && options?.verify_as_built === false
            && options.lane_hand_room === 'always' && options.fuel_consumption_view === false && options.modulo_blueprint === false;
        return tiling ? outsideArchive(() => origGenerate(config, options)) : origGenerate(config, options);
    };

    const origLift = regionLayer.liftedClockOf;
    regionLayer.liftedClockOf = (...args) =>
        /_lcm_\d+$/.test(args[3].id) ? outsideArchive(() => origLift(...args)) : origLift(...args);

    return {
        active: () => unarchived,
        restore() {
            regionLayer.liftedClockOf = origLift;
            generation.generateClockForConfig = origGenerate;
            makers.timedMaker = origTimedMaker;
        },
    };
}

function askingMembers(backend, members, read, body, matches) {
    const original = backend.core;
    backend.core = {
        run(request) {
            const asked = JSON.parse(request);
            if (matches && !matches(asked)) return original.run(request);
            const answer = JSON.parse(original.run(JSON.stringify({ ...asked, members: { ...asked.members, ...members } })));
            if (answer.ok) {
                read(answer, asked);
                for (const member of Object.keys(members)) if (!asked.members?.[member]) delete answer[member];
            }
            return JSON.stringify(answer);
        },
    };
    try { return body(); } finally { backend.core = original; }
}

async function main() {
    const argv = process.argv.slice(2);
    const dryRun = argv.includes('--dry-run');
    const reportFlag = argv.indexOf('--report');
    const reportPath = reportFlag >= 0 ? argv[reportFlag + 1] : undefined;

    const { config_paths } = dist('config/config-paths.js');
    const { loadConfigFromFile } = dist('config/loader.js');
    const { withUnstatedLaneEnds } = dist('entities/traits/lane-ends.js');
    const { generateClockAlternatives } = dist('crafting/alternatives.js');
    const { runBuild } = dist('crafting/plan/unclocked-run.js');
    const rank = dist('crafting/rank.js');
    const { expandStateTransitionHistory } = dist('crafting/sequence/compact-history.js');
    const coreResult = dist('crafting/plan/core-result.js');
    const backendMod = dist('crafting/plan/run-backend.js');
    const { createEntityRegistryFromConfig } = dist('crafting/sequence/config-registry.js');
    const { decodeCorpus, encodeCorpus } = dist('crafting/plan/run-corpus.js');
    const { loadCore, openCoreJob } = dist('core-node.js');
    const { registerOutputLinesPreflight } = dist('config/output-lines-plan.js');

    const addon = path.resolve(process.env.CLOCK_CORE_ADDON ?? path.join(ROOT, '../clock-generator-core/target/engine-node.node'));
    if (!fs.existsSync(addon)) throw new Error(`Missing core add-on at ${addon}: run npm run build:core-addon first`);
    const job = openCoreJob(loadCore(addon));
    backendMod.installRunBackend({ core: job.call });
    registerOutputLinesPreflight();

    try {
        const existing = readCommittedJson(FIXTURE);
        const oldByJob = decodeArchive(existing);
        const newByJob = {};
        const inputs = {};

        const jobs = [
            [config_paths.AUTOMATION_SCIENCE_240, false],
            [config_paths.LOGISTIC_SCIENCE_240, false],
            [config_paths.GRENADE_240_FILLS_BELT_EXACTLY, false],
            [config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT, false],
            [config_paths.UTILITY_SCIENCE_120, true],
        ];

        for (const [configPath, backed] of jobs) {
            const config = await loadConfigFromFile(configPath);
            const name = path.basename(configPath);
            const built = backed ? withUnstatedLaneEnds(config, 'dead_end') : config;
            inputs[name] = JSON.parse(encodeCorpus({ config: built, options: { logger: 'quiet' } }).text);
            const collected = [];
            let pending;
            const registries = new Map();
            const archive = trackUnarchivedRequests();
            const origRegionNeeded = rank.regionSearchIsNeeded;
            if (configPath === config_paths.GRENADE_240_FILLS_BELT_EXACTLY) {
                rank.regionSearchIsNeeded = () => true;
            }
            const origLadder = backendMod.ladderLaneRun;
            backendMod.ladderLaneRun = (parts, judge) => {
                try {
                    const result = origLadder(parts, judge);
                    if (!archive.active() && pending) collected.push(expandStateTransitionHistory(pending));
                    return result;
                } finally {
                    pending = undefined;
                }
            };
            try {
                askingMembers(backendMod.currentRunBackend(), { transitions: true }, (answer, request) => {
                    if (!answer.transitions || answer.transitions.refused) return;
                    if (request.members?.final_history && !request.members.transitions) return;
                    const options = JSON.parse(request.options);
                    if (request.members?.timeline_recording && options.timeline_recording?.max_ticks === 0) return;
                    let registry = registries.get(request.config);
                    if (!registry) {
                        registry = createEntityRegistryFromConfig(decodeCorpus(request.config));
                        registries.set(request.config, registry);
                    }
                    const sealed = coreResult.transitionsOf(registry, answer.transitions);
                    if (request.copies && options.go_on_at) pending = sealed;
                    else collected.push(expandStateTransitionHistory(sealed));
                }, () => generateClockAlternatives(built, { logger: quiet, confirmation_cut: false, time_study_hand_room_outside: true }), request => {
                    if (archive.active()) return false;
                    const { detect_repeat, observation_ticks, disturbance_trial, prove_repeat_cycles } = JSON.parse(request.options);
                    if (disturbance_trial?.recover_to_certificate !== undefined || prove_repeat_cycles !== undefined) return false;
                    return detect_repeat !== false || observation_ticks === undefined;
                });
            } finally {
                backendMod.ladderLaneRun = origLadder;
                rank.regionSearchIsNeeded = origRegionNeeded;
                archive.restore();
            }
            if (pending !== undefined) throw new Error(`${name}: leftover pending ladder history`);
            newByJob[name] = collected;
        }

        const emConfig = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_330);
        inputs.electromagnetic = JSON.parse(encodeCorpus({
            config: emConfig,
            options: [{ logger: 'quiet', simulate_window_cycles: 2 }, { logger: 'quiet', factorio_states: false }],
        }).text);
        newByJob.electromagnetic = [
            runBuild(emConfig, { logger: quiet, simulate_window_cycles: 2 }),
            runBuild(emConfig, { logger: quiet, factorio_states: false }),
        ].map(run => expandStateTransitionHistory(run.state_transition_history));

        const report = {};
        let totalChangedRuns = 0;
        for (const name of Object.keys(newByJob)) {
            const diffs = diffHistories(oldByJob[name] ?? [], newByJob[name]);
            report[name] = { old_runs: (oldByJob[name] ?? []).length, new_runs: newByJob[name].length, changed_runs: diffs.length, diffs };
            totalChangedRuns += diffs.length;
            console.log(`${name}: ${newByJob[name].length} runs (was ${(oldByJob[name] ?? []).length}), ${diffs.length} changed`);
            for (const d of diffs) {
                for (const e of d.entities ?? []) {
                    for (const t of e.transitions) {
                        console.log(`  run ${d.run} ${e.entity_id} transition[${t.index}]: ${JSON.stringify(t.before)} -> ${JSON.stringify(t.after)}`);
                    }
                    for (const f of e.factorio_states) {
                        console.log(`  run ${d.run} ${e.entity_id} factorio_state[${f.index}]: ${JSON.stringify(f.before)} -> ${JSON.stringify(f.after)}`);
                    }
                }
            }
        }
        if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');

        if (!dryRun) {
            const nextArchive = encodeArchive(existing, inputs, newByJob);
            writeCommitted(FIXTURE, JSON.stringify(nextArchive));
            console.log(`Wrote ${FIXTURE} (${nextArchive.nodes.length} nodes, ${totalChangedRuns} changed runs).`);
        } else {
            console.log(`Dry run: ${totalChangedRuns} changed runs.`);
        }
    } finally {
        backendMod.installRunBackend(undefined);
        job.close();
    }
}

main().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
