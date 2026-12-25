import { JoinModel } from "../../../../src/entities/belt/join/join-model";
import { STEP } from "../../../../src/entities/belt/join/join-rules";
import { ExtraStep, OTHER, Side, SIDES, SplitterCopy } from "./cases";
import { differences, LaneDifference, replay, SplitterRecording } from "./recording";
import { OTHER_RULES, Rule, RULE, SplitterReference } from "./reference";

/**
 * Judges a recording against the rule. `choicesOf` takes every tick on its own: from the recorded stacks it asks the rule
 * for one choice, so that a difference elsewhere (a step before the splitter, a landing from the side) does not count
 * against it. `verdictOf` names a held-out copy as "agrees", "fails" or "not decided". Written before the second run.
 */

type Recorded = Pick<SplitterRecording, "lines" | "rows">;
interface Place { line: string; position: number }

/** For each tick, where each stack is, by its number */
const placesOf = ({ lines, rows }: Recorded): Map<number, Place>[] =>
    rows.map(stacks => new Map(stacks.map(([line, position, id]) => [id, { line: lines[line][0], position }])));

/** A head at the edge of a splitter's input line in a tick: the output and the position the rule gives it, and the game; null where it stays */
export interface Choice {
    t: number;
    splitter: number;
    lane: 1 | 2;
    input: Side;
    stack: number;
    /** Its position on the input line a tick before */
    from: number;
    rule: { output: Side; position: number } | null;
    game: { output: Side; position: number } | null;
}

export const isWrong = ({ rule, game }: Choice): boolean => rule?.output !== game?.output || rule?.position !== game?.position;

/**
 * Every choice at every splitter of a copy. For each tick and lane: the outputs and the lines after them hold the stacks the
 * recording has there, less those that crossed in this tick; the heads that the next step would take past the edge are
 * tried in the rule's order; each then goes where the game put it, and the remembered sides follow the game's stacks.
 */
export function choicesOf(copy: SplitterCopy, recording: Recorded, rule: Rule = RULE): Choice[] {
    const places = placesOf(recording);
    const by_id = new Map(copy.layout.lines.map(line => [line.id, line]));
    return copy.layout.splitters!.flatMap((splitter, index) => {
        const behind = new Set<string>();
        for (const id of Object.values(splitter.outputs).flat()) for (let at: string | undefined = id; at !== undefined; at = by_id.get(at)!.feeds) behind.add(at);
        const inputs = Object.values(splitter.inputs).flat();
        const reference = new SplitterReference({ splitters: [splitter], lines: copy.layout.lines.filter(({ id }) => behind.has(id) || inputs.includes(id)) }, rule);
        const line = (id: string) => reference["line"](id);
        const choices: Choice[] = [];
        for (let t = 1; t < places.length; t++) {
            const before = [...places[t - 1]].filter(([, { line: at }]) => inputs.includes(at));
            const crossed = new Set(before.map(([id]) => id).filter(id => { const now = places[t].get(id); return now && !inputs.includes(now.line); }));
            for (const id of behind) line(id).stacks = [];
            for (const [id, { line: at, position }] of places[t]) if (behind.has(at) && !crossed.has(id)) line(at).stacks.push({ id, position });
            for (const id of behind) line(id).stacks.sort((a, b) => a.position - b.position);
            for (const lane of [0, 1] as const) {
                const memory = reference["memory"][lane];
                const first = memory.input;
                for (const input of [first, OTHER[first]]) {
                    const own = splitter.inputs[input][lane];
                    for (const [id, { position: from }] of before.filter(([, { line: at }]) => at === own).sort((a, b) => a[1].position - b[1].position)) {
                        if (from >= STEP && !crossed.has(id)) continue;
                        const remembered = { ...memory };
                        const find = (at: (output: string) => number | undefined): Choice["rule"] => {
                            for (const output of SIDES) { const position = at(splitter.outputs[output][lane]); if (position !== undefined) return { output, position }; }
                            return null;
                        };
                        if (from < STEP) reference["handOver"](line(own), id, from, input === first);
                        const ruled = find(output => line(output).stacks.find(stack => stack.id === id)?.position);
                        const now = places[t].get(id);
                        const game = find(output => (now?.line === output ? now.position : undefined));
                        const choice: Choice = { t, splitter: index, lane: lane === 0 ? 1 : 2, input, stack: id, from, rule: ruled, game };
                        choices.push(choice);
                        if (!isWrong(choice)) continue;
                        // go on from what the game did
                        for (const output of SIDES) line(splitter.outputs[output][lane]).stacks = line(splitter.outputs[output][lane]).stacks.filter(stack => stack.id !== id);
                        Object.assign(memory, remembered);
                        if (!game) continue;
                        reference["insert"](line(splitter.outputs[game.output][lane]), { id, position: game.position });
                        if (rule.output_memory === "not-taken") memory.output = OTHER[game.output];
                        if (rule.output_memory === "switch") memory.output = OTHER[memory.output];
                        if (rule.input_memory === "not-served") memory.input = OTHER[input];
                    }
                }
            }
        }
        return choices;
    }).sort((a, b) => a.t - b.t);
}

/** Moves from one line to another that the layout does not have: a line that is named wrong shows here, whatever the rule says */
export function strangeMoves(copy: SplitterCopy, recording: Recorded): string[] {
    const { lines, splitters, side_loads } = copy.layout;
    const allowed = new Set(lines.flatMap(({ id, feeds }) => (feeds === undefined ? [] : [`${id}>${feeds}`])));
    for (const { inputs, outputs } of splitters!) for (const lane of [0, 1]) for (const a of SIDES) for (const b of SIDES) allowed.add(`${inputs[a][lane]}>${outputs[b][lane]}`);
    for (const { sender, receiver } of side_loads ?? []) allowed.add(`${sender}>${receiver}`);
    const strange = new Set<string>();
    const name = (line: number) => recording.lines[line][0];
    // each stack's line in the tick before; a stack that is gone does not come back
    const last: (number | undefined)[] = [];
    recording.rows.forEach((stacks, t) => {
        for (const [line, , id] of stacks) {
            const from = last[id];
            if (from === line) continue;
            if (from !== undefined && !allowed.has(`${name(from)}>${name(line)}`)) strange.add(`${name(from)}>${name(line)} (tick ${t})`);
            last[id] = line;
        }
    });
    return [...strange];
}

/** The lines before any splitter of the copy: a stack there has a choice still to come */
export function linesBefore(copy: SplitterCopy): Set<string> {
    const before = new Set(copy.layout.splitters!.flatMap(({ inputs }) => Object.values(inputs).flat()));
    for (let size = 0; size !== before.size;) {
        size = before.size;
        for (const { id, feeds } of copy.layout.lines) if (feeds !== undefined && before.has(feeds)) before.add(id);
    }
    return before;
}

/**
 * "agrees": every stack has the rule's line, position and number in every tick. "fails": some choice at a splitter is not
 * the rule's, given the recorded stacks. "not decided": every choice is the rule's, and the first difference of each lane is
 * of stacks before a splitter. "other": every choice is the rule's and a first difference is behind the splitters.
 */
export type Verdict = "agrees" | "fails" | "not decided" | "other";

export interface Judged {
    verdict: Verdict;
    differences: LaneDifference[];
    /** Heads at an edge, those of them that crossed, and the choices that are not the rule's */
    choices: number;
    crossed: number;
    wrong: Choice[];
    /** For a copy that is not decided: the steps before a splitter that the game has more than the rule, and what differs with them */
    recorded_steps?: ExtraStep[];
    with_recorded_steps?: LaneDifference[];
    /** The other rules (OTHER_RULES) that these rows refute */
    refutes: string[];
}

export function verdictOf(copy: SplitterCopy, recording: SplitterRecording): Judged {
    const choices = choicesOf(copy, recording);
    const wrong = choices.filter(isWrong);
    const found = differences(recording, replay(copy, recording));
    const before = linesBefore(copy);
    const isBefore = ({ game, model }: LaneDifference) => [...game, ...model].every(stack => before.has(stack.split("@")[0]));
    const verdict = !found.length ? "agrees" : wrong.length ? "fails" : found.every(isBefore) ? "not decided" : "other";
    const steps = verdict === "agrees" ? undefined : recordedSteps(copy, recording);
    return {
        verdict, differences: found, choices: choices.length, crossed: choices.filter(choice => choice.game).length, wrong,
        ...(steps?.length && { recorded_steps: steps, with_recorded_steps: differences(recording, replay(copy, recording, RULE, steps)) }),
        refutes: Object.entries(OTHER_RULES).filter(([, part]) => differences(recording, replay(copy, recording, { ...RULE, ...part })).length).map(([name]) => name),
    };
}

/** The steps that the recording has more than the rule, one after the other, as long as the first difference is one step (32) of one stack on one line before a splitter */
function recordedSteps(copy: SplitterCopy, recording: SplitterRecording): ExtraStep[] {
    const before = linesBefore(copy);
    const steps: ExtraStep[] = [];
    while (steps.length < 50) {
        const next = differences(recording, replay(copy, recording, RULE, steps)).sort((a, b) => a.t - b.t)[0];
        if (!next || next.game.length !== 1 || next.model.length !== 1) return steps;
        const [game, model] = [next.game[0], next.model[0]].map(text => text.match(/^(.*)@(\d+)#(\d+)$/)!.slice(1));
        if (game[0] !== model[0] || game[2] !== model[2] || !before.has(game[0]) || Number(model[1]) - Number(game[1]) !== STEP) return steps;
        steps.push({ t: next.t, stack: Number(game[2]) });
    }
    return steps;
}

/** A stack that comes onto a belt from the side, or waits there, as the join model does it (`model`) and as the game does (`game`) */
export interface LandingDifference { t: number; stack: number; from: string; model: string; game: string }

/**
 * The movement behind the splitters of the crossed feeds, a tick at a time: the join model gets the recorded stacks of a
 * tick and moves them once. The lines are those behind the splitters; the heads that cross in the tick are left out.
 */
export function landingsOf(copy: SplitterCopy, recording: SplitterRecording): { landings: number; different: LandingDifference[] } {
    const before = linesBefore(copy);
    const lines = copy.layout.lines.filter(({ id }) => !before.has(id));
    const senders = new Set(copy.layout.side_loads!.map(({ sender }) => sender));
    const places = placesOf(recording);
    const ends = new Map(lines.filter(line => line.end).map(line => [line.id, line.end!]));
    const different: LandingDifference[] = [];
    let landings = 0;
    const text = (place?: Place) => (place ? `${place.line}@${place.position}` : "gone");
    for (let t = 1; t < places.length; t++) {
        // an end changed in the tick before acts from this one
        const model = new JoinModel({ lines: lines.map(line => (line.end ? { ...line, end: ends.get(line.id) } : line)), side_loads: copy.layout.side_loads });
        const changes = recording.ends.filter(end => end[0] === t - 1).map(([, line, end]) => ({ line, end }));
        const stacks = [...places[t - 1]].filter(([, { line }]) => !before.has(line));
        const ids = model.tick({ end_changes: changes, put_ons: stacks.map(([, place]) => ({ ...place, time: "after-movement" as const })) });
        for (const { line, end } of changes) ends.set(line, end);
        model.tick();
        const moved = new Map(model.stacks().map(stack => [stack.id, stack]));
        stacks.forEach(([id, from], i) => {
            const now = places[t].get(id);
            if (senders.has(from.line) && now && now.line !== from.line) landings++;
            if (text(moved.get(ids[i])) !== text(now)) different.push({ t, stack: id, from: text(from), model: text(moved.get(ids[i])), game: text(now) });
        });
    }
    return { landings, different };
}
