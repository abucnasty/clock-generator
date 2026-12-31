// What a read gives back to a build: the page keeps each record that says the same as before as the same object, and loses nothing of the others.
import { expect, it } from "vitest";
import { at, belts, buildOf, DATA, recordsOf } from "../../../tests/import/layout-builds";
import { readStoredBuild } from "../../stored-build/read";
import type { StoredBuild } from "../build";
import { withReadRecords } from "./of-read";

const UNREAD = recordsOf(buildOf([at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel", tags: { mod: 1 } }), at(2, "stack-inserter", 1.5, -0.5), ...belts(31, 3, 0.5, -1.5), at(90, "medium-electric-pole", 9.5, 9.5)]));
function readOf(build: StoredBuild) {
    const read = readStoredBuild(build, DATA);
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    return read;
}

it("puts the numbers into the records and changes nothing else, and the same build is given back once it has them", () => {
    const build = withReadRecords(UNREAD, readOf(UNREAD));
    expect(build.entities.map(({ number }) => number)).toEqual([1, 1, 1, 1, 1, undefined]);
    expect({ ...build, entities: build.entities.map(({ number: _number, ...record }) => record) }).toStrictEqual(UNREAD);
    expect(withReadRecords(build, readOf(build))).toBe(build);
    // only the record without its number is a new object
    const [machine, inserter, ...others] = build.entities;
    const { number: _number, ...bare } = inserter;
    const again = withReadRecords({ ...build, entities: [machine, bare as typeof inserter, ...others] }, readOf(build));
    expect(again.entities[1]).toStrictEqual(inserter);
    expect(again.entities[0]).toBe(machine);
});

it("keeps all of a record whose prototype the game data did not have when it was saved", () => {
    const { kind: _kind, recipe, number: _number, ...machine } = UNREAD.entities[0] as StoredBuild["entities"][number] & { recipe: string };
    const saved = { ...UNREAD, entities: [{ ...machine, kind: "other", number: 7, blueprint_rest: { ...machine.blueprint_rest, recipe } }, ...UNREAD.entities.slice(1)] } as StoredBuild;
    expect(withReadRecords(saved, readOf(saved)).entities[0]).toStrictEqual({ ...UNREAD.entities[0], number: 7 });
});
