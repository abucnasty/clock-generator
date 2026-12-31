import { entityLabel, isBlockingQuestion, isItemRef, itemLabel as defaultItemLabel, type ItemRef } from 'clock-generator/light';
import type { OpenLayout } from '@/utils/configForm/formData';
import { chestLabel } from '@/utils/entityLabel';
import type { FocusTarget, Problem } from '@/utils/firstProblem';
import { layoutTakesSetpoint } from '@/utils/configForm/layoutForm';
import { BLUEPRINT_PROMPTS, IMPORT_CAUSE_WORDS } from '@/utils/blueprintPaste';
import { countOf } from '@/utils/undoSnapshot';

export type BuildState =
    | { kind: 'empty' }
    /** Not known yet: the first read of the build is not in */
    | { kind: 'reading' }
    /** Why the build has no clock yet, and where each is changed */
    | { kind: 'problems'; problems: readonly Problem[] }
    | { kind: 'ready' };

const WHOLE_COPIES = 'Copies must be a whole number. To clock a part of a copy, paste the whole build and set Copies to 1.';
const NO_RECIPE = new Set(['machine:no-recipe', 'furnace:no-product']);

/** Part of a copy is no setpoint of a build in the Layout view; null where the number of copies is whole */
export const wholeCopiesHint = (copies: number): string | null => copies > 0 && !Number.isInteger(copies) ? WHOLE_COPIES : null;

const labelOfItem = (item: ItemRef | string) => isItemRef(item) ? defaultItemLabel(item) : item;

const destOf = (problem: Problem & { field_target?: FocusTarget }) => problem.field_target ?? problem.target;

/**
 * What the app bar says of a build in the Layout view. `problems` are those that Check knows of its rows. While the build
 * has no configuration only those of the setpoint count, as the rest are of rows that are not complete.
 */
export function buildStateOf({ build, read }: Pick<OpenLayout, 'build' | 'read'>, setpoint: Parameters<typeof layoutTakesSetpoint>[0] & { item: unknown }, problems: readonly (Problem & { field_target?: FocusTarget })[]): BuildState {
    if (build.entities.length === 0) return { kind: 'empty' };
    if (read === null) return { kind: 'reading' };
    if (read.kind === 'failed') return { kind: 'problems', problems: [{ text: `The build could not be read: ${read.message}`, target: { kind: 'layout-issues' } }] };
    if (read.kind === 'refused') return { kind: 'problems', problems: [{ text: read.reason, target: { kind: 'layout-issues' } }] };
    if (read.kind === 'problem') return { kind: 'problems', problems: [{ text: BLUEPRINT_PROMPTS[read.problem].text, target: { kind: 'layout-issues' } }] };
    const shownNumber = (entity_number: number) =>
        read.numbers.machines[entity_number] ?? read.numbers.chests[entity_number] ?? read.numbers.inserters[entity_number]
        ?? read.numbers.belts[entity_number] ?? read.numbers.drills[entity_number] ?? entity_number;
    const found: Problem[] = read.build.notes.flatMap(({ code, entity_number }) => {
        if (!NO_RECIPE.has(code)) return [];
        const id = read.numbers.machines[entity_number];
        const name = id === undefined ? 'the machine' : entityLabel('machine', id);
        return [{ text: code === 'machine:no-recipe' ? `Choose a recipe for ${name}.` : `Nothing shows yet what ${name} makes.`, target: { kind: 'layout-entity' as const, entity_number } }];
    });
    for (const entity_number of read.build.missing_circuit_recipes ?? []) {
        found.push({ text: IMPORT_CAUSE_WORDS.missingCircuitRecipe(shownNumber(entity_number)), target: { kind: 'layout-issues', entity_number } });
    }
    for (const blocker of read.build.requester_blockers ?? []) {
        found.push({ text: IMPORT_CAUSE_WORDS.requester({ ...blocker, entity_number: shownNumber(blocker.entity_number) }, labelOfItem), target: { kind: 'layout-entity', entity_number: blocker.entity_number } });
    }
    for (const { entity_number } of read.build.silo_blockers ?? []) {
        found.push({ text: IMPORT_CAUSE_WORDS.layoutAutomaticSilo(chestLabel({ id: shownNumber(entity_number), type: 'rocket-silo' })), target: { kind: 'layout-entity', entity_number } });
    }
    for (const cause of read.build.paste_causes ?? []) {
        found.push({ text: IMPORT_CAUSE_WORDS.paste({ ...cause, entity_number: shownNumber(cause.entity_number) }, labelOfItem), target: { kind: 'layout-entity', entity_number: cause.entity_number } });
    }
    for (const { entity_number, reason } of read.build.stated_contradictions ?? []) {
        found.push({ text: reason, target: { kind: 'layout-entity', entity_number } });
    }
    const questions = read.questions.filter(question => question.kind === 'belt-addition' || isBlockingQuestion(question));
    if (questions.length > 0) found.push({ text: `The build has ${countOf(questions.length, 'open question', 'open questions')}.`, target: { kind: 'layout-issues', entity_number: questions[0].subject.entity_number } });
    const hint = wholeCopiesHint(setpoint.copies);
    const known = read.status !== 'ready' || !layoutTakesSetpoint(setpoint) ? problems.filter(problem => destOf(problem)?.kind.startsWith('target-')) : problems;
    // without a recipe there is no item to choose
    found.push(...(hint === null ? [] : [{ text: hint, target: { kind: 'target-copies' as const } }]),
        ...known.filter(problem => {
            const dest = destOf(problem);
            return !(hint !== null && dest?.kind === 'target-copies') && !(found.length > 0 && dest?.kind === 'target-item' && read.build.machines.length === 0);
        }));
    if (found.length > 0) return { kind: 'problems', problems: found };
    return read.status !== 'ready' ? { kind: 'problems', problems: [{ text: 'The build is not complete: the clock generator cannot use it as it is.', target: { kind: 'layout-issues' } }] } : { kind: 'ready' };
}

/** The words of the state in the app bar; null where there is nothing to say */
export function buildStateText(state: BuildState): string | null {
    if (state.kind === 'problems') return countOf(state.problems.length, 'problem', 'problems');
    return state.kind === 'ready' ? 'Ready' : null;
}
