import { TICKS_PER_SECOND } from "../../data-types/constants";
import type { SerializableClockWindows } from "../clock/clock";
import type { ChestFacts } from "./resolve";

export function deriveTiming({ rate, speed, seconds, amounts, hands, stack, turn, pickup, drop, overload }: ChestFacts) {
    const ticks = TICKS_PER_SECOND.toDecimal();
    const period = ticks * hands.product / rate;
    const work = ticks * seconds / speed;
    const crafts = hands.product / amounts.product;
    const per_batch = hands.cable / amounts.cable;
    const batches = crafts / per_batch;
    const grabs = hands.iron / stack;
    const one_way = pickup + turn + drop;
    const service = one_way + turn;
    // Empirical request margins. Actual arrivals still require as-built verification.
    const width = service / 2;
    const iron_delay = grabs + turn + drop;
    const iron_width = 2 * grabs;
    const spacing = per_batch * work + service;
    const collect = spacing + service + width;
    const limits = { iron: overload * amounts.iron, cable: overload * amounts.cable, product: overload * amounts.product };
    if (![period, work, crafts, per_batch, batches, grabs, one_way, service, width, iron_delay, iron_width, spacing, collect,
        ...Object.values(limits)].every(n => Number.isSafeInteger(n) && n > 0) || crafts * amounts.iron !== hands.iron) return "arithmetic";
    if (period !== 480) return "period";
    if (iron_width >= iron_delay + turn || iron_delay + turn >= period || service >= spacing
        || collect + width > spacing + one_way + work) return "service";
    return { period, work, per_batch, batches, grabs, one_way, service, width, iron_delay, iron_width, spacing, collect, limits } as const;
}

export function schedule(facts: ChestFacts) {
    const timing = deriveTiming(facts);
    if (typeof timing === "string") return timing;
    const { hands, amounts, arms } = facts;
    const { period, work, per_batch, batches, one_way, service, width, iron_delay, iron_width, spacing, collect, limits } = timing;
    const cable: SerializableClockWindows[string] = [];
    const product: SerializableClockWindows[string] = [];
    let plates = 0, cables = 0, waiting = 0, held = 0;
    for (let batch = 0; batch < batches; batch++) {
        const start = batch * spacing;
        const ready = start + (batch === 0 ? Math.max(one_way, iron_delay) : one_way) + per_batch * work;
        const drain = start + collect;
        if (ready > start + spacing || ready >= drain || drain + width - 1 + service > period) return "period";
        // At refill the previous pair still waits. Only the requested inputs need room.
        if (waiting >= limits.product || cables >= limits.cable || (batch === 0 && plates >= limits.iron)) return "service";
        if (batch === 0) plates += hands.iron;
        cables += hands.cable;
        held += waiting;
        if (held >= hands.product) return "service";
        plates -= per_batch * amounts.iron;
        cables -= per_batch * amounts.cable;
        waiting = per_batch * amounts.product;
        if (plates < 0 || cables < 0) return "arithmetic";
        cable.push({ start, end: start + width - 1 });
        product.push({ start: drain, end: drain + width - 1 });
    }
    if (plates || cables || held + waiting !== hands.product) return "arithmetic";
    // spacing > service > width guarantees disjoint commands on each repeated arm.
    if (1 + cable.length + product.length !== 17) return "arithmetic";
    const windows: SerializableClockWindows = {
        [`inserter:${arms.iron}`]: [{ start: 0, end: iron_width - 1 }],
        [`inserter:${arms.cable}`]: cable,
        [`inserter:${arms.product}`]: product,
    };
    return { kind: "proposal", rule: "kepler_chest_v1", periodTicks: period, arms, windows } as const;
}
