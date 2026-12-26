import { itemLabel as defaultItemLabel, type ItemRef } from "clock-generator/light";
import type { ClockAlternativeView, GenerationAssumptions, OutputDrops } from '../worker/resultTypes';
import { entityInSentence, machineInSentence, nameInSentence, sentenceStart } from './entityLabel';
import type { JudgedStart } from './judgedStart';

/** Only actual outcomes count as evaluated; the requested flag and null are never successful checks. */
export function startCheckSummary(clocks: Pick<ClockAlternativeView, 'assessment'>[], generation: GenerationAssumptions | null): string {
    const partial = generation?.complete === false ? 'This generation is incomplete. ' : '';
    if (clocks.length === 0) return `${partial}No clocks were available to check.`;
    const evaluated = clocks.filter(clock => (clock.assessment.start_dependence?.starts.length ?? 0) > 0);
    const samples = evaluated.reduce((sum, clock) => sum + clock.assessment.start_dependence!.starts.length, 0);
    if (evaluated.length === 0) {
        return partial + (generation?.startDependenceRequested === false
            ? 'Other starting states were not tried.'
            : 'Results for other starting states are unavailable.');
    }
    const missing = clocks.length - evaluated.length;
    return `${partial}Tried from ${samples} other starting states, across ${evaluated.length} of ${clocks.length} clocks.`
        + (missing > 0 ? ` Results for other starting states are unavailable for ${missing}.` : '');
}

/** The start every clock is tested from, with what it does not promise, for the Overview */
export const modeledStartText = (start: JudgedStart): string => (start === 'cold'
    ? 'Tested from a cold start: full input, empty machines and inserters, the clock at its first tick.'
    : 'Tested from the backpressure start: every machine and belt that can fill without the clock is full, the clock at its first tick.')
    + ' The clock is planned on a separate copy of the build, and rates are read at steady state, so they do not promise the setpoint in the first window cycle, or from every state a running build can be in.';
/** What the tests do not cover, last in the Overview's list */
export const START_LIMITS = 'None of this covers every stock of items in a running build, the order you build it in, how much a real belt carries, or recovery in the game.';
/** How many other places in its window cycle the clock was tried from; `checked` counts the first place too */
export const phaseChecksText = (checked: number | undefined): string => checked === undefined
    ? 'How many other places in its window cycle the clock was tried from is unavailable.'
    : `${checked <= 1 ? 'The clock was tried from one place in its window cycle.'
        : `The clock was also tried from ${checked - 1} other ${checked === 2 ? 'place' : 'places'} in its window cycle.`} More starting states can be sampled separately.`;

/** Of a selected clock whose check over a longer run could not be made (the engine's `assessment.longer_run`) */
export const LONGER_RUN_WITHOUT_ANSWER = 'The longer run gave no answer, so this check says nothing about this clock.';

const IN_EACH_OTHERS_WAY = "two that share a belt in the game could get in each other's way.";

/** Where the output inserters drop onto a belt was not given: what the simulator does instead */
export const freeLaneDropText = (belt: string): string =>
    `Where the output inserters drop onto ${belt} was not given, so each is treated as dropping onto its own stretch of empty belt; ${IN_EACH_OTHERS_WAY}`;

/** The check of the lanes the copies share ran the drops on the belt, where the build puts them; `belt` starts the sentence */
const checkedBeltDropText = (belt: string, copies: number): string =>
    `${belt}: the drop positions in your build are used, and all ${copies > 1 ? 'copies' : 'its inserters'} drop onto it together.`;

/** What the check of the shared lanes did with the drops onto a belt; null where it was not run, which says nothing of them */
function outputDropText(drop: OutputDrops, copies: number, entity_names: Record<string, string> | undefined): string | null {
    const belt = entityInSentence('belt', drop.beltId, entity_names);
    const inserter = (id: number) => entityInSentence('inserter', id, entity_names);
    switch (drop.mode) {
        case 'shared-lanes':
            return `${sentenceStart(belt)}: the drop positions you gave are used to space the drops of ${drop.inserterIds.map(inserter).join(', ')} on the belt.`;
        case 'checked-belt': return checkedBeltDropText(sentenceStart(belt), copies);
        case 'partly-checked-belt': {
            const alone = (drop.alone ?? []).map(it => inserter(it.inserterId)
                + (it.copies === undefined ? '' : ` of ${it.copies.length === 1 ? 'copy' : 'copies'} ${it.copies.join(', ')}`));
            return `${sentenceStart(belt)}: the drop positions in your build are used, except for ${alone.join(', ')}, treated as dropping onto `
                + `${alone.length === 1 ? 'its own stretch' : 'their own stretches'} of empty belt; ${IN_EACH_OTHERS_WAY}`;
        }
        case 'alone-belt': return `${sentenceStart(belt)}: each output inserter is treated as dropping onto its own stretch of empty belt; ${IN_EACH_OTHERS_WAY}`;
        case 'unchecked-belt': return null;
        case 'free-lane': return freeLaneDropText(belt);
    }
}

/** What the model assumed of the selected clock's build; a machine by its kind and recipe in the game's names (machineInSentence) */
export function modeledDetails(clock: ClockAlternativeView, itemLabel: (item: ItemRef) => string = defaultItemLabel,
    recipeLabel: (id: string) => string = (id) => id): string[] {
    const facts = clock.assumptions;
    if (!facts) return [];
    const { judged_start: _start, ...explicit } = facts.overrides ?? {};
    void _start;
    const machine = (id: number | string) => sentenceStart(machineInSentence(id, facts.machines, { itemLabel: name => itemLabel({ name, quality: 'normal' }), recipeLabel }));
    return [
        ...facts.kickStarts.map(seed =>
            `${machine(seed.machineId)} gets a kick start of ${seed.items} ${nameInSentence(itemLabel(seed.item))}. Losing those items is a separate recovery question.`),
        ...facts.outputDrops.flatMap(drop => outputDropText(drop, clock.copies, facts.entityNames) ?? []),
        ...facts.machineFuel.map(fuel => `${machine(fuel.machineId)}: fuel ${nameInSentence(itemLabel(fuel.fuel))}.`),
        // only overrides that are there: an empty set says nothing
        // the start is said above, once (modeledStartText)
        ...(Object.keys(explicit).length > 0 ? [`Explicit run overrides: ${JSON.stringify(explicit)}.`] : []),
    ];
}

/** What the clocks assumed of the inserters because the build does not say; one sentence when it says everything */
export function assumptionsText({ count, missing_type, missing_quality, automatic }: {
    count: number; missing_type: number; missing_quality: number; automatic: number;
}): string {
    const have = (n: number) => `${n} ${n === 1 ? 'inserter has' : 'inserters have'}`;
    const parts = [
        missing_type > 0 ? `${have(missing_type)} no type set, so stack inserter timing is assumed.` : null,
        missing_quality > 0 ? `${have(missing_quality)} no quality set, so legendary timing is assumed.` : null,
        automatic > 0
            ? `Hand sizes: ${count > automatic ? `${count - automatic} ${count - automatic === 1 ? 'is' : 'are'} set in your build, and ` : ''}`
                + `${automatic} ${automatic === 1 ? 'assumes' : 'assume'} full research.`
            : null,
    ].filter((part): part is string => part !== null);
    return parts.length === 0 ? 'Inserter types, qualities and hand sizes are all set in your build; none were assumed.' : parts.join(' ');
}
