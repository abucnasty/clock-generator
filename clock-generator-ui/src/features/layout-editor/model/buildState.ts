import { entityLabel, isBlockingQuestion } from 'clock-generator/light';
import type { OpenLayout } from '@/utils/configForm/formData';
import type { Problem } from '@/utils/firstProblem';
import { layoutTakesSetpoint } from '@/utils/configForm/layoutForm';
import { BLUEPRINT_PROMPTS } from '@/utils/blueprintPaste';
import { countOf } from '@/utils/undoSnapshot';

/** Why the build has no clock yet, and the entity or the field where that is changed */
export interface StateProblem { text: string; entity_number?: number; problem?: Problem }

export type BuildState =
    | { kind: 'empty' }
    /** Not known yet: the first read of the build is not in */
    | { kind: 'reading' }
    | { kind: 'problems'; problems: readonly StateProblem[] }
    | { kind: 'ready' };

const WHOLE_COPIES = 'Copies must be a whole number. To clock a part of a copy, paste the whole build and set Copies to 1.';
const NO_RECIPE = new Set(['machine:no-recipe', 'furnace:no-product']);

/** Part of a copy is no setpoint of a build in the Layout view; null where the number of copies is whole */
export const wholeCopiesHint = (copies: number): string | null => copies > 0 && !Number.isInteger(copies) ? WHOLE_COPIES : null;

/**
 * What the app bar says of a build in the Layout view. `problems` are those that Check knows of its rows. While the build
 * has no configuration only those of the setpoint count, as the rest are of rows that are not complete.
 */
export function buildStateOf({ build, read }: Pick<OpenLayout, 'build' | 'read'>, setpoint: Parameters<typeof layoutTakesSetpoint>[0] & { item: unknown }, problems: readonly Problem[]): BuildState {
    if (!(build.blueprint.entities as unknown[] | undefined)?.length) return { kind: 'empty' };
    if (read === null) return { kind: 'reading' };
    if (read.kind === 'failed') return { kind: 'problems', problems: [{ text: `The build could not be read: ${read.message}` }] };
    if (read.kind === 'refused') return { kind: 'problems', problems: [{ text: read.reason }] };
    if (read.kind === 'problem') return { kind: 'problems', problems: [{ text: BLUEPRINT_PROMPTS[read.problem].text }] };
    const found: StateProblem[] = read.build.notes.flatMap(({ code, entity_number }) => {
        if (!NO_RECIPE.has(code)) return [];
        const id = read.numbers.machines[entity_number];
        const name = id === undefined ? 'the machine' : entityLabel('machine', id);
        return [{ text: code === 'machine:no-recipe' ? `Choose a recipe for ${name}.` : `Nothing shows yet what ${name} makes.`, entity_number }];
    });
    const questions = read.questions.filter(question => question.kind === 'belt-addition' || isBlockingQuestion(question));
    if (questions.length > 0) found.push({ text: `The build has ${countOf(questions.length, 'open question', 'open questions')}.`, entity_number: questions[0].subject.entity_number });
    const hint = wholeCopiesHint(setpoint.copies);
    const known = read.config === null || !layoutTakesSetpoint(setpoint) ? problems.filter(({ target }) => target?.kind.startsWith('target-')) : problems;
    // without a recipe there is no item to choose
    found.push(...(hint === null ? [] : [{ text: hint, problem: { text: hint, target: { kind: 'target-copies' } } as Problem }]),
        ...known.filter(({ target }) => !(hint !== null && target?.kind === 'target-copies') && !(found.length > 0 && target?.kind === 'target-item' && read.build.machines.length === 0))
            .map(problem => ({ text: problem.text, problem })));
    if (found.length > 0) return { kind: 'problems', problems: found };
    return read.config === null ? { kind: 'problems', problems: [{ text: 'The build is not complete: the clock generator cannot use it as it is.' }] } : { kind: 'ready' };
}

/** The words of the state in the app bar; null where there is nothing to say */
export function buildStateText(state: BuildState): string | null {
    if (state.kind === 'problems') return countOf(state.problems.length, 'problem', 'problems');
    return state.kind === 'ready' ? 'Ready' : null;
}
