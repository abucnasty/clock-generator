import fs from "fs/promises";
import { argValue } from "./cli-arguments";
import path from "path";
import { loadConfigFromFile } from "./config/loader";
import "./data/factorio-data-file";
import { recordInFactorio } from "./harness/factorio-harness";
import { clockOfBlueprintString } from "./harness/factorio-harness-blueprint";
import { Seed } from "./harness/factorio-harness-checks";
import { summarizeRecording } from "./harness/recording-summary";

function argFlag(name: string): boolean {
    return process.argv.includes(`--${name}`);
}

/** The text of a file when the value names one (or starts with @), else the value itself */
async function fileOrText(value: string): Promise<string> {
    const file = value.startsWith("@") ? value.slice(1) : value;
    const text = await fs.readFile(file, "utf-8").catch(() => null);
    if (text === null && value.startsWith("@")) {
        throw new Error(`Cannot read ${file}`);
    }
    return (text ?? value).trim();
}

function usage(): never {
    console.error([
        "Usage: npm run record -- --blueprint=<file or string> --save=<save.zip> --out=<recording.json> [options]",
        "  --factorio=<path>     Factorio executable or install folder (default: $FACTORIO_PATH)",
        "  --save=<save.zip>     save to build in, with the recorder mod's dependencies (default: $FACTORIO_HARNESS_SAVE); it is copied, never changed",
        "  --ticks=<n>           ticks to record (default 600, at most 72000); with a clock, whole clock periods until at least this many",
        "  --warmup=<n>          ticks the build runs before it is seeded and recorded, so belts fill (default 0; it always runs one)",
        "  --settle=<ticks>      ticks the build runs on its clock and seeds before it is recorded (default 0)",
        "  --seed=<json or file> items to add right before recording, e.g.",
        "                        '[{\"target\":{\"recipe\":\"pentapod-egg\"},\"item\":\"pentapod-egg\",\"count\":10}]'",
        "                        target: name, type, recipe, unit_number; inventory: input, output, fuel, modules, chest",
        "  --clock=<file or string> --config=<config.json>",
        "                        replace the build's clock with this generated clock blueprint, wired to the inserters of the config it was made from",
        "  --unclocked           remove the build's clock and let its inserters run freely",
        "  --surface=<name>      default nauvis",
        "  --position=<x,y>      middle of the build (default: right of everything already built)",
        "  --lua=<file or code>  Lua chunk run right before recording, called with (entities, surface, area)",
        "  --work-dir=<folder>   keep Factorio's write data (log, script-output) here instead of a temporary folder",
        "  --speed=<n>           game speed (default 1000, as fast as the machine allows; 1 with --watch)",
        "  --watch               also open the game with graphics, looking at the build, to watch the run",
        "  --timeout=<seconds>   default 900",
    ].join("\n"));
    process.exit(2);
}

async function main() {
    const blueprint = argValue(process.argv, "blueprint");
    const factorio = argValue(process.argv, "factorio") ?? process.env.FACTORIO_PATH;
    const save = argValue(process.argv, "save") ?? process.env.FACTORIO_HARNESS_SAVE;
    const out = argValue(process.argv, "out");
    if (!blueprint || !out) {
        usage();
    }
    if (!factorio || !save) {
        console.error(!factorio
            ? "Where is Factorio? Pass --factorio=<executable or install folder> or set FACTORIO_PATH."
            : "Which save? Pass --save=<save.zip> or set FACTORIO_HARNESS_SAVE.");
        process.exit(2);
    }

    const clock = argValue(process.argv, "clock");
    const config_path = argValue(process.argv, "config");
    const seed = argValue(process.argv, "seed");
    const lua = argValue(process.argv, "lua");
    const position = argValue(process.argv, "position")?.split(",").map(Number);
    const work_dir = argValue(process.argv, "work-dir");

    const result = await recordInFactorio({
        factorio,
        save: path.resolve(save),
        blueprint: await fileOrText(blueprint),
        out,
        ticks: Number(argValue(process.argv, "ticks") ?? 600),
        warmup_ticks: Number(argValue(process.argv, "warmup") ?? 0),
        settle_ticks: Number(argValue(process.argv, "settle") ?? 0),
        seed: seed ? JSON.parse(await fileOrText(seed)) as Seed[] : [],
        clock: clock ? clockOfBlueprintString(await fileOrText(clock)) : undefined,
        config: config_path ? await loadConfigFromFile(config_path) : undefined,
        unclocked: argFlag("unclocked"),
        surface: argValue(process.argv, "surface"),
        position: position ? { x: position[0], y: position[1] } : undefined,
        lua: lua ? await fileOrText(lua) : undefined,
        work_dir: work_dir ? path.resolve(work_dir) : undefined,
        game_speed: Number(argValue(process.argv, "speed") ?? (argFlag("watch") ? 1 : 1000)),
        watch: argFlag("watch"),
        timeout_seconds: Number(argValue(process.argv, "timeout") ?? 900),
        // this command exists to make a recording in the game, for a clock that is new to it
        cache: false,
        log: message => console.error(message),
    });

    // progress goes to stderr; stdout is the result
    console.log(`Recording: ${result.recording_path}`);
    summarizeRecording(result.recording).forEach(line => console.log(line));
}

main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
