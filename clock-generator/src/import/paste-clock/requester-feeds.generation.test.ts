import fs from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { simulateRecording } from "../../verification/simulated-recording";
import type { FactorioData } from "../../data/factorio-data-types";
import { importBlueprint, type ImportInputs } from "../index";
import { pasteConfigOf } from "../../../tests/import/paste-clock/paste-clock-helpers";

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, "../../..", file), "utf8");
const data = JSON.parse(read("resources/data-filtered.json")) as FactorioData;
const research = JSON.parse(read("src/import/fixtures/parts/all-research.json")) as ImportInputs["research"];

async function feed(count: number) {
    const item = "iron-plate";
    const entities = [
        { entity_number: 1, name: "requester-chest", position: { x: 0.5, y: -0.5 },
            request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: item, count }] }] } },
        { entity_number: 2, name: "bulk-inserter", position: { x: 0.5, y: 0.5 } },
        { entity_number: 3, name: "assembling-machine-3", position: { x: 0.5, y: 2.5 }, recipe: "iron-gear-wheel" },
        { entity_number: 4, name: "bulk-inserter", position: { x: 0.5, y: 4.5 } },
        { entity_number: 5, name: "infinity-chest", position: { x: 0.5, y: 5.5 },
            infinity_settings: { remove_unfiltered_items: true } },
    ];
    const payload = JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } });
    const text = "0" + Buffer.from(pako.deflate(payload)).toString("base64");
    const build = importBlueprint(text, { research, answers: {} }, data);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") throw new Error(build.problem);
    expect(build.chests).toContainEqual(expect.objectContaining({ type: "infinity-chest", remove_unfiltered_items: false }));
    const input = build.entities.find(e => e.entity_number === 2)?.row?.id;
    expect(input).toBeDefined();
    const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: { name: "iron-gear-wheel", quality: "normal" }, copies: 1, items_per_second: 1 })));
    const windows = Object.fromEntries(config.inserters.map(i => [`inserter:${i.id}`, [{ start: 0, end: 120 }]]));
    const series = simulateRecording(config, windows, 120, 3600).inserters.find(i => i.id === input)!.samples.held_count;
    return {
        largestHand: Math.max(...series),
        delivered: series.reduce((sum, held, i) => sum + (held === 0 ? series[i - 1] ?? 0 : 0), 0),
    };
}

it("supplies repeated hands larger than a request of one in the core", async () => {
    const one = await feed(1);
    const ten = await feed(10);
    expect(one).toEqual(ten);
    expect(one.largestHand).toBeGreaterThan(1);
    expect(one.delivered).toBeGreaterThan(10);
});
