import { isPositiveRate, exceedsRatePrecision, RATE_PRECISION_ERROR, itemLabel as defaultItemLabel, type ItemRef, type RecipeRef, type SetpointRate, entityLabel, unknownRecipeText } from 'clock-generator/light';
import { COPIES_POSITIVE_PROBLEM, copiesProblem } from './copiesProblem';
import type { InserterCoverageIssue } from 'clock-generator/browser';
import type { CheckStatus } from './checkThenGenerate';
import { nameInSentence } from './entityLabel';
import { outputChestIssueElementId } from './outputChestIssues';
import { maxRateText } from './numberText';
import { isTargetAboveMax, totalMachineCapacity, type MachinesMax } from './targetRateLimit';
import { countsOf, type TargetCounts } from './targetCounts';

/** The game name of an item id */
type LabelOf = (item: ItemRef) => string;
const identity: LabelOf = defaultItemLabel;

/**
 * Every sentence that says what stops the build being clocked, and so where Generate goes. The tooltips, the note in the
 * workflow bar and the problem chip all read from here, so the words are changed in one place.
 */
export const PROBLEM_TEXT = {
    noItem: 'Set the item in the Setpoint panel',
    noRate: 'Set Items per Second in the Setpoint panel to more than 0',
    noCopies: COPIES_POSITIVE_PROBLEM,
    noMachines: 'Add a machine',
    rateAboveMax: (total: number, counts: TargetCounts = 'made', by_machines = true, fluid = false) => {
        const label = fluid ? 'Fluid per Second' : 'Items per Second';
        const limit = maxRateText(total, undefined, fluid);
        return by_machines
            ? `${label} is more than the machines can ${counts === 'destroyed' ? 'destroy' : 'make'} (at most ${limit})`
            : `${label} is more than the build can carry (at most ${limit})`;
    },
    machineWithoutRecipe: (machine_id: number) => `Set the recipe of ${entityLabel('machine', machine_id)}`,
    missingInput: (machine_id: number, item: ItemRef, itemLabel: LabelOf = identity) =>
        `${entityLabel('machine', machine_id)} has no source of ${nameInSentence(itemLabel(item))}`,
    missingOutput: (machine_id: number, item: ItemRef, itemLabel: LabelOf = identity) =>
        `${entityLabel('machine', machine_id)} has no inserter taking ${nameInSentence(itemLabel(item))} out`,
    validationFailed: 'The last check failed. Show why',
    /** On a build with nothing entered yet, before a manual route has been chosen */
    routes: 'Start with Paste from Factorio, try an example, or build by hand.',
    /** After choosing to build by hand: its next step, said neutrally rather than as problems */
    start: 'Start: pick the item you want to make',
} as const;

/** The ids of the elements a problem moves the keyboard focus to; the forms set them from here */
export const ELEMENT_IDS = {
    targetItem: 'target-item',
    targetRate: 'target-items-per-second',
    targetCopies: 'target-copies',
    targetCopyOffset: 'target-copy-offset',
    addMachine: 'add-machine',
    /** The alert at the top of Configure with the reason the last check failed */
    validationError: 'validation-error',
    /** The note in the workflow bar, which describes Generate and Check only */
    blockReason: 'workflow-block-reason',
    /** The settings of the selected entity in the Layout view */
    layoutSettings: 'layout-settings',
    /** Open questions, problems and notes in the Layout view */
    layoutIssues: 'layout-issues',
    /** Product choice beside Section to clock in the Layout view */
    layoutProduct: 'layout-product',
} as const;

export function machineRecipeElementId(machine_id: number): string {
    return `machine-recipe-${machine_id}`;
}

/** What tells one coverage issue from another */
type CoverageIssueKey = Pick<InserterCoverageIssue, 'kind' | 'machine_id' | 'item_name'>;

/** The row of a coverage issue in the missing-inserter alert */
export function coverageIssueElementId(issue: CoverageIssueKey): string {
    return `coverage-issue-${issue.kind}-${issue.machine_id}-${issue.item_name.name}-${issue.item_name.quality}`;
}

/** Where a problem is fixed, or where the reason for a failed check is */
export type FocusTarget =
    | { kind: 'target-item' }
    | { kind: 'target-rate' }
    | { kind: 'target-copies' }
    | { kind: 'add-machine' }
    | { kind: 'add-inserter' }
    | { kind: 'machine-recipe'; machine_id: number }
    | { kind: 'machine-result-target'; machine_id: number }
    | { kind: 'coverage-issue'; issue: CoverageIssueKey }
    | { kind: 'output-chest'; chest_id: number }
    | { kind: 'validation-panel' }
    | { kind: 'validation-issue'; id: string }
    | { kind: 'validation-error' }
    /** In the Layout view: an entity of the blueprint, or the one that a row of the build stands for */
    | { kind: 'layout-entity'; entity_number: number }
    | { kind: 'layout-row'; type: string; id: number }
    /** In the Layout view: the questions and problems panel, optionally naming its entity */
    | { kind: 'layout-issues'; entity_number?: number }
    /** In the Layout view: Choose what to clock beside Section to clock */
    | { kind: 'layout-product' };

/** Something that keeps the build from being clocked, or the reason the last check failed; and where to go for it */
export interface Problem {
    text: string;
    /** Null for a next step that has nowhere to go */
    target: FocusTarget | null;
    /** The text names an id as the build does: no id in it is said as its game name */
    verbatim?: true;
}

/** The problem of a machine whose recipe the game data does not have, live and from the engine's check alike */
export function unknownRecipeProblem(machine_id: number, recipe: RecipeRef): Problem {
    return { text: `${entityLabel('machine', machine_id)} recipe: ${unknownRecipeText(recipe)}`, target: { kind: 'machine-recipe', machine_id }, verbatim: true };
}

interface ProblemsInput {
    setpoint: { item: ItemRef | null; items_per_second: SetpointRate; copies: number; counts?: TargetCounts };
    machines: { id: number; recipe: RecipeRef | null }[];
    /** Whether the game data does not have a recipe; left out while the data is not known */
    isUnknownRecipe?: (recipe: RecipeRef) => boolean;
    /** The most the machines making (or, for a target that counts the item destroyed, destroying) the target item can make; null or left out while it is not known */
    machines_max?: MachinesMax | null;
    fluid?: boolean;
}

/**
 * Field problems in the order they are best fixed: the target, the machines, a target more than the machines can
 * make (which their recipes change). Coverage is collected separately by buildValidationIssues.
 * Empty when these field checks pass.
 */
export function problemsOf({ setpoint, machines, machines_max = null, fluid = false, isUnknownRecipe }: ProblemsInput): Problem[] {
    const problems: Problem[] = [];
    if (!setpoint.item) {
        problems.push({ text: PROBLEM_TEXT.noItem, target: { kind: 'target-item' } });
    }
    if (!isPositiveRate(setpoint.items_per_second)) {
        problems.push({ text: fluid ? PROBLEM_TEXT.noRate.replace('Items per Second', 'Fluid per Second') : PROBLEM_TEXT.noRate,
            target: { kind: 'target-rate' } });
    }
    const copies_issue = copiesProblem(setpoint.copies);
    if (copies_issue) {
        problems.push({ text: copies_issue, target: { kind: 'target-copies' } });
    }
    if (exceedsRatePrecision(setpoint.items_per_second, setpoint.copies)) {
        problems.push({ text: RATE_PRECISION_ERROR, target: { kind: 'target-rate' } });
    }
    if (machines.length === 0) {
        problems.push({ text: PROBLEM_TEXT.noMachines, target: { kind: 'add-machine' } });
    }
    for (const machine of machines) {
        if (!machine.recipe) {
            problems.push({
                text: PROBLEM_TEXT.machineWithoutRecipe(machine.id),
                target: { kind: 'machine-recipe', machine_id: machine.id },
            });
        } else if (isUnknownRecipe?.(machine.recipe)) {
            problems.push(unknownRecipeProblem(machine.id, machine.recipe));
        }
    }
    // the engine's check refuses such a target too; said here, the player is sent to the field instead of a failed check
    const capacity = machines_max ? totalMachineCapacity(machines_max, setpoint.copies) : null;
    if (capacity !== null && setpoint.item && isTargetAboveMax(setpoint.items_per_second, setpoint.copies, machines_max)) {
        problems.push({
            text: PROBLEM_TEXT.rateAboveMax(capacity, countsOf(setpoint), machines_max?.other_limit === undefined, fluid),
            target: { kind: 'target-rate' },
        });
    }
    return problems;
}

/**
 * The one note in the workflow bar, which says where Generate and Check only go: the first problem, else the reason the
 * last check failed. Null while something runs (the buttons then say what it is) or when there is nothing to say. On a
 * `blank` build (nothing entered yet) the note describes the routes, or where to start after choosing to build by hand.
 */
export function barNoteOf({ problems, busy, check_status, blank = false, entry_route = 'routes' }: {
    problems: Problem[];
    busy: boolean;
    check_status: CheckStatus;
    blank?: boolean;
    entry_route?: 'routes' | 'manual';
}): Problem | null {
    if (busy) {
        return null;
    }
    if (blank && problems.length > 0) {
        return entry_route === 'manual'
            ? { text: PROBLEM_TEXT.start, target: { kind: 'target-item' } }
            : { text: PROBLEM_TEXT.routes, target: null };
    }
    if (problems.length > 0) {
        return problems[0];
    }
    if (check_status === 'invalid') {
        return { text: PROBLEM_TEXT.validationFailed, target: { kind: 'validation-error' } };
    }
    return null;
}

/** "1 problem", "3 problems" */
export function problemCountLabel(count: number): string {
    return count === 1 ? '1 problem' : `${count} problems`;
}

/** The id of the element a target moves the keyboard focus to */
export function focusIdOf(target: FocusTarget): string {
    switch (target.kind) {
        case 'target-item':
            return ELEMENT_IDS.targetItem;
        case 'target-rate':
            return ELEMENT_IDS.targetRate;
        case 'target-copies':
            return ELEMENT_IDS.targetCopies;
        case 'add-machine':
            return ELEMENT_IDS.addMachine;
        case 'add-inserter':
            return 'add-inserter';
        case 'machine-recipe':
            return machineRecipeElementId(target.machine_id);
        case 'machine-result-target':
            return `machine-result-target-${target.machine_id}`;
        case 'coverage-issue':
            return coverageIssueElementId(target.issue);
        case 'output-chest':
            return outputChestIssueElementId(target.chest_id);
        case 'validation-panel':
            return 'build-validation';
        case 'validation-issue':
            return `validation-issue-${target.id}`;
        case 'validation-error':
            return ELEMENT_IDS.validationError;
        case 'layout-entity':
        case 'layout-row':
            return ELEMENT_IDS.layoutSettings;
        case 'layout-issues':
            return ELEMENT_IDS.layoutIssues;
        case 'layout-product':
            return ELEMENT_IDS.layoutProduct;
    }
}

/** The machines' fields are edited in the List only; the diagram edits them in a dialog */
export function needsListView(target: FocusTarget): boolean {
    return target.kind === 'add-machine' || target.kind === 'add-inserter' || target.kind === 'machine-recipe' || target.kind === 'machine-result-target';
}

/**
 * Moves the keyboard focus to where a problem is fixed and brings it into view, centred so the sticky header does not
 * cover it at any width. False when the element is not on the page (a machine deleted since, say).
 */
export function focusProblemTarget(target: FocusTarget): boolean {
    const element = document.getElementById(focusIdOf(target));
    if (!element) {
        return false;
    }
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'center' });
    return true;
}

/**
 * Moves the keyboard focus to the note in the workflow bar, without scrolling: the bar is sticky, so it is in view
 * already. False when there is no note.
 */
export function focusBarNote(): boolean {
    const element = document.getElementById(ELEMENT_IDS.blockReason);
    if (!element) {
        return false;
    }
    element.focus({ preventScroll: true });
    return true;
}
