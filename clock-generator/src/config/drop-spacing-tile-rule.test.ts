import { describe, expect, it } from "vitest";
import { BeltSpeed } from "../entities/belt";
import { collisionsOf, dropSpacing, handsFit } from "./drop-spacing";
import { grenade, starts } from "../../tests/config/grenade-build";

/** The places of the hands of 7 copies of two inserters. The belt of the grenade build runs west: places grow toward smaller x */
const placesOf = (pitch: number, apart: number) => Array.from({ length: 7 }, (_, copy) => [-copy * pitch, -copy * pitch - apart]).flat();

/** The pairs of hands on one tile: the belt moves 14 tiles in a window cycle and a hand takes one, so hands that start together lie on their places modulo 14 */
function pairsOnOneTile(places: readonly number[]): [number, number][] {
    const tile = places.map(place => ((place % 14) + 14) % 14);
    return tile.flatMap((one, i) => tile.flatMap((other, j): [number, number][] => j > i && one === other ? [[i, j]] : []));
}

// Layouts of whole tiles, where counting tiles gives the answer: drop-spacing.test.ts holds those where the lane has to be replayed.
describe("the drops of the grenade build onto its belt", () => {
    it("agree with the rule of the tiles for every spacing 1 to 28 and distance 1 to 13 between a copy's inserters, 7 copies on 14 tiles", () => {
        // what the count of the tiles amounts to
        const rule = (pitch: number, apart: number) => pitch % 7 === 0 ? false : pitch % 2 === 0 ? apart % 2 === 1 : apart === 7;
        for (let pitch = 1; pitch <= 28; pitch++) {
            for (let apart = 1; apart <= 13; apart++) {
                const layout = `pitch ${pitch}, apart ${apart}`;
                const places = placesOf(pitch, apart);
                const hands = places.map(place => ({ place, tick: 0, stacks: 4 }));
                const pairs = pairsOnOneTile(places);
                expect(collisionsOf(hands, BeltSpeed.TURBO_TRANSPORT_BELT, 1 / 8, 112).pairs, layout).toEqual(pairs);
                expect(handsFit(hands, BeltSpeed.TURBO_TRANSPORT_BELT, 1 / 8, 112), layout).toBe(pairs.length === 0);
                expect(pairs.length === 0, layout).toBe(rule(pitch, apart));
            }
        }
    });

    // the layouts above are hands made here: these go from the config to its hands
    it.each([
        [12, 3, true], [10, 13, true], [13, 7, true], [27, 7, true],
        [12, 4, false], [13, 3, false], [7, 7, false], [14, 3, false],
    ])("agree with it on both lines of the config: copies %i tiles apart, inserters %i, fit %s", async (pitch, apart, fits) => {
        const config = await grenade(it => {
            it.setpoint.copy_offset = { x: pitch, y: 0 };
            for (const [one, two] of [[0, 1], [6, 7]]) it.inserters[two].position = { x: it.inserters[one].position!.x + apart, y: it.inserters[two].position!.y };
        });
        const pairs = pairsOnOneTile(placesOf(pitch, apart)).length;
        expect(pairs === 0).toBe(fits);
        expect(dropSpacing(config, starts({ 1: 0, 2: 0, 7: 0, 8: 0 }), 112)!.lines.map(line => [line.inserter_ids, line.hands, line.fits, line.pairs]))
            .toEqual([[[1, 2], 14, fits, pairs], [[7, 8], 14, fits, pairs]]);
    });
});
