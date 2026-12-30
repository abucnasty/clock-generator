// "Inserter 5" stays the same inserter after a save: the rules of the stored numbers.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, buildOf, readStored, saved, settle, takenOf, type RawEntity } from "../../tests/import/layout-builds";
import { followRowNumbers } from "../config/row-numbers";
import type { ImportNumbers } from "../import";

/** A unit of gears at `x`: machine `n`, its inserters `n + 1` and `n + 2`, from the belt at y -1.5 onto the one at y 4.5 */
const unit = (n: number, x: number): RawEntity[] => [at(n, "assembling-machine-3", x, 1.5, { recipe: "iron-gear-wheel" }), arm(n + 1, x, -0.5), arm(n + 2, x, 3.5)];
/** Three units on an input belt (41-52) and an output belt (61-72) */
const UNITS = [...unit(1, 1.5), ...unit(11, 5.5), ...unit(21, 9.5), ...belts(41, 12, 0.5, -1.5), ...belts(61, 12, 0.5, 4.5)];
const numbersOf = (entities: readonly RawEntity[], numbers: ImportNumbers) => readStored(buildOf(entities, { numbers })).numbers;
const without = (...gone: number[]) => UNITS.filter(({ entity_number }) => !gone.includes(entity_number));
/** The number of each stated piece */
const pieces = (first: number, last: number, number: number) => Object.fromEntries(Array.from({ length: last - first + 1 }, (_, index) => [first + index, number]));

describe("the stored numbers", () => {
    it("give a new row the number after the highest, in the order of the entity numbers, and stay after a second read", () => {
        const numbers = numbersOf(UNITS, { machines: { 11: 7 } });
        expect(numbers.machines).toEqual({ 1: 8, 11: 7, 21: 9 });
        expect(numbersOf(UNITS, numbers)).toEqual(numbers);
    });

    it("leave out an entity that is gone and keep one that is in no row, and give a gone number again only when it was the highest", () => {
        // 41 is a belt, so it is in no row of the machines; 99 is no entity, and its number still counts for the new row
        expect(numbersOf(UNITS, { machines: { 1: 1, 11: 2, 41: 5, 99: 6 } }).machines).toEqual({ 1: 1, 11: 2, 21: 7, 41: 5 });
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
        const stored: ImportNumbers = { machines: { 1: 9, 11: 4 }, inserters: { 12: 8, 22: 2 } };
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

it("give a sample with other numbers the same rows, but for the numbers and what refers to them", () => {
    const file = "science/military/military-240.scaffold";
    const samples = path.resolve(__dirname, "../../resources/config-samples");
    const text = fs.readFileSync(path.join(samples, file), "utf8").trim();
    const { build, inputs } = settle(text);
    const stored = saved(text, inputs, build);
    // reversed, so that the order of each list changes too
    const other = (table: Record<string, number>) => Object.fromEntries(Object.entries(table).map(([entity, id]) => [entity, 1000 - id]));
    const numbers = Object.fromEntries(Object.entries(stored.numbers!).map(([list, table]) => [list, other(table)])) as ImportNumbers;
    const read = readStored({ ...stored, numbers });
    expect(read.numbers).toEqual(numbers);

    const { machines, drills, inserters, belts, chests, research } = takenOf(read.build);
    const back = <Row extends { id?: number }>(rows: readonly Row[]): Row[] => rows.map(row => ({ ...row, id: 1000 - row.id! })).sort((a, b) => a.id - b.id);
    const followed = followRowNumbers({ machines: back(machines), drills: { configs: back(drills) }, inserters: back(inserters), belts: back(belts), chests: back(chests), research }, (_, id) => 1000 - id);
    const sorted = Object.fromEntries(Object.entries(followed.research.base).map(([list, rows]) => [list, [...rows].sort((a, b) => a.id - b.id)]));
    expect({ ...followed, research: { ...followed.research, base: sorted } })
        .toEqual({ machines: build.machines, drills: { configs: build.drills }, inserters: build.inserters, belts: build.belts, chests: build.chests, research: build.research });
});
