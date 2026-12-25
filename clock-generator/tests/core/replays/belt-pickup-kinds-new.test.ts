import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { keyText, readKindTraces, replayKindTrace } from "./belt-pickup-kinds";

/**
 * The arm of every electric inserter in front of a belt and at a bend, against the game: one recorded game for each kind
 * of place (kinds/new/), each with every kind, quality and hand of the matrix. They belong to no set of recorded-sets.json
 * and decide no key's admission: at a bend the set bends does, and the generator admits the end of a straight belt for the
 * legendary stack inserter alone. Of the games in line with an underground belt two are mirrored, and the set in-line-one-item holds the third.
 */

/** The traces that differ from the game, by game: the inserter's number in it, and the first sample that differs */
const DIFFERS: Record<string, Record<number, number>> = {
    // an uncommon basic, bulk and stack inserter
    "long-all-bend-right-upstream-turbo-4-moving-both": { 2: 75, 3: 75, 32: 3, 33: 3, 43: 3, 44: 3 },
    // a normal basic inserter, an uncommon and a rare stack inserter
    "long-all-bend-right-open-side-turbo-4-moving-both": { 0: 91, 1: 91, 43: 7, 44: 7, 46: 7, 47: 7 },
    // the legendary stack inserter with a hand of 15, whose arm has a model of its own
    "long-all-front-straight-end-turbo-4-backed-both-mirror-yes": { 53: 17 },
};

const folder = path.join(game_fixture_paths.KINDS, "new");
const games = fs.readdirSync(folder).sort().map(file => ({ game: path.basename(file, ".json.zst"), traces: readKindTraces(path.join(folder, file)) }));

test("one game for each kind of place, with every inserter of the matrix", () => {
    expect(games.map(({ traces }) => traces[0].key.layout).sort()).toEqual([
        "bend-left-terminal", "bend-right-open-side", "bend-right-upstream", "front-entrance", "front-exit", "front-straight-end", "over-hood-exit",
    ]);
    for (const { game, traces } of games) {
        expect(new Set(traces.map(trace => keyText(trace.key))).size, game).toBe(55);
        expect(new Set(traces.map(trace => trace.key.layout)).size, game).toBe(1);
    }
    expect(Object.keys(DIFFERS).filter(game => !games.some(it => it.game === game))).toEqual([]);
});

describe.each(games)("$game", ({ game, traces }) => {
    test.each(traces.map((trace, index) => [`${index}: ${keyText(trace.key)}`, trace, DIFFERS[game]?.[index] ?? null] as const))("%s", (_name, trace, differs) => {
        const { first } = replayKindTrace(trace);
        if (differs === null) expect(first).toBeNull();
        else expect(first).toMatchObject({ sample: differs });
    });
});
