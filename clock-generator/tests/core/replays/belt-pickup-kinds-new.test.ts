import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { keyText, readKindTraces, replayKindTrace } from "./belt-pickup-kinds";

/**
 * The arm of every electric inserter in front of a belt and at a bend, against the game: one recorded game for each kind
 * of place (kinds/new/), each with every kind, quality and hand of the matrix. They belong to no set of recorded-sets.json
 * and decide no key's admission: at a bend the set bends does, and at the end of a straight belt the set straight-end. Of the games in line with an underground belt two are mirrored, and the set in-line-one-item holds the third.
 */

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
});

describe.each(games)("$game", ({ traces }) => {
    test.each(traces.map((trace, index) => [`${index}: ${keyText(trace.key)}`, trace] as const))("%s", (_name, trace) => {
        expect(replayKindTrace(trace).first).toBeNull();
    });
});
