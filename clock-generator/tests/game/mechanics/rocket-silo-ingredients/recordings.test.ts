import {describe, expect, test} from "vitest";
import {OverloadMultiplier} from "../../../../src/entities/machine/traits/overload-multiplier";
import {CASES, DONE_CASES, EMPTY_AT, FOUR_SPEEDS, HAND, type Ingredient, INGREDIENTS, NINE_SPEEDS, PREDICTED_LIMITS, SOURCE_ON, SPEEDS, STACKS, WAKE_AT} from "./cases";
import {type Changes, type InserterLog, loadRecording, type SiloRecording, valueAt} from "./recording";

/**
 * The recordings of rocket-silo-ingredients.game.test.ts, read offline: what inserters bring to the ingredient slots of
 * rocket silos, and what they do when a silo has made both rockets. See README.md.
 */
const crafting = loadRecording("ingredients");
const done = loadRecording("done-silos");

const caseOf = (recording: SiloRecording, name: string) => {
    const info = recording.info.cases.find(it => it.name === name)!, log = recording.logs[name];
    const at = (changes: Changes, tick: number) => valueAt(changes, tick);
    const named = (table: Record<string, string>, changes: Changes, tick: number) => table[String(at(changes, tick))];
    return {
        info, log, end: recording.ticks,
        inserters: info.inserters.map((it, k) => ({...it, log: log.inserters[k]})),
        status: (changes: Changes, tick: number) => named(recording.info.status, changes, tick),
        silo_status: (tick: number) => named(recording.info.silo_status, log.silo_status, tick),
    };
};
/** The ticks in which an empty hand gets items */
const starts = ({hand}: InserterLog) => hand.filter(([, count], k) => k > 0 && count > 0 && hand[k - 1][1] === 0).map(([tick]) => tick);
/** The ticks in which a hand gives items: {tick, how many} */
const drops = ({hand}: InserterLog) => hand.flatMap(([tick, count], k) => k > 0 && count < hand[k - 1][1] ? [{tick, items: hand[k - 1][1] - count}] : []);
const top = (changes: Changes) => changes.reduce((most, [, value]) => Math.max(most, value), 0);
const simulatorLimit = (speed: number, seconds: number, amount: number) => OverloadMultiplier.fromCraftingSpeed(speed, seconds).overload_multiplier * amount;

/** The silos whose inserters start by themselves, with the limit that was calculated before the run */
const FED: {name: string; limit: number; inserters: number}[] = [
    ...SPEEDS.map(speed => ({name: `one-${speed}`, limit: PREDICTED_LIMITS[speed], inserters: 1})),
    {name: "one-productivity", limit: PREDICTED_LIMITS["10.3"], inserters: 1},
    {name: "one-belt", limit: PREDICTED_LIMITS["5.148"], inserters: 1},
    ...FOUR_SPEEDS.map(speed => ({name: `four-${speed}`, limit: PREDICTED_LIMITS[speed], inserters: 4})),
    ...NINE_SPEEDS.map(speed => ({name: `nine-${speed}`, limit: PREDICTED_LIMITS[speed], inserters: 9})),
    {name: "nine-mixed-order", limit: PREDICTED_LIMITS["5.148"], inserters: 9},
];
const NINES = FED.filter(it => it.inserters === 9);

test("the game version, the hand and the crafting speeds", () => {
    for (const [recording, cases] of [[crafting, CASES], [done, DONE_CASES]] as const) {
        expect(recording.info.version).toBe("2.1.24");
        expect(5 + recording.info.force.bulk_inserter_capacity_bonus).toBe(HAND);
        expect(recording.finished).toBe(true);
        expect(recording.info.cases.map(it => it.name)).toEqual(cases.map(it => it.name));
    }
    // two beacons give 2.1213 of their modules' speed, which the game does not cut to whole percents
    for (const {name, speed} of CASES) expect.soft(caseOf(crafting, name).info.crafting_speed, name).toBeCloseTo(speed === 7.8 ? 7.80325 : speed, 9);
});

describe("an inserter starts a new hand below the insertion limit", () => {
    test.each(FED)("$name: with $limit - 1 of an ingredient left, never with more", ({name, limit}) => {
        const {info, log, inserters} = caseOf(crafting, name);
        for (const item of INGREDIENTS) {
            expect.soft(simulatorLimit(info.crafting_speed, info.energy_required, info.ingredients[item]), "the simulator's rule for assembling machines").toBe(limit);
            for (const it of inserters.filter(each => each.item === item)) {
                const began = starts(it.log);
                expect.soft(began.length, `${item}: hands`).toBeGreaterThan(0);
                for (const tick of began) expect.soft(valueAt(log[item], tick - 1), `${item} left at tick ${tick - 1}`).toBe(limit - 1);
                // and it does not wait longer: from a chest the hand is full one tick after the craft that leaves limit - 1
                const reached = log[item].filter(([, count]) => count === limit - 1).map(([tick]) => tick);
                if (it.source === "chest") expect.soft(began, `${item}: ticks`).toEqual(reached.map(tick => tick + 1));
            }
        }
    });

    test.each(FED)("$name: how high $inserters started together fill a slot", ({name, limit, inserters}) => {
        const {info, log} = caseOf(crafting, name);
        for (const item of INGREDIENTS) {
            expect(info.stacks[item]).toBe(STACKS[item]);
            // whole hands on top of what was left, up to a stack and four hands
            expect.soft(top(log[item]), item).toBe(Math.min(limit - 1 + inserters * HAND, STACKS[item] + 4 * HAND));
        }
    });
});

test("+300% rocket part productivity makes both rockets with 25 crafts, without it takes 100", () => {
    const crafts = (name: string) => {
        const {log} = caseOf(crafting, name);
        return log["rocket-fuel"].filter(([, count], k) => k > 0 && count < log["rocket-fuel"][k - 1][1]).length;
    };
    expect([crafts("one-productivity"), crafts("one-10.3")]).toEqual([25, 100]);
});

describe("a craft makes room in a full slot", () => {
    test.each(NINES)("$name: one waiting hand gives one item a tick later, the inserter built last first", ({name}) => {
        const {log, inserters} = caseOf(crafting, name);
        for (const item of ["rocket-fuel", "low-density-structure"] as Ingredient[]) {
            const own = inserters.filter(it => it.item === item).sort((a, b) => b.built - a.built);
            const given = own.flatMap(it => drops(it.log).map(drop => ({...drop, built: it.built})));
            const first = Math.min(...given.map(it => it.tick)), full = STACKS[item] + 4 * HAND;
            expect(valueAt(log[item], first)).toBe(full);
            // in the first tick the hands go in by the same order until the slot is full
            let room = full - valueAt(log[item], first - 1);
            for (const it of own) {
                const taken = Math.min(HAND, room);
                room -= taken;
                expect.soft(valueAt(it.log.hand, first), `${item}: hand ${it.built} at tick ${first}`).toBe(HAND - taken);
            }
            const later = given.filter(it => it.tick > first).sort((a, b) => a.tick - b.tick);
            expect(later.length).toBeGreaterThan(30);
            const takes = log[item].filter(([tick, count], k) => k > 0 && tick > first && count < log[item][k - 1][1]).map(([tick]) => tick);
            expect.soft(later.map(it => it.tick), item).toEqual(takes.slice(0, later.length).map(tick => tick + 1));
            expect.soft(new Set(later.map(it => it.items)), item).toEqual(new Set([1]));
            // a hand is empty before the next one gives
            expect.soft(later.every((it, k) => k === 0 || it.built <= later[k - 1].built), item).toBe(true);
        }
    });
});

/** Both rockets made: one ready and all 50 parts of the next */
function expectBothDone(it: ReturnType<typeof caseOf>, from: number) {
    const {log, end} = it;
    expect(it.silo_status(from)).toBe("rocket_ready");
    expect(log.silo_status.at(-1)![0]).toBeLessThanOrEqual(from);
    expect([valueAt(log.parts, from), valueAt(log.parts, end)]).toEqual([50, 50]);
}

describe("a silo that has made both rockets", () => {
    test.each([
        ["done-empty-chest", 0, 0, 0],
        ["done-empty-moving-belt", 0, 0, 0],
        ["done-empty-standing-belt", 0, 0, 0],
        ["done-one-fuel", 1, 0, 0],
        ["done-part", 5, 0, 6],
    ])("%s: no inserter starts a hand, with %i fuel, %i structures and %i units in the slots", (name, ...slots) => {
        const it = caseOf(crafting, name);
        expectBothDone(it, SOURCE_ON);
        expect(it.end - SOURCE_ON).toBe(4200);
        INGREDIENTS.forEach((item, k) => expect.soft([valueAt(it.log[item], SOURCE_ON), valueAt(it.log[item], it.end)], item).toEqual([slots[k], slots[k]]));
        for (const inserter of it.inserters) expect.soft(inserter.log.hand).toEqual([[0, 0]]);
        // the belts did bring fuel
        if (it.log.belt_items) expect(valueAt(it.log.belt_items, it.end)).toBe(8);
        if (it.log.belt_moved) expect(valueAt(it.log.belt_moved, it.end)).toBe(name === "done-empty-moving-belt" ? 1 : 0);
    });

    test.each(["full-moving-belt", "full-standing-belt"])("%s: hands of 16 fuel at full slots stay as they are", name => {
        const it = caseOf(crafting, name);
        expectBothDone(it, SOURCE_ON);
        for (const item of INGREDIENTS) expect.soft(valueAt(it.log[item], SOURCE_ON), item).toBe(STACKS[item] + 4 * HAND);
        expect(valueAt(it.log["rocket-fuel"], it.end)).toBe(84);
        expect(it.end - SOURCE_ON).toBe(4200);
        expect(valueAt(it.log.belt_moved!, it.end)).toBe(name === "full-moving-belt" ? 1 : 0);
        for (const {log} of it.inserters) {
            expect.soft(log.hand).toEqual([[0, 0], [SOURCE_ON, HAND]]);
            expect.soft(it.status(log.status, it.end)).toBe("waiting_for_space_in_destination");
            // the arm has swung to the silo and stands there
            expect.soft(Math.max(log.x.at(-1)![0], log.y.at(-1)![0])).toBeLessThanOrEqual(SOURCE_ON + 4);
        }
    });

    test.each(["cargo-moving-belt", "cargo-standing-belt", "cargo-no-rocket"])("%s: when 1,000 iron plates fill the cargo, hands stop also while they collect", name => {
        const it = caseOf(crafting, name), [full, plates] = it.log.cargo.at(-1)!;
        expect([full, plates]).toEqual([4045, 1000]);
        expect(it.inserters.map(({log}) => valueAt(log.hand, full))).toEqual([8, 3, 14, 0]);
        expect(it.inserters.map(({log}) => valueAt(log.hand, it.end))).toEqual([8, 3, 14, 0]);
        for (const {log} of it.inserters) expect.soft(log.hand.at(-1)![0]).toBeLessThanOrEqual(full);
    });

    test("at the full cargo a part of a hand over its source waits for more items, an empty hand for source items", () => {
        const it = caseOf(crafting, "cargo-standing-belt");
        expect(it.inserters.map(({log}) => it.status(log.status, it.end)))
            .toEqual(["waiting_for_space_in_destination", "waiting_for_more_items", "waiting_for_more_items", "waiting_for_source_items"]);
    });
});

describe("the last part closes the ingredient slots", () => {
    const made = caseOf(done, "both-made"), missing = caseOf(done, "one-part-missing");

    test("the two silos differ only in the last part when their chests are filled", () => {
        expectBothDone(made, SOURCE_ON);
        expect(missing.silo_status(SOURCE_ON)).toBe("rocket_ready");
        expect(valueAt(missing.log.parts, SOURCE_ON)).toBe(49);
        for (const it of [made, missing]) for (const item of INGREDIENTS) expect.soft(valueAt(it.log[item], SOURCE_ON), `${it.info.name}: ${item}`).toBe(0);
    });

    test("with 49 parts every inserter starts in the next tick, with 50 none does", () => {
        for (const {item, log} of missing.inserters) expect.soft(log.hand, item).toEqual([[0, 0], [SOURCE_ON + 1, HAND], [SOURCE_ON + 5, 0]]);
        for (const {item, log} of made.inserters) expect.soft(log.hand, item).toEqual([[0, 0]]);
        // it says that it waits for items, beside a full chest
        for (const {item, log} of made.inserters) expect.soft(made.status(log.status, EMPTY_AT), item).toBe("waiting_for_source_items");
    });

    test("once the last part is made that silo takes nothing either, also from an inserter that cannot have slept", () => {
        expect(missing.log.parts.at(-1)).toEqual([SOURCE_ON + 22, 50]);
        for (const it of [made, missing]) {
            for (const item of INGREDIENTS) expect.soft(valueAt(it.log[item], EMPTY_AT), item).toBe(0);
            for (const {item, log} of it.inserters) {
                expect.soft(starts(log).filter(tick => tick > EMPTY_AT), `${it.info.name}: ${item}`).toEqual([]);
                expect.soft(it.status(log.status, it.end), `${it.info.name}: ${item}`).toBe("waiting_for_source_items");
            }
            // switched off for one tick, and built anew
            const [first, second] = it.inserters;
            expect(it.status(first.log.status, WAKE_AT)).toBe("disabled_by_script");
            expect(it.status(first.log.status, WAKE_AT + 1)).toBe("waiting_for_source_items");
            expect(it.status(second.log.status, WAKE_AT + 1)).toBe("working");
            expect(it.end - WAKE_AT).toBe(600);
        }
    });

    test("a hand that is already full still goes in, whole", () => {
        const it = caseOf(done, "both-made-full-hands");
        expectBothDone(it, SOURCE_ON);
        for (const {item, log} of it.inserters) {
            expect.soft(log.hand, item).toEqual([[0, 0], [SOURCE_ON, HAND], [SOURCE_ON + 4, 0]]);
            expect.soft(valueAt(it.log[item as Ingredient], it.end), item).toBe(HAND);
        }
    });

    test.each(["full-cargo-moving-belt", "full-cargo-standing-belt", "full-cargo-no-rocket"])("%s: hands of 16 iron plates stay as they are", name => {
        const it = caseOf(done, name);
        expect(it.log.cargo).toEqual([[0, 0], [SOURCE_ON + 1, 1000]]);
        expect(valueAt(it.log.belt_moved!, it.end)).toBe(name === "full-cargo-standing-belt" ? 0 : 1);
        for (const {log} of it.inserters) {
            expect.soft(log.hand).toEqual([[0, 0], [SOURCE_ON, HAND]]);
            expect.soft(it.status(log.status, it.end)).toBe("waiting_for_space_in_destination");
        }
        expect(it.end - SOURCE_ON).toBe(1400);
    });
});
