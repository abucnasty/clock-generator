import { fluidRateHandConfig } from "../../src/test-data/fluid-rate-hand-config";

export const PERIOD = 7200;
type Metal = "iron" | "copper";
type Box = { amount: number; fluid: string };
const arm = () => ({ powered: true, x: 0, y: 0, phase: "pickup", state: "waiting", item: "", count: 0, gate: false });
function machine(box: Box, finished: number, bonus = 0, in_craft = false, progress = 0) {
    return { box, ore: 0, calcite: 0, plates: 0, finished, bonus, in_craft, progress, disabled: false, status: "working", powered: true };
}

function plan(metal: Metal) {
    const fixture = fluidRateHandConfig(metal);
    const topology = fixture.fluid_topology;
    const ports = topology.machines.map(machine => {
        const port = machine.boxes[0].ports.find(candidate => topology.connections.some(link => link.a === candidate.id || link.b === candidate.id))!;
        return { position: port.position, direction: port.direction };
    });
    return {
        metal, period: PERIOD, wired_tick: 1000, ticks: 0,
        expected: {
            port: ports[1], melter_port: ports[0],
            members: topology.segments[0].storage.map(({ entity_number, capacity }) => ({ entity_number, capacity: capacity.volume })),
            capacity: topology.segments[0].capacity.volume,
            melter_capacity: 2250, caster_capacity: 220,
            melter_starts: [21, 1821, 3621, 5421],
            starts: Array.from({ length: 150 }, (_, index) => index * 48 + 1),
        },
    };
}

export function capture(metal: Metal, cycles: number, draw_by_cycle: number[] = []) {
    const header = plan(metal);
    header.ticks = cycles * PERIOD;
    const { port, melter_port, members, capacity } = header.expected;
    const layout = {
        caster: { ...port, live_ports: 1, segment: 9, capacity: 220 },
        melter: { ...melter_port, live_ports: 1, segment: 9, capacity: 2250 },
        segments: [{ id: 9, members: structuredClone(members), capacity }],
        verified: true, clock: { scheduled: [1, 2] },
    };
    const solid = { requested: 5, added: 5, before: 0, after: 5 };
    const calibration = {
        segment: { requested: 50.125, before: 0, after: 50.125, removed: 50.125, closing: 0 },
        melter: { requested: 500.125, before: 0, after: 500.125, removed: 500.125, closing: 0 },
        caster: { requested: 20.125, before: 0, after: 20.125, removed: 20.125, closing: 0 },
        ore: solid, calcite: solid, plate: solid,
    };
    const fluid = `molten-${metal}`;
    const box = (amount: number): Box => ({ amount, fluid: amount > 0 ? fluid : "" });
    let molten = 0, sink = 0, ore = 0, calcite = 0, plates = 0, melted = 0, cast = 0, starts = 0, active = false;
    const arms = [arm(), arm(), arm()];
    const samples = Array.from({ length: header.ticks + 1 }, (_, offset) => {
        const phase = ((offset - 1) % 1800) + 1;
        const cycle = Math.floor((offset - 1) / PERIOD);
        const batch = Math.floor(((offset - 1) % PERIOD) / 1800);
        const payout_batch = batch % 2 === 1;
        const num_casts = (payout_batch ? 50 : 25) + (batch === 3 ? (draw_by_cycle[cycle] ?? 150) - 150 : 0);
        if (phase >= 1 && phase <= 19 && phase % 2 === 1) arms[0].count = 5;
        if (phase >= 2 && phase <= 20 && phase % 2 === 0) {
            arms[0].count = 0;
            ore += 5;
        }
        if (phase === 1) arms[1].count = 1;
        if (phase === 2) {
            arms[1].count = 0;
            calcite++;
        }
        if (phase === 21) {
            ore -= 50;
            calcite--;
            active = true;
        }
        if (phase === 151) {
            active = false;
            molten += payout_batch ? 1000 : 500;
            melted += payout_batch ? 2 : 1;
        }
        if (phase >= 201 && (phase - 201) % 30 === 0 && (phase - 201) / 30 < num_casts) {
            starts++;
            cast += starts % 2 === 0 ? 2 : 1;
            plates += starts % 2 === 0 ? 4 : 2;
            molten -= 20;
        }
        if (arms[2].count > 0) {
            sink += arms[2].count;
            arms[2].count = 0;
        }
        else if (plates > 0) {
            arms[2].count = plates;
            plates = 0;
        }
        for (const [i, item] of [`${metal}-ore`, "calcite", `${metal}-plate`].entries()) arms[i].item = arms[i].count > 0 ? item : "";
        return {
            tick: header.wired_tick + offset, phase: offset % PERIOD, counter: offset > 0 ? (offset - 1) % PERIOD + 1 : 0,
            melter: { ...machine(box(0), melted, melted % 3 === 1 ? 0.5 : 0, active), ore, calcite },
            caster: { ...machine(box(20), cast, starts % 2 === 1 ? 0.5 : 0), plates },
            arms: arms.map(state => ({ ...state })),
            segment: { ...box(Math.min(capacity, Math.max(0, molten))), id: 9 },
            reserve: box(molten - Math.min(capacity, Math.max(0, molten)) + 100),
            sink, sink_available: true, supply: [50, 10],
        };
    });
    // The melter's local box and the passive segment are distinct stocks.
    for (const sample of samples) sample.melter.box = sample.reserve;
    return { ...header, layout, calibration, samples };
}

export function goodCapture(metal: Metal) {
    const run = capture(metal, 3);
    const opening = structuredClone(run.samples[0]);
    const states = (draw: boolean) => Array.from({ length: PERIOD + 1 }, (_, index) => {
        const sample = structuredClone(opening);
        sample.tick += index;
        sample.phase = index % PERIOD;
        sample.counter = index > 0 ? (index - 1) % PERIOD + 1 : 0;
        sample.supply = draw ? [50, 10] : [0, 0];
        sample.melter.ore = draw && index < 21 ? 50 : 0;
        sample.melter.calcite = draw && index < 21 ? 1 : 0;
        sample.melter.box = draw ? { amount: index < 501 ? 900 : 1400, fluid: `molten-${metal}` } : { amount: 0, fluid: "" };
        sample.segment.amount = draw ? run.expected.capacity : 0;
        sample.segment.fluid = draw ? `molten-${metal}` : "";
        sample.caster.box = { amount: 0, fluid: "" };
        sample.caster.disabled = draw;
        sample.caster.status = draw ? "disabled_by_script" : "fluid_ingredient_shortage";
        sample.melter.in_craft = draw && index >= 21 && index < 501;
        sample.melter.bonus = draw && index >= 501 ? 0.5 : 0;
        sample.melter.finished = draw && index >= 501 ? 1 : 0;
        sample.melter.status = draw && index >= 501 ? "full_output" : "working";
        return sample;
    });
    return {
        ...run,
        supply: { cut: "supply", before: 0, opening: 0, samples: states(false), layout: run.layout },
        draw: { cut: "draw", before: 0, opening: run.expected.capacity, samples: states(true), layout: run.layout },
    };
}
