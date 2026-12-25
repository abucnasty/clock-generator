import {figuresOf, handsOf, HandFigures, repeatedHandsOf, summarise} from "./analysis";
import {DropCase, DropRun, keptScenarios} from "./cases";
import {keptLane} from "./lane";
import {DropRecording, TrimmedRecording, TrimmedScenario} from "./recording";

/** The figures of every complete hand of a run's scenarios, small enough to compare a fresh game run with the kept recording */
export interface RunFigures {
    [scenario: string]: {pickups: number[]; hands: (HandFigures | null)[]};
}

export function runFigures(recording: TrimmedRecording): RunFigures {
    const figures: RunFigures = {};
    for (const scenario of recording.info.scenarios) {
        const summary = summarise(recording, scenario.name);
        figures[scenario.name] = {pickups: summary.pickups, hands: summary.hands.map(figuresOf)};
    }
    return figures;
}

/** What a recording keeps of a full one: the hands and their stacks of every scenario, and the few facts of the run the checks read; the lane too where the run says so */
export function trimRecording(full: DropRecording, run: DropRun): TrimmedRecording {
    const kept = keptScenarios(run);
    const names = new Set(kept.map(it => it.name));
    const trimmed = (scenario: DropCase): TrimmedScenario => {
        const rows = full.runs[scenario.name].length;
        if (scenario.brief) return {rows, hands: [], repeated: repeatedHandsOf(full, scenario.name), lane: keptLane(full, scenario.name)};
        return {rows, hands: handsOf(full, scenario.name), ...(run.lane && {lane: keptLane(full, scenario.name)})};
    };
    return {
        info: {
            scenarios: full.info.scenarios.filter(it => names.has(it.name)).map(({name, flows, pickup, drop_target, allow_custom_vectors, drop}) =>
                ({name, flows, pickup, drop_target, allow_custom_vectors, drop: {u: drop.u}})),
            force: {belt_stack_size_bonus: full.info.force.belt_stack_size_bonus},
            research_unchanged: full.info.research_unchanged,
            factorio: full.info.factorio,
        },
        scenarios: Object.fromEntries(kept.map(scenario => [scenario.name, trimmed(scenario)])),
    };
}
