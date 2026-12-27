const path = require("path"), fs = require("fs");
const REPO = process.env.CLOCK_GENERATOR_ROOT;
const INVOKED_FROM = process.cwd();
const { dist, quiet, loadSample, sampleKeys } = require(path.join(REPO, "scripts/lib.js"));
const Fraction = dist("data-types/fraction.js").default;
const { fraction } = dist("data-types/fraction.js");
const { runAlternativeOf } = dist("crafting/alternatives/alternatives-run-one.js");
const { finishedClock, marginFailureOf, marginText } = dist("crafting/candidates/finished-clock.js");
const { unclockedRun } = dist("crafting/plan/unclocked-run-build.js");
const { withRunMemo } = dist("crafting/plan/run-memo.js");
const { withBuildFeeders } = dist("crafting/shared-lanes/copies-verdict.js");
const { withBuildRegions, buildRegionsOf } = dist("crafting/graph/build-regions.js");
const { withoutOutsideSupply } = dist("config/outside-supply.js");
const { withPlanningPeriod } = dist("config/planning-period.js");
const { withInternalTerminalSwingCount, withOutputWaitEvidence } = dist("crafting/generate/output-swing-pass.js");
const { windowMap } = dist("crafting/installation/index.js");
const { OutputCyclePlan } = dist("crafting/sequence/cycle/output-cycle.js");
const { EntityTransferCountMap } = dist("crafting/sequence/cycle/swing-counts.js");
const { createEntityRegistryFromConfig } = dist("crafting/sequence/config-registry.js");
const { ignoredLcmItemsOf } = dist("crafting/plan/allocation/composition.js");
const { composedPeriod } = dist("config/setpoint-rate.js");
const { TargetProductionRate } = dist("crafting/generate/target-production-rate.js");
const { runClockOnBuild, withStartPhaseProof, withExportedWiring } = dist("crafting/trial/trial-core.js");
const { fractionalSwingsOf } = dist("crafting/plan/unclocked-run-types.js");
const { wakeUpsOfStock } = dist("crafting/wake-ups/wake-ups.js");
const { inserterEnds } = dist("crafting/wake-ups/inserter-counters.js");
const { verifiedCheck } = dist("crafting/trial/trial-as-built.js");
const { LOOP_WINDOW_CHECK_TICKS } = dist("crafting/trial/trial-long-run.js");
const { AS_BUILT_START_PHASES } = dist("crafting/trial/trial-core.js");
const { alwaysEnabledInserters, loopInserters } = dist("crafting/sequence/unplanned-inserter-clock.js");
const { itemLabel } = dist("data/item-ref.js");
const { finishedClockOf } = dist("crafting/trial/selected-clock-check.js"), { runCheckSelectedTask } = dist("crafting/alternatives/selected-check-task.js");
const selectedCheck = (config, listed) => { const clock = finishedClockOf(listed); return clock === undefined ? { answer: "not checked" } : runCheckSelectedTask(GIVEN.get(config) ?? config, clock, { logger: quiet }); };
const collecting = () => { const lines = []; const push = (...a) => { lines.push(a.map(String).join(" ")); };
    return { lines, log: push, info: push, warn: push, error: push, debug() { } }; };
async function loadJob(name) {
    const key = name.replace(/^config-/, "");
    const given = await loadSample(key.endsWith(".json") ? path.resolve(INVOKED_FROM, key) : key);
    const config = withoutOutsideSupply(given);
    GIVEN.set(config, given);
    return { name: key, config, given, record: recordOf(key) };
}
const GIVEN = new WeakMap();
function recordOf(name) {
    const file = path.join(REPO, "record", `config-${name}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}
function inGeneration(config, work) {
    const given = GIVEN.get(config) ?? config;
    return withRunMemo(() => withBuildFeeders(given, () => withBuildRegions(buildRegionsOf(config), () => withOutputWaitEvidence(config, work))));
}
const entityId = id => /^\d+$/.test(String(id)) ? `inserter:${id}` : id;
const inserterIds = config => config.inserters.map((it, index) => `inserter:${it.id ?? index + 1}`);
const ratioText = r => r.denominator === 1 ? `${r.numerator}` : `${r.numerator}/${r.denominator}`;
function ratioOf(value) {
    if (typeof value === "object" && value !== null) return reduced(value.numerator, value.denominator);
    if (typeof value === "string") {
        const [n, d = "1"] = value.split("/").map(Number);
        if (Number.isInteger(n) && Number.isInteger(Number(d))) return reduced(n, Number(d));
        value = Number(value);
    }
    if (!Number.isFinite(value) || value <= 0) throw new Error(`Not a window cycle: ${value}`);
    for (let d = 1; d <= 1000; d++) if (Math.abs(value * d - Math.round(value * d)) < 1e-6 * d) return reduced(Math.round(value * d), d);
    for (let d = 1001; d <= 20000; d++) if (Math.abs(value * d - Math.round(value * d)) <= 4 * Number.EPSILON * value * d) return reduced(Math.round(value * d), d);
    throw new Error(`${value} is no ratio of a denominator to 20000: give it as "p/q"`);
}
function reduced(n, d) { let [a, b] = [n, d]; while (b) [a, b] = [b, a % b]; return { numerator: n / a, denominator: d / a }; }
function normalise(windows) {
    const out = {};
    for (const [id, ranges] of Object.entries(windows)) {
        const list = typeof ranges === "string" ? (ranges === "" ? [] : ranges.split(",").map(text => {
            const [, start, end] = /^(-?[\d.]+)-(-?[\d.]+)$/.exec(text.trim()) ?? [];
            if (start === undefined) throw new Error(`${id}: not a window: ${text}`);
            return { start: Number(start), end: Number(end) };
        })) : ranges.map(it => Array.isArray(it) ? { start: it[0], end: it[1] } : { start: it.start, end: it.end });
        if (list.length === 0 && typeof ranges !== "string") throw new Error(`${id}: an empty window list says nothing; name it in always_on or in always_off`);
        if (list.length > 0) out[entityId(id)] = list;
    }
    return out;
}
function periodsOf(config, max_swings = 24) {
    const rows = [];
    for (let swings = 1; swings <= max_swings; swings++) {
        try {
            const candidate = withInternalTerminalSwingCount(config, swings);
            const target = TargetProductionRate.fromConfig(candidate.setpoint);
            const cycle = OutputCyclePlan.create(target, createEntityRegistryFromConfig(candidate), candidate, fraction(swings), candidate.overrides);
            const ignored = ignoredLcmItemsOf(cycle);
            const cycles = EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
            const one = composedPeriod(cycle.total_duration_ticks, 1, target.exact_setpoint);
            rows.push({ swings, cycle: { numerator: one.get_numerator, denominator: one.get_denominator }, whole_hands_cycles: cycles,
                whole_hands_ticks: one.get_numerator * cycles / one.get_denominator });
        } catch (error) { rows.push({ swings, error: error.message.split("\n")[0] }); }
    }
    return rows;
}
const PLANS = new WeakMap();
function planFor(config, window_cycle, hint = {}) {
    const wanted = ratioOf(window_cycle);
    const cache = PLANS.get(config) ?? new Map(); PLANS.set(config, cache);
    const key = JSON.stringify([wanted, hint]);
    if (cache.has(key)) { const kept = cache.get(key); if (kept instanceof Error) throw kept; return kept; }
    const base = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const tried = [];
    const attempt = (planned, options, note) => {
        try {
            const plan = unclockedRun(planned, { logger: quiet, ...options });
            const { ticks, exact_ticks } = plan.run.duration;
            const got = exact_ticks ? reduced(exact_ticks.numerator, exact_ticks.denominator) : ratioOf(ticks);
            if (got.numerator === wanted.numerator && got.denominator === wanted.denominator)
                return { plan, planned, fractional: options.fractional_swings === true, swings: plan.run.used_terminal_swing_count, lcm: plan.run.recipe_lcm, note };
            tried.push(`${note}: ${ratioText(got)} ticks`);
        } catch (error) { tried.push(`${note}: ${error.message.split("\n")[0]}`); }
        return null;
    };
    let made = null;
    const forced = hint.swings !== undefined || hint.lcm !== undefined || hint.fractional !== undefined;
    if (hint.fractional) {
        const planned = hint.swings === undefined ? base : withInternalTerminalSwingCount(base, hint.swings);
        made = attempt(hint.lcm === undefined ? planned : withPlanningPeriod(planned, hint.lcm), { fractional_swings: true }, "fractional swings");
    } else {
        if (!forced) made = attempt(base, {}, "the generator's own count");
        if (made === null) {
            const fits = periodsOf(config, Math.max(24, hint.swings ?? 0)).flatMap(row => {
                if (row.error || (hint.swings !== undefined && row.swings !== hint.swings)) return [];
                const lcm = wanted.numerator * row.cycle.denominator / (wanted.denominator * row.cycle.numerator);
                return Math.abs(lcm - Math.round(lcm)) > 1e-9 || lcm < 0.5 || (hint.lcm !== undefined && hint.lcm !== Math.round(lcm)) ? []
                    : [{ swings: row.swings, lcm: Math.round(lcm), whole: Math.round(lcm) % row.whole_hands_cycles === 0, natural: Math.round(lcm) === row.whole_hands_cycles }];
            }).sort((a, b) => b.natural - a.natural || b.whole - a.whole || a.swings - b.swings);
            for (const fit of fits.slice(0, 6)) {
                const counted = withInternalTerminalSwingCount(base, fit.swings);
                made = attempt(fit.natural ? counted : withPlanningPeriod(counted, fit.lcm), {}, `${fit.swings} output swings x ${fit.lcm} cycles`);
                if (made !== null) { made.whole_hands = fit.whole; break; }
            }
        }
        if (made === null && !forced) made = attempt(base, { fractional_swings: true }, "fractional swings");
    }
    if (made === null && forced) {
        const other = planFor(config, window_cycle);
        made = { ...other, note: `${other.note} (the plan asked for gives another window cycle: ${tried.join("; ")})` };
    }
    if (made === null) {
        const cycles = [...new Set(periodsOf(config, 4).filter(it => it.cycle).map(it => `${it.swings} swings ${ratioText(it.cycle)}`))].join(", ");
        const error = new Error(`The engine plans no window cycle of ${ratioText(wanted)} ticks here (a whole number of output cycles is needed; one output cycle: ${cycles}). Tried: ${tried.join("; ") || "no count fits"}`);
        cache.set(key, error);
        throw error;
    }
    if (cache.size > 40) cache.clear();
    cache.set(key, made);
    return made;
}
const reasonsOf = (as_built, expected) => {
    const out = [];
    if (!as_built || as_built.holds) return out;
    const [check, where] = as_built.first_check_failed ? ["first_window_cycle", "in its first window cycle after the warm-up"]
        : as_built.failed_pickup_phases !== undefined ? ["belt_phase", `from belt phases ${JSON.stringify(as_built.failed_pickup_phases)}`]
        : as_built.failed_start_offset ? ["start_phase", `with the clock started ${as_built.failed_start_offset} ticks on`] : ["long_run", "over the long run"];
    out.push({ check, items_per_window_cycle: as_built.actual_output_items, detail: `made ${as_built.actual_output_items} of ${expected} items a window cycle ${where}`,
        ...(as_built.output_reason && { output_reason: as_built.output_reason }) });
    if (as_built.export_shortfalls) out.push({ check: "export_belt", detail: JSON.stringify(as_built.export_shortfalls) });
    if (as_built.full_output_chests) out.push({ check: "full_output_chest", detail: JSON.stringify(as_built.full_output_chests) });
    return out;
};
function madeClock(config, clock, through) {
    const given = normalise(clock.windows);
    const ids = new Set([...inserterIds(config), ...(config.drills?.configs ?? []).map(it => `drill:${it.id}`)]);
    const unknown = [...Object.keys(given), ...(clock.always_on ?? []).map(entityId), ...(clock.always_off ?? []).map(entityId)].filter(id => !ids.has(id));
    if (unknown.length > 0) throw new Error(`No such entity: ${unknown.join(", ")}. There are: ${[...ids].join(", ")}`);
    const both = (clock.always_on ?? []).map(entityId).filter(id => given[id] || (clock.always_off ?? []).map(entityId).includes(id));
    if (both.length > 0) throw new Error(`always_on and given windows both: ${both.join(", ")}`);
    const planned = planFor(config, clock.window_cycle_ticks, clock.plan);
    const { plan } = planned;
    const ticks = plan.run.duration.ticks;
    const windows = { ...given, ...Object.fromEntries((clock.always_off ?? []).map(id => [entityId(id), [{ start: Math.floor(ticks) + 1, end: Math.floor(ticks) }]])) };
    const odd_windows = [];
    for (const [id, ranges] of Object.entries(given)) for (const { start, end } of ranges) {
        if (!(start >= 0) || !Number.isFinite(end)) throw new Error(`${id}: window ${start}-${end}: split a window that wraps in two, inside 0..${ticks - 1}`);
        if (end < start || start >= ticks) odd_windows.push(`${id} ${start}-${end} never opens`);
        else if (end >= ticks) odd_windows.push(`${id} ${start}-${end} ends past the cycle's last tick`);
    }
    const left_open = new Map(inserterIds(config).filter(id => !windows[id]).map(id => [id, { kind: "full-duty-cycle", window_cycle_ticks: ticks }]));
    const map = windowMap(windows);
    const registry = plan.run.entity_registry;
    const in_loop = loopInserters(registry).map(it => it.entity_id.id).filter(id => windows[id]);
    const loop_ids = [...new Set([...alwaysEnabledInserters(registry).map(it => it.entity_id.id).filter(id => windows[id]), ...in_loop])];
    const loop_run = loop_ids.length === 0 || clock.loop_check === false ? null : verifiedCheck("loop", plan.config, map, plan.run.duration.exact_ticks ?? ticks, quiet, AS_BUILT_START_PHASES,
        undefined, LOOP_WINDOW_CHECK_TICKS, undefined, false, "wake-ups", fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks), through);
    let made = finishedClock(plan, map, [], { logger: quiet, loop_windows: false, fuel_consumption_view: clock.fuel_view === true, modulo_blueprint: false }, left_open, undefined,
        { ...(through === "long-run" && { through }), ...(loop_run?.check.holds && { verified: { windows: map, run: loop_run } }) });
    if (loop_run !== null) made = { ...made, loop_windows: { inserter_ids: loop_ids, window_count_without_loop_windows: 0, ...(in_loop.length > 0 && { in_loop_ids: in_loop }) },
        ...(!loop_run.check.holds && { stability_check: { ...made.stability_check, holds: false, as_built: loop_run.check } }) };
    const judged = made.clock_windows;
    const changed = Object.keys({ ...judged, ...windows }).filter(id => JSON.stringify(judged[id] ?? []) !== JSON.stringify(windows[id] ?? []));
    return { windows, planned, plan, made, changed, odd_windows };
}
function scoreWindows(config, clock, options = {}) {
    const { full = true, margin = false, proof = false, merge = false, settle = true } = options;
    const started = process.hrtime.bigint();
    const seconds = () => Number(process.hrtime.bigint() - started) / 1e9;
    const window_count = Object.values(normalise(clock.windows)).reduce((sum, it) => sum + it.length, 0);
    const failed = error => ({ holds: false, rate: null, verdict: "error", wake_ups_per_minute: null, wake_ups_by_inserter: {}, window_count,
        seconds: seconds(), failures: [{ check: "error", detail: error.message }], checks_not_reused: CHECKS_NOT_REUSED });
    try {
        const proves = proof && ratioOf(clock.window_cycle_ticks).denominator === 1;
        return inGeneration(config, () => withStartPhaseProof(proves, () => {
            const { windows, planned, plan, made, changed, odd_windows } = madeClock(config, clock, full ? "starts" : "long-run");
            const copies = config.setpoint.copies ?? 1;
            const base = { window_count, ...(proof && !proves && { proof_skipped: "a fractional window cycle: the dozen start phases were checked" }), plan: { swings: planned.swings, output_cycles: planned.lcm, fractional: planned.fractional, how: planned.note },
                expected_items_per_window_cycle: made.stability_check.expected_output_items, target_per_second: Number(rateNumber(config)),
                ...(odd_windows.length > 0 && { odd_windows }),
                ...(changed.length > 0 && { windows_changed_by_engine: Object.fromEntries(changed.map(id => [id, made.clock_windows[id] ?? null])) }) };
            const byInserter = as_built => Object.fromEntries((as_built?.wake_ups?.inserters ?? []).map(it => [it.inserter_id, it.wake_ups_per_minute]));
            const marginOf = holds => {
                if (!margin || !holds) return {};
                const failure = marginFailureOf(plan, windowMap(windows), plan.run.duration.ticks);
                return { margin_ok: failure === null, ...(failure !== null && { margin_failure: marginText(failure) }) };
            };
            if (!full) {
                const as_built = made.stability_check.as_built;
                return { holds: as_built.holds, rate: as_built.actual_output_items * 60 / plan.run.duration.ticks * copies,
                    verdict: as_built.holds ? "holds (quick)" : "unstable", wake_ups_per_minute: as_built.wake_ups?.wake_ups_per_minute ?? null,
                    wake_ups_by_inserter: byInserter(as_built), long_run_proven: as_built.long_run_proven ?? null, ...base, ...marginOf(as_built.holds),
                    seconds: seconds(), failures: reasonsOf(as_built, made.stability_check.expected_output_items), checks_not_reused: ["QUICK: start phases, trials and copies were NOT checked", ...CHECKS_NOT_REUSED] };
            }
            const result = merge ? made : { ...made, blueprint: { ...made.blueprint } };
            const log = collecting(), not_made = [];
            const run = runAlternativeOf({ id: "swarm", label: "Swarm clock", description: "", strategy: "batched_swings",
                ...(planned.note.startsWith("the generator's own count") || planned.fractional ? {} : { planned_on: planned.planned }), run: () => result },
                config, log, undefined, undefined, undefined, it => not_made.push(it.reason), settle ? undefined : false);
            if (run === null) throw new Error(not_made.join("; ") || log.lines.at(-1) || "not made");
            const [listed] = run.alternatives, { assessment } = listed, as_built = listed.result.stability_check.as_built;
            const trial = assessment.disturbance_trial, lanes = assessment.shared_lane_losses ?? [];
            const failures = [...reasonsOf(made.stability_check.as_built, made.stability_check.expected_output_items),
                ...lanes.map(it => ({ check: "shared_lane", detail: JSON.stringify(it) })),
                ...(trial && !trial.survives ? trial.broken_by.map(it => ({ check: "disturbance_trial", detail: it })) : []),
                ...(assessment.disturbance_trial_not_tried ? [{ check: "disturbance_trial_not_tried", detail: assessment.disturbance_trial_not_tried }] : [])];
            const merged = run.merged_windows?.[0];
            if (options.onListed) options.onListed(listed);
            return { holds: assessment.holds, rate: assessment.items_per_second, verdict: listed.verdict, wake_ups_per_minute: assessment.wake_ups_per_minute,
                wake_ups_by_inserter: byInserter(as_built),
                wake_ups_cold_start: as_built?.wake_ups?.wake_ups_per_minute ?? null, wake_ups_is_mean_over_starts: assessment.wake_ups_from_starts !== undefined,
                signals_per_minute: assessment.signals_per_minute, deciders: listed.deciders, ranking_window_count: listed.ranking_window_count, recovery_window_cycles: trial?.recovered_after_window_cycles ?? null,
                recovery_ticks: trial?.recovered_after_ticks ?? null, copies_tried: trial?.on_copies !== undefined, start_phases_checked: as_built?.start_phases_checked ?? null, start_phases_proven: as_built?.start_phases_proven ?? null,
                long_run_proven: as_built?.long_run_proven ?? null, meets_target_rate: listed.ranking.meets_target_rate, id: listed.id,
                ...(listed.rounded && { rounded: listed.rounded }), ...(listed.result.subtick && { subtick: listed.result.subtick.clock }),
                ...(merged && { merged: { verdict: merged.verdict, deciders: merged.deciders, wake_ups_per_minute: merged.assessment.wake_ups_per_minute, windows: merged.result.clock_windows } }),
                ...base, ...marginOf(listed.verdict === "stable"), seconds: seconds(), failures, checks_not_reused: CHECKS_NOT_REUSED };
        }));
    } catch (error) {
        if (process.env.SCORE_DEBUG) console.error(error);
        return failed(error);
    }
}
const rateNumber = config => { const rate = config.setpoint.items_per_second; return typeof rate === "object" && rate !== null ? rate.numerator / rate.denominator : rate; };
const CHECKS_NOT_REUSED = [
    "one-tick margin: not in the listing's verdict (only Round-Robin Polling and Tighten ask it); pass {margin: true}",
    "the 112 start phases and the belt-phase repeat that the search makers (Time Study, Moved Output Swing, Phase-Shifted) confirm with: the listing's dozen is used; pass {proof: true} for every phase",
    "loop builds: the one-tick margin of the loop's windows and the loop's stock bound, which the engine asks before it keeps loop windows; pass {margin: true} for the first",
];
function recordClock(config, record) {
    const row = record.alternatives.find(it => it.id === record.selected);
    const windows = normalise(record.selected_windows);
    let cycle = row.window_cycle_ticks, scale = 1;
    if (/_subtick$/.test(record.selected)) {
        const longest = Math.max(...Object.values(windows).flat().map(it => it.end));
        const one = periodsOf(config, 1)[0].cycle;
        for (let k = 1; k <= 1000; k++) {
            const ratio = reduced(cycle, k), n = ratio.numerator * one.denominator, d = ratio.denominator * one.numerator;
            if (cycle / k < longest) break;
            if (n % d === 0 && ratio.denominator === k) scale = k;
        }
        cycle = `${cycle}/${scale}`;
    }
    const swings = /_swings_(\d+)/.exec(record.selected), fractional = /^euclidean/.test(record.selected);
    return { row, clock: { window_cycle_ticks: cycle, windows, always_on: inserterIds(config).filter(id => !windows[id]),
        ...((swings || fractional) && { plan: { ...(swings && { swings: Number(swings[1]) }), ...(fractional && { fractional: true }) } }) } };
}
function trace(config, clock, { cycles = 1, settle_ticks = 12000 } = {}) {
    return inGeneration(config, () => {
        const { windows, planned, plan, made } = madeClock(config, clock, "long-run");
        const ticks = plan.run.duration.ticks, exact = plan.run.duration.exact_ticks;
        const scale = ratioOf(exact ?? ticks).denominator;
        cycles = Math.ceil(cycles / scale) * scale;
        const settle = Math.ceil(Math.max(2, settle_ticks / ticks) / scale) * scale, total = settle + cycles;
        const built = withExportedWiring(planned.planned, made);
        const run = runClockOnBuild(built, windowMap(windows), ticks, quiet, { ...fractionalSwingsOf(plan.run.output_cycle_plan, exact),
            simulate_window_cycles: total, machine_stock: true, stock_detail: "full", warmup_window_cycles: 0 });
        const stock = run.machine_stock, from = Math.round(settle * ticks), to = Math.min(stock.ticks, Math.round(total * ticks));
        const events = [], wakes = new Map();
        const wake_ups = wakeUpsOfStock({ ...stock, ticks: to }, inserterEnds(config), from, (id, tick, end, by) => {
            wakes.set(id, (wakes.get(id) ?? 0) + 1);
            events.push({ tick, kind: "wakeup", entity: id, end, by: typeof by === "object" ? JSON.stringify(by) : by });
        });
        const ends = new Map(config.inserters.map((it, i) => [`inserter:${it.id ?? i + 1}`, { from: `${it.source.type}:${it.source.id}`, to: `${it.sink.type}:${it.sink.id}` }]));
        const levelsOf = (machine, t) => ({ inputs: Object.fromEntries(machine.inputs.map(it => [itemLabel(it.item), it.series[t]])), outputs: Object.fromEntries(machine.outputs.map(it => [itemLabel(it.item), it.series[t]])) });
        const machines = new Map(stock.machines.map(it => [it.machine_id, it]));
        for (const it of stock.inserters) for (let t = Math.max(1, from); t < to; t++) {
            const delta = it.held[t] - it.held[t - 1];
            if (delta === 0) continue;
            const item = it.held_item[t] ?? it.held_item[t - 1], end = ends.get(it.inserter_id), at = delta > 0 ? end?.from : end?.to;
            events.push({ tick: t, kind: delta > 0 ? "pickup" : "drop", entity: it.inserter_id, item: item && itemLabel(item), items: Math.abs(delta), held: it.held[t], at,
                ...(machines.has(at) && { stock: levelsOf(machines.get(at), t) }) });
        }
        for (const it of stock.machines) for (let t = Math.max(1, from); t < to; t++) {
            for (const [kind, series] of [["craft_start", it.crafts_started], ["craft_finish", it.products_finished]])
                if (series[t] > series[t - 1]) events.push({ tick: t, kind, entity: it.machine_id, count: series[t] - series[t - 1], recipe: it.recipe, stock: levelsOf(it, t) });
        }
        const order = ["craft_finish", "drop", "pickup", "craft_start", "wakeup"];
        events.sort((a, b) => a.tick - b.tick || order.indexOf(a.kind) - order.indexOf(b.kind));
        for (const event of events) { event.in_cycle = Math.round(((event.tick - from) % ticks) * 1000) / 1000; }
        const cut = series => series.slice(from, to);
        return { window_cycle_ticks: ticks, cycles, from_tick: from, to_tick: to, wake_ups_per_minute: wake_ups.wake_ups_per_minute,
            check_wake_ups_per_minute: made.stability_check.as_built.wake_ups?.wake_ups_per_minute ?? null, holds: made.stability_check.as_built.holds,
            wake_ups_by_inserter: Object.fromEntries(wake_ups.inserters.map(it => [it.inserter_id, it.wake_ups_per_minute])), events,
            stock: { machines: stock.machines.map(it => ({ machine_id: it.machine_id, recipe: it.recipe, status: cut(it.status),
                inputs: Object.fromEntries(it.inputs.map(s => [itemLabel(s.item), cut(s.series)])), outputs: Object.fromEntries(it.outputs.map(s => [itemLabel(s.item), cut(s.series)])) })),
            inserters: stock.inserters.map(it => ({ inserter_id: it.inserter_id, ...ends.get(it.inserter_id), held: cut(it.held), state: cut(it.factorio_state) })) } };
    });
}
module.exports = { loadJob, scoreWindows, trace, planFor, periodsOf, recordOf, recordClock, selectedCheck, normalise, sampleKeys, REPO, dist, quiet, INVOKED_FROM };
async function check(names) {
    const rows = [];
    for (const name of names) {
        const { config, record } = await loadJob(name);
        if (!record?.selected) { rows.push({ name, ok: false, why: "no selected clock in the record" }); continue; }
        const { row, clock } = recordClock(config, record);
        const got = scoreWindows(config, clock);
        const verdict_ok = got.verdict === row.verdict;
        const wakes = got.wake_ups_cold_start ?? null;
        const wakes_ok = row.wake_ups === null ? wakes === null : wakes !== null && Math.abs(wakes - row.wake_ups) < 0.001;
        const rate_ok = got.rate !== null && Math.abs(got.rate - row.rate) < 1e-6 * Math.max(1, row.rate);
        const ok = verdict_ok && wakes_ok && rate_ok;
        rows.push({ name, ok, record: { id: record.selected, verdict: row.verdict, wake_ups: row.wake_ups, rate: row.rate }, got });
        console.log(ok ? "ok      " : "MISMATCH", name.padEnd(56), record.selected.padEnd(34), `W ${clock.window_cycle_ticks}`.padEnd(14),
            `verdict ${row.verdict} / ${got.verdict}`.padEnd(28), `wake ${row.wake_ups} / ${wakes === null ? null : Number(wakes.toFixed(3))}${got.wake_ups_is_mean_over_starts ? ` (mean ${got.wake_ups_per_minute.toFixed(1)})` : ""}`.padEnd(34),
            `rate ${Number(row.rate.toFixed(4))} / ${got.rate === null ? null : Number(got.rate.toFixed(4))}`.padEnd(24), `${got.seconds.toFixed(1)}s`,
            got.windows_changed_by_engine ? `windows changed: ${Object.keys(got.windows_changed_by_engine)}` : "", ok ? "" : got.failures.map(it => `${it.check}: ${it.detail}`).join("; ").slice(0, 300));
    }
    console.log(`${rows.filter(it => it.ok).length} of ${rows.length} match the record (verdict, wakeups to 0.001, rate)`);
    return rows;
}
const CHECK_JOBS = ["LOGISTIC_SCIENCE_240", "IRON_GEAR_WHEEL_BULK", "LDS_240", "ACCUMULATOR_320", "ELECTRIC_FURNACE_20", "UTILITY_SCIENCE_120", "FLYING_ROBOT_FRAME_80",
    "ROCKET_FUEL_60", "GRENADE_240_FILLS_BELT_EXACTLY", "STEEL_PLATE_26_WAGON_CHEST", "METALLURGIC_SCIENCE_45", "PROCESSING_UNIT_15_CHEST_FED", "AUTOMATION_SCIENCE_240",
    "PROCESSING_UNIT_80_CIRCUIT_EXPORT", "IRON_ORE_VOIDER_400_OVERBEACONED", "IRON_BACTERIA_380_CULTIVATION"];
async function checkAlternatives(names, hinted) {
    const { generateClockAlternatives } = dist("crafting/alternatives/alternatives.js");
    let same = 0, all = 0;
    const rows = [];
    for (const name of names) {
        const { config, given } = await loadJob(name);
        const generated = generateClockAlternatives(given, { logger: quiet });
        for (const it of generated.alternatives) {
            const { ticks, exact_ticks } = it.result.simulation_duration;
            const got = scoreWindows(config, { window_cycle_ticks: exact_ticks ?? ticks, windows: it.result.clock_windows,
                ...(hinted && { plan: { swings: it.result.used_terminal_swing_count, ...(/^euclidean/.test(it.id) && { fractional: true }) } }) });
            const theirs = it.assessment.wake_ups_per_minute;
            const verdict_ok = got.verdict === it.verdict, wakes_ok = theirs === null || got.wake_ups_per_minute === null ? theirs === got.wake_ups_per_minute : Math.abs(theirs - got.wake_ups_per_minute) < 0.001;
            all++; same += verdict_ok && wakes_ok;
            rows.push({ name, id: it.id, ok: verdict_ok && wakes_ok, verdict_ok, generator: { verdict: it.verdict, wake_ups: theirs }, got });
            console.log(verdict_ok && wakes_ok ? "ok      " : verdict_ok ? "WAKES   " : "VERDICT ", name.padEnd(40), it.id.padEnd(42), `${it.verdict} / ${got.verdict}`.padEnd(28),
                `wake ${theirs?.toFixed(3) ?? null} / ${got.wake_ups_per_minute?.toFixed(3) ?? null}`, verdict_ok && wakes_ok ? "" : got.failures.map(f => `${f.check}: ${f.detail}`).join("; ").slice(0, 260));
        }
    }
    console.log(`${same} of ${all} listed clocks match (verdict and wakeups)`);
    return rows;
}
async function main() {
    const [command, ...rest] = process.argv.slice(2), args = rest.filter(a => !a.startsWith("--"));
    const arg = name => rest.find(a => a.startsWith(`--${name}=`))?.split("=").slice(1).join("="), flag = name => rest.includes(`--${name}`);
    const clockFile = file => JSON.parse(fs.readFileSync(path.resolve(INVOKED_FROM, file), "utf8"));
    if (command === "check") {
        const rows = await check(arg("jobs")?.split(",") ?? (flag("all") ? sampleKeys() : CHECK_JOBS));
        if (arg("out")) fs.writeFileSync(path.resolve(INVOKED_FROM, arg("out")), JSON.stringify(rows, null, 1));
        process.exitCode = rows.every(it => it.ok) ? 0 : 1;
    } else if (command === "check-alternatives") {
        const rows = await checkAlternatives(arg("jobs").split(","), !flag("no-hint"));
        if (arg("out")) fs.writeFileSync(path.resolve(INVOKED_FROM, arg("out")), JSON.stringify(rows, null, 1));
        process.exitCode = rows.every(it => it.ok) ? 0 : 1;
    } else if (command === "score" && args.length === 2) {
        const { config } = await loadJob(args[0]);
        const result = scoreWindows(config, clockFile(args[1]), { full: !flag("quick"), margin: flag("margin"), proof: flag("proof"), merge: flag("merge") });
        console.log(JSON.stringify(result, null, 1));
    } else if (command === "record" && args.length === 1) {
        const { config, record } = await loadJob(args[0]);
        console.log(JSON.stringify(recordClock(config, record).clock));
    } else if (command === "periods" && args.length === 1) {
        for (const row of periodsOf((await loadJob(args[0])).config)) console.log(row.error ? `${row.swings} swings: ${row.error}` : `${row.swings} swings: output cycle ${ratioText(row.cycle)} ticks, whole hands after ${row.whole_hands_cycles} = ${row.whole_hands_ticks} ticks`);
    } else if (command === "trace" && args.length >= 1) {
        const { config, record } = await loadJob(args[0]);
        const traced = trace(config, args[1] ? clockFile(args[1]) : recordClock(config, record).clock, { cycles: Number(arg("cycles") ?? 1) });
        if (flag("json")) console.log(JSON.stringify(traced));
        else {
            const text = stock => stock ? `  in ${JSON.stringify(stock.inputs)} out ${JSON.stringify(stock.outputs)}` : "";
            for (const e of traced.events) console.log(String(e.in_cycle).padStart(8), e.kind.padEnd(12), e.entity.padEnd(12), e.kind === "wakeup" ? `by its ${e.end} (${e.by})` : e.item ? `${e.items} ${e.item} ${e.kind === "pickup" ? "from" : "into"} ${e.at}, holds ${e.held}` : `${e.count} ${e.recipe}`, text(e.stock));
            console.log(`window cycle ${traced.window_cycle_ticks} ticks x ${traced.cycles}; wakeups a minute in the trace ${traced.wake_ups_per_minute}, in the long run ${traced.check_wake_ups_per_minute}; holds ${traced.holds}`);
        }
    } else {
        console.error(fs.readFileSync(__filename, "utf8").split("\n").slice(0, 8).join("\n"));
        process.exitCode = 2;
    }
}
if (require.main === module) main().catch(error => { console.error(error); process.exit(1); });
