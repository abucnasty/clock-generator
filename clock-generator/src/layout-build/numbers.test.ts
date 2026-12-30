// "Inserter 5" stays the same inserter after a save: the rules of the stored numbers.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, buildOf, inPasteNumbers, readStored, saved, settle, takenOf, type RawEntity } from "../../tests/import/layout-builds";
import type { StoredNumbers } from "./numbers";
import type { LayoutBuildRead } from "./read";
import type { LayoutBuild } from "./schema";

/** A unit of gears at `x`: machine `n`, its inserters `n + 1` and `n + 2`, from the belt at y -1.5 onto the one at y 4.5 */
const unit = (n: number, x: number): RawEntity[] => [at(n, "assembling-machine-3", x, 1.5, { recipe: "iron-gear-wheel" }), arm(n + 1, x, -0.5), arm(n + 2, x, 3.5)];
/** Three units on an input belt (41-52) and an output belt (61-72) */
const UNITS = [...unit(1, 1.5), ...unit(11, 5.5), ...unit(21, 9.5), ...belts(41, 12, 0.5, -1.5), ...belts(61, 12, 0.5, 4.5)];
const numbersOf = (entities: readonly RawEntity[], numbers: StoredNumbers) => readStored(buildOf(entities, { numbers })).numbers;
const without = (...gone: number[]) => UNITS.filter(({ entity_number }) => !gone.includes(entity_number));
/** The number of each stated piece */
const pieces = (first: number, last: number, number: number) => Object.fromEntries(Array.from({ length: last - first + 1 }, (_, index) => [first + index, number]));

describe("the stored numbers", () => {
    it("give a new row the number after the highest, in the order of the entity numbers, and stay after a second read", () => {
        const numbers = numbersOf(UNITS, { machines: { 11: 7 } });
        expect(numbers.machines).toEqual({ 1: 8, 11: 7, 21: 9 });
        expect(numbersOf(UNITS, numbers)).toEqual(numbers);
    });

    it("leave out an entity that is gone or that no list can have, and give a gone number again only when it was the highest", () => {
        // 41 is a belt and no machine, and 99 is no entity: their numbers still count for the new one
        expect(numbersOf(UNITS, { machines: { 1: 1, 11: 2, 41: 5, 99: 6 } }).machines).toEqual({ 1: 1, 11: 2, 21: 7 });
        const stored = numbersOf(UNITS, {});
        const middle_gone = numbersOf(without(11, 12, 13), stored);
        expect(middle_gone.machines).toEqual({ 1: 1, 21: 3 });
        expect(numbersOf(UNITS, middle_gone).machines).toEqual({ 1: 1, 11: 4, 21: 3 });
        expect(numbersOf(UNITS, numbersOf(without(21, 22, 23), stored)).machines).toEqual(stored.machines);
    });

    it("give a number that two rows have to the lower entity number", () => {
        expect(numbersOf(UNITS, { machines: { 1: 3, 11: 1, 21: 1 } }).machines).toEqual({ 1: 3, 11: 1, 21: 4 });
    });

    it("give a belt that was joined the lowest number that it keeps", () => {
        expect(numbersOf(UNITS, { belts: { ...pieces(41, 45, 4), ...pieces(47, 52, 2), 61: 3 } }).belts).toEqual({ ...pieces(41, 52, 2), ...pieces(61, 72, 3) });
    });

    it("give the lowest free number once the highest is reached, so that the build can be read again", () => {
        const numbers = numbersOf(UNITS, { inserters: { 2: 1, 12: 1_000_000 } });
        expect(numbers.inserters).toEqual({ 2: 1, 3: 2, 12: 1_000_000, 13: 3, 22: 4, 23: 5 });
        expect(numbersOf(UNITS, numbers)).toEqual(numbers);
    });

    it("name a belt that waits for an answer, and its row has that number once it is answered", () => {
        // the machine takes two items, so the lanes of its belt are asked
        const asked = [at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "electronic-circuit" }), arm(2, 1.5, -0.5), arm(3, 1.5, 3.5), ...belts(41, 4, -0.5, -1.5), ...belts(61, 4, -0.5, 4.5)];
        const { questions, numbers } = readStored(buildOf(asked, { numbers: { belts: { ...pieces(61, 64, 7) } } }));
        expect(questions.map(({ subject }) => subject.label)).toEqual(["Belt 8", "Belt 8"]);
        const [iron, cable] = ["iron-plate", "copper-cable"].map(name => ({ name, quality: "normal" as const }));
        const answered = readStored(buildOf(asked, { numbers, additions: { belts: { 41: { lane_1: { item: iron }, lane_2: { item: cable } } } } }));
        expect(answered.questions).toEqual([]);
        expect(answered.numbers.belts).toEqual({ ...pieces(41, 44, 8), ...pieces(61, 64, 7) });
    });

    it("leave the number of a belt that was cut with its lowest piece, and give the others one of their own or a new one", () => {
        const cut = without(46);
        const stored = { ...pieces(41, 45, 1), ...pieces(47, 52, 1), ...pieces(61, 72, 2) };
        expect(numbersOf(cut, { belts: stored }).belts).toEqual({ ...pieces(41, 45, 1), ...pieces(47, 52, 3), ...pieces(61, 72, 2) });
        // the second part had been joined from a belt with the number 5
        expect(numbersOf(cut, { belts: { ...stored, 51: 5 } }).belts).toEqual({ ...pieces(41, 45, 1), ...pieces(47, 52, 5), ...pieces(61, 72, 2) });
    });

    it("are the same for a chosen section as for the whole", () => {
        const stored: StoredNumbers = { machines: { 1: 9, 11: 4 }, inserters: { 12: 8, 22: 2 } };
        // a belt between the units, so that they are sections of their own
        const apart = UNITS.filter(({ entity_number }) => ![45, 49, 65, 69].includes(entity_number));
        const whole = readStored(buildOf(apart, { numbers: stored }));
        expect(whole.build.parts.length).toBeGreaterThan(1);
        const section = readStored(buildOf(apart, { numbers: stored, section: { entities: [11] } }));
        expect(section.numbers).toEqual(whole.numbers);
        expect(section.build.machines.map(({ id }) => id)).toEqual([4]);
        expect(section.build.inserters.map(({ id }) => id)).toEqual([8, whole.numbers.inserters[13]].sort((a, b) => a - b));
    });
});

const [IRON, CABLE] = ["iron-plate", "copper-cable"].map(name => ({ name, quality: "normal" as const }));

/** The picture, the table, the questions and the rows call each entity by one number */
function expectOneNumber({ build, belt_tiles, questions, numbers }: LayoutBuildRead): void {
    for (const { entities, layout: { lines, drills, inserter_lines, held_back } } of build.whole ? [build, build.whole] : [build]) {
        for (const { entity_number, row } of entities) if (row !== undefined) expect([row.list, entity_number, row.id]).toEqual([row.list, entity_number, numbers[row.list][entity_number]]);
        for (const { first, place, belt } of lines) expect([first, place, belt ?? place]).toEqual([first, numbers.belts[first], numbers.belts[first]]);
        for (const { entity_number, place, drill } of drills) expect([place, drill ?? place]).toEqual([numbers.drills[entity_number], numbers.drills[entity_number]]);
        const held = new Map(held_back.inserters.map(inserter => [inserter.id, inserter]));
        for (const { entity_number, id, held_back: waits, source_line, sink_line } of inserter_lines) {
            expect([entity_number, id]).toEqual([entity_number, numbers.inserters[entity_number]]);
            const row = waits ? held.get(id)! : [...build.inserters, ...build.whole?.inserters ?? []].find(inserter => inserter.id === id)!;
            if (source_line !== null) expect(row.source.id).toBe(numbers.belts[source_line]);
            if (sink_line !== null) expect(row.sink.id).toBe(numbers.belts[sink_line]);
        }
        const open_lines = lines.filter(({ belt }) => belt === null).map(({ place }) => place);
        const open_drills = drills.filter(({ drill }) => drill === null).map(({ place }) => place);
        expect(open_lines).toEqual(expect.arrayContaining(held_back.belts.map(({ id }) => id)));
        expect(open_drills).toEqual(expect.arrayContaining(held_back.drills.map(({ id }) => id)));
    }
    for (const { entity_number, line } of belt_tiles) expect(numbers.belts[entity_number]).toBe(numbers.belts[line]);
    for (const { kind, subject } of questions) if (kind !== "output-end") {
        expect(subject.label).toBe(kind === "drill-ore" ? `Drill ${numbers.drills[subject.entity_number]}` : `Belt ${numbers.belts[subject.entity_number]}`);
    }
}

describe("a number while a question is open", () => {
    const read = (entities: readonly RawEntity[], numbers: StoredNumbers | undefined, answered: boolean) => {
        const build = readStored(buildOf(entities, { ...(numbers && { numbers }), ...(answered && { additions: { belts: { 31: { lane_1: { item: IRON }, lane_2: { item: CABLE } } } } }) }));
        expect(build.questions.length === 0).toBe(answered);
        expectOneNumber(build);
        return build.numbers;
    };
    /** Circuits (machine 1) from belt 31-34 onto belt 41-44, and the same with gears beside it */
    const line = (recipe: string, x = 0, n = 0) => [at(n + 1, "assembling-machine-3", x + 1.5, 1.5, { recipe }), arm(n + 12, x + 1.5, -0.5), arm(n + 13, x + 1.5, 3.5), ...belts(n + 31, 4, x - 0.5, -1.5), ...belts(n + 41, 4, x - 0.5, 4.5)];

    it("is the lowest that a joined belt keeps, before the answer and after it", () => {
        const stored: StoredNumbers = { belts: { 31: 7, 32: 7, 33: 3, 34: 3, ...pieces(41, 44, 1) } };
        const open = read(line("electronic-circuit"), stored, false);
        expect(open.belts).toEqual({ ...pieces(31, 34, 3), ...pieces(41, 44, 1) });
        expect(read(line("electronic-circuit"), stored, true)).toEqual(open);
        expect(read(line("electronic-circuit"), open, true)).toEqual(open);
    });

    it("stays with the lower entity number of two belts that have it, also when that belt waits", () => {
        const entities = [...line("electronic-circuit"), ...line("iron-gear-wheel", 8, 100)];
        const stored: StoredNumbers = { belts: { ...pieces(31, 34, 5), ...pieces(131, 134, 5), ...pieces(41, 44, 1), ...pieces(141, 144, 2) } };
        const open = read(entities, stored, false);
        expect(open.belts).toEqual({ ...stored.belts, ...pieces(131, 134, 6) });
        expect(read(entities, stored, true)).toEqual(open);
    });

    it("stays with an inserter whose belt waits", () => {
        const stored = read(line("iron-gear-wheel"), undefined, true);
        expect(stored.inserters).toEqual({ 12: 1, 13: 2 });
        expect(read(line("electronic-circuit"), stored, false)).toEqual(stored);
    });

    it("is the same for every entity through edits and answers, in the rows, the picture, the questions and the table", () => {
        for (let seed = 1; seed <= 12; seed++) {
            let state = seed;
            const roll = (sides: number) => {
                state = (state * 48271) % 2147483647;
                return state % sides;
            };
            const slots = Array.from({ length: 4 }, () => ({ made: roll(2) === 0 ? "iron-gear-wheel" : "electronic-circuit", there: roll(4) > 0 }));
            const tiles = Array.from({ length: 32 }, () => roll(6) > 0);
            let drill = true;
            // the first table has numbers that cut and joined belts left
            let numbers: StoredNumbers | undefined = seed % 3 === 0 ? undefined : { belts: Object.fromEntries(tiles.flatMap((there, tile) => there ? [[101 + tile, 1 + roll(9)]] : [])), inserters: { 12: 1 + roll(3), 22: 1 + roll(3) } };
            for (let step = 0; step < 8; step++) {
                const [edit, tile, slot] = [roll(5), roll(32), slots[roll(4)]];
                if (edit <= 1) tiles[tile] = !tiles[tile];
                else if (edit === 2) slot.there = !slot.there;
                else if (edit === 3) slot.made = slot.made === "iron-gear-wheel" ? "electronic-circuit" : "iron-gear-wheel";
                else drill = !drill;
                const entities: RawEntity[] = [
                    ...slots.flatMap(({ made, there }, index) => there ? unit(10 * index + 11, 4 * index + 1.5).map(entity => "recipe" in entity ? { ...entity, recipe: made } : entity) : []),
                    ...tiles.flatMap((there, index) => there ? belts(101 + index, 1, 0.5 + index % 16, index < 16 ? -1.5 : 4.5) : []),
                    ...(drill ? [at(20, "electric-mining-drill", 40.5, 1.5, { direction: 8 })] : []), at(24, "cargo-wagon", 40.5, 6, { orientation: 0, inventory: null }),
                    arm(25, 42.5, 6.5, { direction: 12 }), at(26, "rocket-silo", 47.5, 6.5),
                ];
                const answers: LayoutBuild["additions"] = {
                    belts: Object.fromEntries(tiles.slice(0, 16).flatMap((there, index) => there ? [[101 + index, { lane_1: { item: IRON }, lane_2: { item: CABLE } }]] : [])),
                    ...(drill && { entities: { 20: { ore: { name: "iron-ore", quality: "normal" } } } }),
                };
                const machine = slots.findIndex(({ there }) => there);
                const section: Partial<LayoutBuild> = machine < 0 ? {} : { section: { entities: [10 * machine + 11] } };
                const stored = numbers === undefined ? {} : { numbers };
                const reads = [stored, { ...stored, additions: answers }, { ...stored, ...section }, { ...stored, ...section, additions: answers }].map(change => readStored(buildOf(entities, change)));
                for (const one of reads) {
                    expectOneNumber(one);
                    expect(one.numbers).toEqual(reads[0].numbers);
                }
                const next = reads[0].numbers;
                expect(readStored(buildOf(entities, { numbers: next, additions: answers })).numbers).toEqual(next);
                for (const table of Object.values(next)) {
                    const lines = new Map(reads[0].belt_tiles.map(({ entity_number, line: first }) => [entity_number, first]));
                    const given = Object.entries(table).filter(([entity]) => (lines.get(Number(entity)) ?? Number(entity)) === Number(entity)).map(([, number]) => number);
                    expect(new Set(given).size).toBe(given.length);
                }
                if (numbers !== undefined) {
                    // an entity keeps its number, and a belt the lowest of those whose first piece it has
                    for (const list of ["machines", "drills", "chests", ...(step > 0 ? ["inserters"] as const : [])] as const) {
                        for (const [entity, number] of Object.entries(numbers[list] ?? {})) if (Number(entity) in next[list]) expect(next[list][Number(entity)]).toBe(number);
                    }
                    const first_with = new Map<number, number>();
                    for (const { entity_number, line: first } of reads[0].belt_tiles) {
                        const number = numbers.belts?.[entity_number];
                        if (number !== undefined && !first_with.has(number)) first_with.set(number, first);
                    }
                    for (const first of new Set(first_with.values())) expect(next.belts[first]).toBe(Math.min(...[...first_with].filter(([, owner]) => owner === first).map(([number]) => number)));
                }
                numbers = next;
            }
        }
    });
});

it("give a sample with other numbers the same rows, but for the numbers and what refers to them", () => {
    const file = "science/military/military-240.scaffold";
    const samples = path.resolve(__dirname, "../../resources/config-samples");
    const text = fs.readFileSync(path.join(samples, file), "utf8").trim();
    const { build, inputs } = settle(text);
    const stored = saved(text, inputs, build);
    // reversed: the rows stay in the order of the entity numbers
    const other = (table: Record<string, number>) => Object.fromEntries(Object.entries(table).map(([entity, id]) => [entity, 1000 - id]));
    const numbers = Object.fromEntries(Object.entries(stored.numbers!).map(([list, table]) => [list, other(table)])) as StoredNumbers;
    const read = readStored({ ...stored, numbers });
    expect(read.numbers).toEqual(numbers);

    const { taken, renumbered } = inPasteNumbers(read.build, build);
    expect(renumbered).toEqual(["machines", "inserters", "belts", "chests"]);
    // the drops of the output lines and the belts of the suggested rate are listed by number, and two equal belts are told apart by it
    const rowsOf = ({ machines, drills, inserters, belts, chests, research }: typeof taken) => ({ machines, drills, inserters, belts, chests, research });
    expect(rowsOf(taken)).toEqual(rowsOf(takenOf(build)));
});
