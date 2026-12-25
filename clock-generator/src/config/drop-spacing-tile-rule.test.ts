import { describe, expect, it } from "vitest";
import { dropSpacing } from "./drop-spacing";
import { grenade, starts } from "../../tests/config/grenade-build";

// The longest test of drop-spacing.test.ts, in a file of its own so that it runs beside the others.
describe("the drops of the grenade build onto its belt", () => {
    it("agree with the rule of the tiles for every spacing 1 to 28 and distance 1 to 13 between a copy's inserters, 7 copies on 14 tiles", async () => {
        const base = await grenade();
        const rule = (pitch: number, apart: number) => pitch % 7 === 0 ? false : pitch % 2 === 0 ? apart % 2 === 1 : apart === 7;
        for (let pitch = 1; pitch <= 28; pitch++) {
            for (let apart = 1; apart <= 13; apart++) {
                const config = structuredClone(base);
                config.setpoint.copy_offset = { x: pitch, y: 0 };
                for (const [one, two] of [[0, 1], [6, 7]]) config.inserters[two].position = { x: config.inserters[one].position!.x + apart, y: config.inserters[two].position!.y };
                const fits = dropSpacing(config, starts({ 1: 0, 2: 0, 7: 0, 8: 0 }), 112)!.lines.every(line => line.fits);
                expect(fits, `pitch ${pitch}, apart ${apart}`).toBe(rule(pitch, apart));
            }
        }
    });
});
