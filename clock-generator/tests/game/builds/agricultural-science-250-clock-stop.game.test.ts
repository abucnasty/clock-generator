import fs from "node:fs";
import path from "node:path";
import {beforeAll, expect, test} from "vitest";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {config_paths} from "../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../src/config/loader";
import {generateClockAlternatives} from "../../../src/crafting/alternatives/alternatives";
import {clockHash} from "../../../src/crafting/clock/clock-identity";
import {windowMap} from "../../../src/crafting/installation";
import {recordInFactorio} from "../../../src/harness/factorio-harness";
import {writeCommitted} from "../../committed-data.cjs";
import {composeProbeSource} from "../helpers/probe-source";
import {
    BELT_CAP_TICKS, CLOCK_ALTERNATIVE, CLOCK_SHA256, CLOCK_STOP_RUNS, PERIOD, TRIAL_TICKS, folderOf, placesOf, workOf,
} from "./agricultural-science-250-clock-stop";

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

type Config = Awaited<ReturnType<typeof loadConfigFromFile>>;
let config: Config, picked: ReturnType<typeof generateClockAlternatives>["alternatives"][number];
beforeAll(async () => {
    config = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250);
    picked = generateClockAlternatives(config, {logger: quiet}).alternatives.find(clock => clock.id === CLOCK_ALTERNATIVE)!;
    expect(clockHash(picked.result)).toBe(CLOCK_SHA256);
}, 960_000);

/**
 * The clock of agricultural science stopped by its Clock lock and started again, on five copies from the staged start. Each run takes the
 * folder CLOCK_STOP_DIR and leaves its recording there (run.jsonl.zst, one row a tick). The offline test beside this one reads the two that were kept.
 */
test.each(CLOCK_STOP_RUNS)("Agricultural science with a stopped clock: $name", async run => {
    const root = process.env.CLOCK_STOP_DIR, factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const exported = picked.result, copies = config.setpoint.copies!, anchor = config.machines.find(machine => machine.recipe.name === config.setpoint.item.name)!.position!;
    const lua = composeProbeSource(path.join(__dirname, "agricultural-science-250-clock-stop-probe.lua"), {
        item: config.setpoint.item.name, egg: "pentapod-egg", period: PERIOD, copies, copy_dx: config.setpoint.copy_offset!.x, stack_size: 4,
        inserters: placesOf(config.inserters, anchor).map((place, i) => ({...place, ...workOf(config.inserters[i])})), machines: placesOf(config.machines, anchor), belts: config.inserters.filter(it => it.source.type === "belt").map(it => it.id!),
        egg_machines: config.machines.filter(it => it.recipe.name === "pentapod-egg").map(it => it.id!), stop: run.stop, ...("cure" in run && {cure: run.cure}), last_tick: run.last_tick,
    });
    if (!root) return;
    const directory = path.resolve(root, folderOf(run.name));
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(path.join(directory, "clock.json"), JSON.stringify({alternative: picked.id, clock_sha256: clockHash(exported), windows: Object.fromEntries(windowMap(exported.clock_windows))}) + "\n");
    fs.writeFileSync(path.join(directory, "probe.lua"), lua);
    fs.writeFileSync(path.join(directory, "clock.blueprint.json"), JSON.stringify(exported.blueprint) + "\n");
    if (process.env.CLOCK_STOP_PREPARE_ONLY === "1") return;
    if (!factorio || !save || !fs.existsSync(save)) throw new Error("Factorio harness is not configured");

    const log: string[] = [];
    const recorded = await recordInFactorio({
        factorio, save, config, lua, copies,
        clock: {blueprint: encodeBlueprintFile({blueprint: exported.blueprint}), schedule: exported.schedule},
        blueprint: fs.readFileSync(path.join(path.dirname(config_paths.AGRICULTURAL_SCIENCE_250), "agricultural-250.scaffold"), "utf8").trim(),
        // the probe is the recording: the recorder adds two samples at its end
        staged_start: {trial_build_ticks: TRIAL_TICKS, saturation_cap_ticks: BELT_CAP_TICKS}, warmup_ticks: 0, settle_ticks: run.last_tick + 100, ticks: 2,
        seed: [], unclocked: false, game_speed: 1000, watch: false, cache: false, timeout_seconds: 900,
        out: path.join(directory, "recording.json"), work_dir: path.join(directory, "game"), log: message => {log.push(message);},
    }).finally(() => fs.writeFileSync(path.join(directory, "harness.log"), log.join("\n") + "\n"));
    fs.writeFileSync(path.join(directory, "start.json"), JSON.stringify({build: recorded.build, start: recorded.start}) + "\n");
    const text = fs.readFileSync(path.join(directory, "game", "script-output", "clock-stop.jsonl"), "utf8");
    writeCommitted(path.join(directory, "run.jsonl.zst"), text);
    expect(JSON.parse(text.trim().split("\n").find(line => line.startsWith("{\"ended"))!)).toMatchObject({reason: "complete"});
}, 960_000);
