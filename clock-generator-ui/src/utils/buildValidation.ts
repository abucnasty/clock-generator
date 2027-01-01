import { sameItem, outputLineAdvisoryGroups, removedCargoProblem, type OutputLineFallbackFact, type RecipeRef, type SideLoadedDrop, entityLabel } from "clock-generator/light";
import type { InserterCoverageIssue, MachinePrototypeIssue, UncalibratedBeltPickup } from 'clock-generator/browser';
import type { SetpointReason } from 'clock-generator/light';
import { setpointRefusalWords } from './setpointRefusalText';
import type { GameNames } from './gameNames';
import { advisoryLine, type Advisory } from './advisory';
import { isRocketSilo, type BeltFormData, type ChestFormData, type DrillFormData, type GroundInserterNote, type InserterFormData, type MachineFormData } from './configForm/formData';
import { entityLabelIn } from './entityLabel';
import { coverageIssueElementId, focusIdOf, unknownRecipeProblem, type FocusTarget, type Problem } from './firstProblem';
import { coverageHandledByChestIssue, outputChestIssueTitle, type OutputChestIssue } from './outputChestIssues';
import type { Suppliers } from './inferInserterItems';
import { sharedDrillSlots } from './sharedDrillSlots';
import { sharedItemSlots } from './sharedItemSlots';
import type { CraftingMachineData, RecipeLookup } from '../worker/types';

/** Structured check failures retain their identity when they cross the worker boundary. */
export type ValidationDiagnostic =
    | { kind: 'coverage'; issue: InserterCoverageIssue }
    /** `reason`: why the engine refused a setpoint (its code and data), which the page words in place of `message` */
    | { kind: 'field'; path: (string | number)[]; message: string; reason?: SetpointReason }
    /** The game data does not have the recipe of a machine */
    | { kind: 'unknown-recipe'; machine_id: number; recipe: RecipeRef }
    /** The engine refuses the build as a whole: its opening sentence, once, and each problem it found in its own words */
    | { kind: 'refusal'; opening?: string; problems: string[] }
    /** The engine refuses the inserters it names, by id, in the text it gives */
    | { kind: 'inserters'; ids: number[]; message: string };

export interface BuildValidationIssue extends Problem {
    id: string;
    severity: 'error' | 'warning' | 'info';
    blocks_generation: boolean;
    /**
     * 'calibration': the engine's warning that a belt pickup's timing is not tested; 'lanes': its warnings that the copies
     * summed, or one copy's drops from one side, would ask a lane for more than it carries; 'machine': its warning that a machine's prototype disagrees with its
     * type or cannot make its recipe; 'drop': its note that a drop side-loads onto another belt. Each shown as an advisory line.
     * 'refusal': one problem of the refusal of a build no clock can hold, which is a refusal of the build as a whole.
     * 'import': an advisory about entities the paste left out.
     * 'drills': the warning that drills with different ores share the free slots of a container.
     * 'items': the warning that different items, which not only drills bring, share them.
     * 'copies': the note that the build holds several identical copies, which it is clocked as.
     */
    source: 'field' | 'coverage' | 'chest' | 'engine' | 'calibration' | 'lanes' | 'drop' | 'machine' | 'refusal' | 'copies' | 'import' | 'splitter' | 'drills' | 'items';
    field_target?: FocusTarget;
    /** The sentence that opens the problems of one refusal, shown once above them */
    lead?: string;
    coverage?: InserterCoverageIssue;
    chest?: OutputChestIssue;
    /** The inserters the engine's refusal names, which the panel points at */
    inserters?: number[];
    /** An advisory of the engine, shown as one line (its `text`) with its entities and a window of details */
    advisory?: Advisory;
}

/** The ids of the inserters the engine's refusal names, whose rows are outlined for as long as it stands: none once the build no longer has the problem */
export const refusedInserterIdsOf = (issues: readonly Pick<BuildValidationIssue, 'blocks_generation' | 'inserters'>[]): ReadonlySet<number> =>
    new Set(issues.filter(issue => issue.blocks_generation).flatMap(issue => issue.inserters ?? []));

/** Whether the engine refuses the build as it stands: the issues come from the last check only while it is for this build */
export const isRefused = (issues: readonly Pick<BuildValidationIssue, 'source'>[]) => issues.some(issue => issue.source === 'refusal');
export const validationIssueElementId = (id: string) => `validation-issue-${id}`;
export const validationCountLabel = (count: number) => `${count} check ${count === 1 ? 'error' : 'errors'}`;

export function chestValidationIssue(chest: OutputChestIssue): BuildValidationIssue {
    const id = `chest:${chest.chest.id}:${chest.kind}`;
    const blocking = chest.kind === 'removal-disabled';
    return { id, source: 'chest', text: outputChestIssueTitle(chest), severity: blocking ? 'error' : 'warning',
        blocks_generation: blocking, target: { kind: 'validation-issue', id }, chest };
}

/** Find the visible validation destination that subsumes a missing output route, if any. */
export function outputRouteRepairTarget(issue: Pick<InserterCoverageIssue, 'kind' | 'machine_id' | 'item_name'>, visible_issues: BuildValidationIssue[], chest_issues: OutputChestIssue[], inserters: InserterFormData[]): FocusTarget | null {
    if (issue.kind !== 'missing_output_inserter') return null;
    const visible_coverage = visible_issues.find(candidate => candidate.coverage?.kind === issue.kind
        && candidate.coverage.machine_id === issue.machine_id && sameItem(candidate.coverage.item_name, issue.item_name));
    if (visible_coverage) return { kind: 'validation-issue', id: visible_coverage.id };

    const cause = chest_issues.find(chest => coverageHandledByChestIssue(issue, [chest], inserters));
    if (!cause) return null;
    const visible_chest = visible_issues.find(candidate => candidate.chest?.chest.id === cause.chest.id && candidate.chest.kind === cause.kind);
    return visible_chest ? { kind: 'validation-issue', id: visible_chest.id } : null;
}

/** Exit diagram fullscreen before focusing the existing rendered repair issue. */
export function navigateToOutputRouteRepair(issue: Pick<InserterCoverageIssue, 'kind' | 'machine_id' | 'item_name'>, visible_issues: BuildValidationIssue[], chest_issues: OutputChestIssue[],
    inserters: InserterFormData[], exitFullscreen: (fullscreen: boolean) => void, navigate: (target: FocusTarget) => void): boolean {
    const target = outputRouteRepairTarget(issue, visible_issues, chest_issues, inserters);
    if (!target) return false;
    exitFullscreen(false);
    navigate(target);
    return true;
}

/** The words of a config key as a player reads them: the form's labels where it has one, else the key with spaces */
const FIELD_LABELS: Record<string, string> = {
    setpoint: 'Setpoint', items_per_second: 'Items per Second', item: 'Item', recipe: 'Recipe', copies: 'Copies',
    overrides: 'Advanced settings',
};
const label = (key: string | number) => typeof key === 'number' ? String(key + 1) : FIELD_LABELS[key] ?? words(key);
/** A key in running text: "item filter"; a place in a list, from 1 */
const words = (key: string | number) => typeof key === 'number' ? String(key + 1) : key.replaceAll('_', ' ');
/** The rest of a path in running text; a place in a list is named by what the list holds, from 1: "lanes", 1 is "lane 2" */
function wordsOf(path: (string | number)[]): string[] {
    return path.flatMap((key, position) => {
        if (typeof key === 'number') return position > 0 && typeof path[position - 1] === 'string' ? [] : [words(key)];
        const next = path[position + 1];
        return [typeof next === 'number' ? `${words(key).replace(/(?<=[^s])s$/, '')} ${next + 1}` : words(key)];
    });
}

/**
 * Where a schema error is, in the names the page shows: "Machine 3 recipe", "Items per Second", "Chest 4 item filter",
 * "Drill 2 target".
 * An entity is named by its id, as everywhere on the page, not by its place in the config's list.
 */
function fieldLocation(path: (string | number)[], input: Pick<Input, 'machines' | 'chests' | 'inserters' | 'belts' | 'drills'>): string {
    if (!path.length) return 'Build';
    // the drills stand one level deeper than the other lists, and the id of a drill's target is its Target field
    if (path[0] === 'drills' && path[1] === 'configs' && typeof path[2] === 'number') {
        const rest = path.slice(3);
        const field = rest[0] === 'target' && rest[1] === 'id' ? ['target'] : rest;
        return [entityLabel('drill', input.drills?.[path[2]]?.id ?? path[2] + 1), ...wordsOf(field)].join(' ');
    }
    const [group, index, ...rest] = path;
    if (group === 'setpoint' && typeof index === 'string' && rest.length === 0) return label(index);
    const entity = typeof index === 'number' ? ({
        machines: () => entityLabel('machine', input.machines[index]?.id ?? index + 1),
        inserters: () => entityLabel('inserter', input.inserters[index]?.id ?? index + 1),
        belts: () => entityLabel('belt', input.belts?.[index]?.id ?? index + 1),
        chests: () => entityLabelIn(input.chests, 'chest', input.chests[index]?.id ?? index + 1),
    } as Record<string, (() => string) | undefined>)[String(group)]?.() : undefined;
    return (entity ? [entity, ...wordsOf(rest)] : [label(group), ...wordsOf(path.slice(1))]).join(' ');
}

interface Input {
    names?: GameNames;
    field_problems: Problem[];
    coverage: InserterCoverageIssue[];
    chests: ChestFormData[];
    inserters: InserterFormData[];
    /** Whole rows, or their ids alone, which say nothing of what a machine brings into a container */
    machines: (MachineFormData | { id: number })[];
    /** Named by id in the location of a schema error; left out, a belt is named by its place in the list. Whole rows, or their ids alone, as the machines */
    belts?: (BeltFormData | { id: number })[];
    /** The drills, whose ores may share the free slots of a container; left out, none */
    drills?: readonly DrillFormData[];
    /** The recipes, for what machines put into a container and take from it; left out, not known */
    getRecipeInfo?: RecipeLookup;
    /** The crafting machines of the game data, for the fuel a machine takes from a container; left out, none */
    crafting_machines?: CraftingMachineData;
    chest_issues: OutputChestIssue[];
    coverageText: (issue: InserterCoverageIssue) => string;
    /** The live refusal of an inserter that is out of scope, shown in place of its coverage */
    scope_refusal?: string | null;
    /** The ids of the inserters the live refusal names, if it names any */
    scope_refusal_inserters?: readonly number[];
    /** The live belt pickups outside 16-item hands on 4-item belt stacks: advice, never blocking */
    pickups_not_tested?: readonly UncalibratedBeltPickup[];
    /** The live warning for lanes the copies would ask too much of if they shared them: advice, never blocking */
    lane_shared_by_copies?: string | null;
    /** The inserters that drop onto those lanes */
    lane_shared_by_copies_inserters?: readonly number[];
    /** The live warning for sides of belts that one copy's inserters overfill, with those inserters: advice, never blocking */
    side_overfilled?: { text: string; inserters: readonly number[] };
    /** The live drops marked as side-loading onto another belt: a known limit, never blocking */
    side_loaded_drops?: readonly SideLoadedDrop[];
    output_line_fallbacks?: readonly OutputLineFallbackFact[];
    splitter_route_note?: string;
    ground_inserters?: readonly GroundInserterNote[];
    /** The live note for drops that fill the lanes of a belt exactly: a note, never blocking */
    lanes_exactly_full?: string | null;
    /** The inserters whose drops fill those lanes */
    lanes_exactly_full_inserters?: readonly number[];
    /** The live note that the gap between copies is needed to check their drops onto a belt: a note, never blocking */
    copy_gap_needed?: string | null;
    /** The live warnings for machines whose prototype disagrees with their type or cannot make their recipe: advice, never blocking */
    machine_prototypes?: readonly MachinePrototypeIssue[];
    /** The live note that the build holds several identical copies, clocked as given: its words. Never blocking */
    repeated_copies?: string | null;
    failure?: { message: string; diagnostics?: ValidationDiagnostic[] };
}

/** The engine's error for a build whose entities never all get what they need to start (`prepare.rs`) */
const NEVER_READY = 'without reaching ready state';

/** The advisories that can explain a run's error, for the view that shows the error without the Build check */
export function advisoriesOfError(error: string | null, issues: readonly Pick<BuildValidationIssue, 'advisory'>[]): Advisory[] {
    return error?.includes(NEVER_READY) ? issues.flatMap(({ advisory }) => advisory?.kind === 'shared-drill-slots' || advisory?.kind === 'shared-item-slots' ? [advisory] : []) : [];
}

/** One issue per cause, shared by the panel, navigation and blocking error count. */
export function buildValidationIssues(input: Input): BuildValidationIssue[] {
    const found = new Map<string, BuildValidationIssue>();
    const add = (issue: BuildValidationIssue) => { if (!found.has(issue.id)) found.set(issue.id, issue); };
    const field = (id: string, text: string, field_target?: FocusTarget): BuildValidationIssue => ({
        id, text, severity: 'error', blocks_generation: true, source: 'field', field_target,
        target: { kind: 'validation-issue', id },
    });
    const addProblem = ({ target, text, verbatim }: Problem) => {
        if (target) add({ ...field(focusIdOf(target), text, target), ...(verbatim && { verbatim }) });
    };
    input.field_problems.forEach(addProblem);
    for (const chest of input.chests) {
        if (!isRocketSilo(chest) || chest.remove_cargo !== true) continue;
        const problem = removedCargoProblem(input.inserters, chest.id);
        if (problem !== null) {
            add({ id: `silo-remove-cargo:${chest.id}`, text: problem, severity: 'error', blocks_generation: true, source: 'engine',
                target: { kind: 'output-chest', chest_id: chest.id } });
        }
    }
    input.chest_issues.forEach(issue => add(chestValidationIssue(issue)));
    const addCoverage = (issue: InserterCoverageIssue) => {
        if (coverageHandledByChestIssue(issue, input.chest_issues, input.inserters)) return;
        const id = coverageIssueElementId(issue);
        add({ id, text: input.coverageText(issue), source: 'coverage', coverage: issue, severity: 'error', blocks_generation: true,
            target: { kind: 'validation-issue', id } });
    };
    if (input.scope_refusal) {
        add({ id: 'inserter-scope', text: input.scope_refusal, severity: 'error', blocks_generation: true, source: 'engine',
            inserters: input.scope_refusal_inserters?.length ? [...input.scope_refusal_inserters] : undefined,
            target: { kind: 'validation-issue', id: 'inserter-scope' } });
    }
    input.coverage.forEach(addCoverage);
    for (const diagnostic of input.failure?.diagnostics ?? []) {
        if (diagnostic.kind === 'coverage') { addCoverage(diagnostic.issue); continue; }
        // the same issue as the live one, which keeps the first
        if (diagnostic.kind === 'unknown-recipe') { addProblem(unknownRecipeProblem(diagnostic.machine_id, diagnostic.recipe)); continue; }
        if (diagnostic.kind === 'inserters') {
            // the same issue as the live refusal when it says the same, which keeps the first
            add({ id: 'inserter-scope', text: diagnostic.message, severity: 'error', blocks_generation: true, source: 'engine',
                inserters: diagnostic.ids, target: { kind: 'validation-issue', id: 'inserter-scope' } });
            continue;
        }
        if (diagnostic.kind === 'refusal') {
            // each problem counts and is listed on its own; none has a field of its own to point at
            diagnostic.problems.forEach((text, position) => {
                const id = `refusal:${position}`;
                add({ id, text, severity: 'error', blocks_generation: true, source: 'refusal', lead: diagnostic.opening,
                    target: { kind: 'validation-issue', id } });
            });
            continue;
        }
        const [group, index, key] = diagnostic.path;
        let field_target: FocusTarget | undefined;
        if (group === 'setpoint') {
            if (index === 'item') field_target = { kind: 'target-item' };
            if (index === 'items_per_second') field_target = { kind: 'target-rate' };
            if (index === 'copies') field_target = { kind: 'target-copies' };
        }
        if (group === 'machines' && typeof index === 'number' && key === 'recipe' && input.machines[index])
            field_target = { kind: 'machine-recipe', machine_id: input.machines[index].id };
        if (group === 'machines' && diagnostic.path.length === 1 && !input.machines.length) field_target = { kind: 'add-machine' };
        const chest = group === 'chests' && typeof index === 'number' ? input.chests[index] : undefined;
        if (chest && key === 'item_filter' && input.chest_issues.some(issue => issue.chest.id === chest.id && issue.kind === 'removal-disabled')) continue;
        if (chest && key === 'remove_cargo' && found.has(`silo-remove-cargo:${chest.id}`)) continue;
        const stable_path = diagnostic.path.map((part, position) => position === 1 && typeof part === 'number'
            ? group === 'chests' ? input.chests[part]?.id ?? part : group === 'machines' ? input.machines[part]?.id ?? part : part : part);
        add(field(field_target ? focusIdOf(field_target) : `field:${stable_path.join('.')}`, `${fieldLocation(diagnostic.path, input)}: ${diagnostic.reason ? setpointRefusalWords(diagnostic.reason, input.names) : diagnostic.message}`, field_target));
    }
    // a Check that stopped at the refusal shown live says the same: one issue per cause
    if (input.failure && !input.failure.diagnostics?.length && input.failure.message !== input.scope_refusal) {
        const id = 'engine-check';
        add({ id, text: input.failure.message, severity: 'error', blocks_generation: true, source: 'engine',
            target: { kind: 'validation-issue', id } });
    }
    // each advisory is one line, named by its kind: the line's words are the issue's text
    const advise = (id: string, severity: 'warning' | 'info', source: BuildValidationIssue['source'], advisory: Advisory) =>
        add({ id, text: advisoryLine(advisory), severity, blocks_generation: false, source, advisory, target: { kind: 'validation-issue', id } });
    if (input.pickups_not_tested?.length) {
        advise('belt-pickup-not-tested', 'warning', 'calibration', { kind: 'pickup-not-tested', pickups: [...input.pickups_not_tested] });
    }
    const suppliers: Suppliers = {
        machines: input.machines.filter((row): row is MachineFormData => 'recipe' in row), belts: (input.belts ?? []).filter((row): row is BeltFormData => 'lanes' in row),
        chests: input.chests, inserters: input.inserters, drills: input.drills ?? [], getRecipeInfo: input.getRecipeInfo,
    };
    // one advisory for a container: that of its items, which names the ores too, else that of its drills
    const shared_items = sharedItemSlots(suppliers, input.crafting_machines);
    for (const shared of sharedDrillSlots(suppliers.drills, input.chests).filter(({ chest_id }) => !shared_items.some(it => it.chest_id === chest_id))) {
        advise(`shared-drill-slots:${shared.chest_id}`, 'warning', 'drills', { kind: 'shared-drill-slots', shared });
    }
    for (const shared of shared_items) {
        advise(`shared-item-slots:${shared.chest_id}`, 'warning', 'items', { kind: 'shared-item-slots', shared });
    }
    if (input.splitter_route_note) {
        advise('splitter-route-unchecked', 'warning', 'splitter', { kind: 'splitter-route-unchecked', text: input.splitter_route_note });
    }
    if (input.lane_shared_by_copies) {
        advise('lanes-shared-by-copies', 'warning', 'lanes',
            { kind: 'lanes-shared-by-copies', inserters: [...input.lane_shared_by_copies_inserters ?? []], text: input.lane_shared_by_copies });
    }
    if (input.side_overfilled) {
        advise('side-overfilled', 'warning', 'lanes', { kind: 'side-overfilled', ...input.side_overfilled });
    }
    if (input.side_loaded_drops?.length) {
        advise('side-loaded-drop', 'warning', 'drop', { kind: 'side-loaded-drop', drops: [...input.side_loaded_drops] });
    }
    const output_groups = outputLineAdvisoryGroups(input.output_line_fallbacks ?? []);
    const blocked = output_groups.filter(group => group.kind === 'shut-lane');
    const limits = output_groups.filter(group => group.kind !== 'shut-lane');
    if (blocked.length) {
        advise('output-line-blocked', 'warning', 'drop', { kind: 'output-line-blocked', groups: blocked });
    }
    if (limits.length) {
        advise('output-line-fallback', 'info', 'drop', { kind: 'output-line-fallback', groups: limits });
    }
    if (input.ground_inserters?.length) {
        advise('ground-inserters', 'warning', 'import', { kind: 'ground-inserters', inserters: input.ground_inserters });
    }
    if (input.lanes_exactly_full) {
        advise('lanes-exactly-full', 'info', 'lanes',
            { kind: 'lanes-exactly-full', inserters: [...input.lanes_exactly_full_inserters ?? []], text: input.lanes_exactly_full });
    }
    if (input.repeated_copies) {
        add({ id: 'repeated-copies', text: input.repeated_copies, severity: 'info', blocks_generation: false, source: 'copies',
            target: { kind: 'validation-issue', id: 'repeated-copies' } });
    }
    if (input.copy_gap_needed) {
        advise('copy-gap-needed', 'info', 'drop', { kind: 'copy-gap-needed', text: input.copy_gap_needed });
    }
    // the machines of one kind of prototype warning are one line, in the order the engine gives them
    const prototypes = new Map<MachinePrototypeIssue['kind'], { machine_id: number; message: string }[]>();
    for (const issue of input.machine_prototypes ?? []) {
        prototypes.set(issue.kind, [...(prototypes.get(issue.kind) ?? []), { machine_id: issue.machine_id, message: issue.message }]);
    }
    for (const [problem, machines] of prototypes) {
        advise(`machine-prototype:${problem}`, 'warning', 'machine', { kind: 'machine-prototype', problem, machines });
    }
    return [...found.values()];
}
