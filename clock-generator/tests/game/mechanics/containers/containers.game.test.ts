import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {CargoWagonConfigSchema, ConfigSchema} from "../../../../src/config";
import { recordInFactorio } from "../../../../src/harness/factorio-harness";
import { drillResourceOf } from "../../../../src/harness/factorio-harness-blueprint";
import {SlotContainer} from "../../../../src/entities/chest/slot-container";
import {composeProbeSource} from "../../helpers/probe-source";
import { FactorioDataService } from "../../../../src/data";
import { containerMechanicCases, containerProbeInput, historicalSilo, usesHistoricalSilo, handsOf, simulateContainerMechanic, type Observed } from "./container-cases";

for (const variant of containerMechanicCases()) test(`containers as chests: ${variant.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.CONTAINERS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, variant.name) : fs.mkdtempSync(path.join(os.tmpdir(), "containers-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty CONTAINERS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        const config = ConfigSchema.parse(variant.config);
        // the rule checks' variants: the inserters built the other way (CONTAINERS_BUILD_ORDER=ascending), and the build
        // moved (CONTAINERS_POSITION=x,y); the ascending order serves the inserters in the reverse of the simulator's
        // order, so it is recorded and compared but not asserted
        const order = process.env.CONTAINERS_BUILD_ORDER === "ascending" ? "ascending" : "descending";
        const [x, y] = (process.env.CONTAINERS_POSITION ?? "").split(",").map(Number);
        const position = Number.isFinite(x) && Number.isFinite(y) && process.env.CONTAINERS_POSITION ? {x, y} : undefined;
        const input = containerProbeInput(variant, config);
        const blueprint = input.blueprints[order];
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {ticks: input.ticks, ...input.probe});
        fs.writeFileSync(path.join(scratch, "blueprint.txt"), blueprint + "\n");
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua,
            out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"), ...(position && {position}),
            // the ore the config's drill mines, put under it by the harness
            drill_resource: drillResourceOf({config}),
            ticks: input.recording_ticks, warmup_ticks: input.warmup_ticks, settle_ticks: input.settle_ticks, seed: input.seed, unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 300, log() {},
        });
        const report = JSON.parse(fs.readFileSync(path.join(scratch, "game/script-output/containers-probe.json"), "utf8"));
        const game: Observed = {
            hands: (report.hands as {hand: string}[][]).map(changes => handsOf(Object.values(changes).map(change => change.hand))),
            held: Object.values(report.held) as string[],
            ...(report.slots && {slots: Object.values(report.slots) as string[]}),
            ...(report.rocket && {rocket: report.rocket, input: report.input}),
            ...(report.fill && {fill: Object.values(report.fill) as number[]}),
            ...(report.chest && {chest: report.chest}),
        };
        const historical = usesHistoricalSilo(variant.name);
        const comparison = historical ? historicalSilo(input) : simulateContainerMechanic(config, input.ticks, input.fill_ticks);
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({order, position: position ?? null, game, ...(historical ? {historical_typescript: comparison, source: "35a53566"} : {simulated: comparison}),
            rocket_parts: report.rocket_parts, drill: report.drill}, null, 2) + "\n");
        if (report.rocket_parts !== undefined) expect(report.rocket_parts, "the silo crafted nothing").toBe(0);
        if (variant.probe.infinity) {
            // the chest's own slots, read in the game: its items in the game's inventory order, whatever its filters say
            const slots = (report.infinity_slots as string[]).filter(slot => slot !== "").map(slot => slot.split(":")[0]);
            const chest = config.chests!.find(chest => chest.type === "infinity-chest")!;
            const items = chest.type === "infinity-chest" ? chest.item_filter.map(filter => filter.item_name) : [];
            expect(slots).toEqual([...items].sort((a, b) => FactorioDataService.itemInventoryRankOrThrow(a) - FactorioDataService.itemInventoryRankOrThrow(b)));
        }
        if (variant.probe.sidecar) {
            // Recorder uses the real Sidecar extraction/export pipeline when it starts this capture.
            const recording = JSON.parse(fs.readFileSync(path.join(scratch, 'recording.json'), 'utf8'));
            const exported = (Object.values(recording.config.chests) as { type: string, slot_filters: object[] }[]).find(chest => chest.type === 'cargo-wagon');
            const expected = config.chests!.find(chest => chest.type === 'cargo-wagon')!;
            // Sidecar exports both game markers as blocked slots, naming no item
            expect(exported).toMatchObject({ slot_filters: expected.slot_filters });
            expect(exported!.slot_filters.every(filter => !('item' in filter))).toBe(true);
            const imported = SlotContainer.fromConfig(CargoWagonConfigSchema.parse(exported), [{ name: "iron-plate", quality: "normal" }]);
            expect(imported.getCapacity({ name: "iron-plate", quality: "normal" })).toBe(100);
            expect(imported.contents).toEqual([]);
            expect(game.slots?.[0]).toBe('iron-plate:100');
            expect(game.slots?.slice(1).every(slot => slot === '')).toBe(true);
        }
        if (order === "descending") {
            // a drill's container fills by the same amounts a tick, from the tick the drill first drops: the game's drill
            // has no mining target in the recording's first tick, so it drops a tick after the simulator's
            const {fill: game_fill, ...game_rest} = game, {fill: simulated_fill, ...simulated_rest} = comparison;
            if (variant.warmup_ticks === undefined) expect(simulated_rest).toEqual(game_rest);
            // started warm, the game's taker is in another phase of its swings than the simulator's, which starts empty:
            // what the container holds is compared
            else expect(simulated_rest.chest).toEqual(game_rest.chest);
            if (game_fill && simulated_fill) {
                const from = game_fill.findIndex(total => total > 0), simulated_from = simulated_fill.findIndex(total => total > 0);
                expect(from - simulated_from, "the game's first drop, a tick after the simulator's").toBe(1);
                expect(simulated_fill.slice(simulated_from, simulated_from + game_fill.length - from)).toEqual(game_fill.slice(from));
            }
        }
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 360_000);
