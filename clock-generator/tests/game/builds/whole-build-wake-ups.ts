import fs from "fs";
import path from "path";
import {parseConfigFromObject} from "../../../src/config/config-browser";
import {matchRecordingToConfig} from "../../../src/verification/entity-matching";
import type {EntityMatch} from "../../../src/verification/entity-matching";
import type {Recording} from "../../../src/verification/recording";
import {wakeUpsOfRecording} from "../../../src/verification/recording-wake-ups";

/**
 * Prints the wake-ups a minute of the whole chemical science build (52 machines, 120 inserters) in total and for each group of inserters.
 * The config holds every inserter of the build, so the takes of all copies from the shared lanes are counted. It asserts nothing and gives back the lines.
 */
export function printWholeBuildWakeUps(recording: Recording, from_sample: number, matchOf?: (recording: Recording) => EntityMatch): string[] {
    const lines: string[] = [];
    const print = (line: string) => { lines.push(line); console.info(line); };
    try {
        const config = parseConfigFromObject(JSON.parse(fs.readFileSync(path.join(__dirname, "chemical-science-240-whole-build.config.json"), "utf8")));
        const match = matchOf?.(recording) ?? matchRecordingToConfig(recording, config);
        const counted = wakeUpsOfRecording(recording, match, from_sample, recording.sample_count, config);
        const recipes = new Map(config.machines.map(machine => [machine.id, machine.recipe.name]));
        const endOf = (end: {type: string; id: number}) => end.type === "machine" ? recipes.get(end.id)! : end.type;
        const groups = new Map<string, {inserters: number; wake_ups: number}>();
        config.inserters.forEach((inserter, index) => {
            const key = `${endOf(inserter.source)} to ${endOf(inserter.sink)}`;
            const group = groups.get(key) ?? {inserters: 0, wake_ups: 0};
            const row = counted.inserters.find(it => it.inserter_id === `inserter:${inserter.id ?? index + 1}`);
            groups.set(key, {inserters: group.inserters + 1, wake_ups: group.wake_ups + (row?.wake_ups_per_minute ?? 0)});
        });
        const complete = match.inserters.size === config.inserters.length && match.machines.size === config.machines.length
            && match.unmatched_recorded_inserters.length === 0;
        print(`WHOLE BUILD wake-ups a minute from sample ${from_sample} to ${recording.sample_count}: ${counted.wake_ups_per_minute.toFixed(1)} `
            + `(${complete ? "complete" : "NOT COMPLETE"}: ${match.inserters.size} of ${config.inserters.length} inserters and ${match.machines.size} of ${config.machines.length} machines matched, `
            + `${match.unmatched_recorded_inserters.length} recorded inserters not matched)`);
        for (const [key, group] of groups) print(`WHOLE BUILD ${key}: ${group.inserters} inserters, ${group.wake_ups.toFixed(1)} wake-ups a minute`);
    } catch (error) {
        print(`WHOLE BUILD wake-ups could not be counted: ${error instanceof Error ? error.message : String(error)}`);
    }
    return lines;
}
