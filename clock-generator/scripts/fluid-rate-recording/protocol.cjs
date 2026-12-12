"use strict";

const assert = require("node:assert/strict");

const PERIOD = 7200;
const HEALTHY = 43200;
const CONTROL = 7200;
const SETUP = 120;
const TOTAL = SETUP + HEALTHY + CONTROL + 2;
const VERSION = "2.1.24";
const BUILD = 87808;
const CLOCK_HEAD = "c219784532edf1f8d778998b6621460914daff88";
const TARGET = 25;
const COUNTS = {
    made: 3000, used: 3000, draw: 3000, melter_starts: 4, melter_completions: 4,
    melter_bonus: 2, ore: 200, calcite: 4, caster_starts: 150, caster_completions: 150,
    caster_bonus: 75, plates: 450, delivered_plates: 450,
};

const WITNESS_RELEASE_COUNTER = 8;
const WITNESS_CIRCUIT_TICKS = 12;
const WITNESS_MODEL = "5a68ec070a4436396c9e595d661410bf41db814f";
const witnessCells = [
    { id: "sweep-67", export: "iron-sweep-67-master", period: 22500, offset: 1875, target: 24,
        prototype: "fast-inserter", hand: 3, arm_research: { inserter_stack_size_bonus: 2 }, ticks: 6 * 22500 },
    { id: "over-limit", export: "iron-over-limit", period: PERIOD, offset: 0, target: 25,
        prototype: "bulk-inserter", hand: 5, arm_research: {}, ticks: 7 * PERIOD },
    { id: "hand-6", export: "iron-hand-6", period: 21600, offset: 1800, target: 25,
        prototype: "bulk-inserter", hand: 6, arm_research: { bulk_inserter_capacity_bonus: 5 }, ticks: 6 * 21600 },
    { id: "sweep-208", export: "iron-sweep-208-master", period: 36_000, offset: 6000, target: 15,
        prototype: "bulk-inserter", hand: 5, calcite_hand: 3, arm_research: {}, ticks: 4 * 36_000,
        judge_confirming_repeat: true, clock_head: "e10b9125cd025742ece95c14b35f31ee6e567c9a" },
];

function witnessLaunch(id) {
    const definition = witnessCells.find(cell => cell.id === id);
    assert(definition, `Unknown witness launch: ${id}`);
    const { clock_head = WITNESS_MODEL, ...cell } = definition;
    const observation_ticks = cell.ticks;
    const total_ticks = SETUP + WITNESS_CIRCUIT_TICKS + observation_ticks + 2;
    // The Lua probe runs through the settle and record phases. Only the anchor recording is capped at 72,000 ticks.
    const recorder_ticks = total_ticks > 72_000 ? 600 : total_ticks;
    return { cells: [cell], clock_head, observation_ticks, total_ticks, recorder_ticks, settle_ticks: total_ticks - recorder_ticks };
}

function rotateClock(blueprint, period, offset) {
    const rotated = structuredClone(blueprint);
    const phase = count => (count - 1 + offset) % period + 1;
    for (const entity of rotated.entities) {
        if (!entity.tags?.clock_generator_inserters?.length) continue;
        const decider = entity.control_behavior.decider_conditions;
        const source = decider.conditions;
        assert(source.length > 0 && source.length % 2 === 0, "Expected pairs of clock window bounds");
        const windows = [];
        for (let i = 0; i < source.length; i += 2) {
            const [low, high] = source.slice(i, i + 2);
            assert(low.first_signal?.name === "signal-clock" && high.first_signal?.name === "signal-clock"
                && low.comparator === "≥" && high.comparator === "≤"
                && (low.compare_type ?? "or") === "or" && high.compare_type === "and"
                && Number.isInteger(low.constant) && Number.isInteger(high.constant)
                && 1 <= low.constant && low.constant <= high.constant && high.constant <= period,
                "Unexpected exported clock window");
            const start = phase(low.constant), end = phase(high.constant);
            if (start > end) windows.push({ ...low, constant: start }, { ...high, constant: period },
                { ...low, constant: 1 }, { ...high, constant: end });
            else windows.push({ ...low, constant: start }, { ...high, constant: end });
        }
        decider.conditions = windows;
    }
    return rotated;
}

function phaseInBounds(value, elapsed) {
    // The game updates the phase once per tick, accumulating at most half an ulp on [0, 1] per update.
    const drift = elapsed * 2 ** -53;
    return Number.isFinite(value) && value >= -drift && value - 1 <= drift;
}

module.exports = { PERIOD, HEALTHY, CONTROL, SETUP, TOTAL, VERSION, BUILD, CLOCK_HEAD, TARGET, COUNTS, phaseInBounds, WITNESS_MODEL, WITNESS_RELEASE_COUNTER, WITNESS_CIRCUIT_TICKS, witnessLaunch, rotateClock };
