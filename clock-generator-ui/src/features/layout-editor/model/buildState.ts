import { entityLabel, isBlockingQuestion, isItemRef, itemLabel as defaultItemLabel, sameItem, type ItemRef } from 'clock-generator/light';
import type { ImportBuild, ImportNote, LayoutBuildRead, TargetRefusal } from 'clock-generator/browser';
import type { OpenLayout } from '@/utils/configForm/formData';
import type { BuildValidationIssue } from '@/utils/buildValidation';
import { chestLabel, nameInSentence } from '@/utils/entityLabel';
import type { FocusTarget, Problem } from '@/utils/firstProblem';
import { layoutTakesSetpoint } from '@/utils/configForm/layoutForm';
import { BLUEPRINT_PROMPTS, IMPORT_CAUSE_WORDS, noteText, pasteCauseName, questionText } from '@/utils/blueprintPaste';
import { isFluidSetpoint } from '@/utils/fluids';
import { NO_NAMES, type GameNames } from '@/utils/gameNames';
import { entityKindOf } from '@/utils/layoutSizes';
import { setpointRefusalWords } from '@/utils/setpointRefusalText';
import { countsOf, type TargetCounts } from '@/utils/targetCounts';
import { countOf } from '@/utils/undoSnapshot';
import { beltConflictHeading } from '../questions/formatConflict';
import { contractFieldOf } from './belts';
import type { EditorEntity } from './entities';
import { productProblemOf, type BuildFacts, type BuildQuestion, type BuildReadState } from './facts';
import { needsProductChoiceText, productProblemText, type ProductProblem } from './productText';
import { entityOfTarget } from './showTarget';

/** One blocking problem or open blocking question of a build in the Layout view; shared by Header, Panel, Picture and Warnings. */
export interface LayoutProblem extends Problem {
    key: string;
    kind: 'question' | 'problem';
    /** Entity number this problem belongs to, if any (for picture marks and entity links) */
    entity_number: number | null;
    /** Question key when `kind === 'question'`, used to scroll to and focus the QuestionCard */
    question_key?: string;
    /** Display name of the primary entity when it may not be in the shared build mentions table */
    mention_name?: string;
    /** Origin of a validation issue so Check only can still re-run after an engine refusal */
    source?: BuildValidationIssue['source'];
}

export type BuildState =
    | { kind: 'empty' }
    /** Awaiting a read: Header and Picture badge show "Updating…" with no count; Panel keeps `previous` pale under "Updating…" */
    | { kind: 'reading'; previous?: readonly LayoutProblem[] }
    /** Why the build has no clock yet, and where each is changed */
    | { kind: 'problems'; problems: readonly LayoutProblem[] }
    | { kind: 'ready' };

export type BuildStateValidationItem = Problem & {
    id?: string;
    source?: BuildValidationIssue['source'];
    field_target?: FocusTarget;
    blocks_generation?: boolean;
    coverage?: BuildValidationIssue['coverage'];
    chest?: BuildValidationIssue['chest'];
    inserters?: BuildValidationIssue['inserters'];
};

/** One failed or late live query (coverage or rate limit) that Generate can retry or wait longer for. */
export interface LayoutQueryFailure {
    kind: 'coverage' | 'rate-limit';
    message: string;
    /** True after a retry or second wait on the same build also failed, so the error text is shown. */
    repeated: boolean;
    /** True when the query timed out while still in flight (re-wait instead of re-asking). */
    late?: boolean;
}

/** Single waiting and query-failure state for everything Generate depends on in the Layout view. */
export interface LayoutWait {
    pending: boolean;
    failures: readonly LayoutQueryFailure[];
}

export const SETTLED_LAYOUT_WAIT: LayoutWait = { pending: false, failures: [] };

const errorMessageOf = (error: unknown): string =>
    error instanceof Error && error.message.trim() !== ''
        ? error.message.trim().replace(/\.+$/, '')
        : 'the page got no answer';

export function queryFailureText({ kind, message, repeated }: LayoutQueryFailure): string {
    const what = kind === 'coverage' ? 'Connections' : 'The rate limit';
    return repeated
        ? `${what} could not be checked: ${message}. Press Generate to try again.`
        : `${what} could not be checked. Press Generate to try again.`;
}

/** Combines read, connection coverage and rate-limit status into one waiting state for the Layout view. */
export function layoutWaitOf({
    initialized,
    rows_wait,
    coverage,
    needs_rate_limit,
    rate_limit,
    repeated,
}: {
    initialized: boolean;
    rows_wait: 'reading' | 'failed' | 'incomplete' | null;
    coverage: { settled: boolean; failed: boolean; late?: boolean; error: unknown };
    needs_rate_limit: boolean;
    rate_limit: { current: boolean; failed: boolean; late?: boolean; error: unknown };
    repeated: boolean;
}): LayoutWait {
    if (rows_wait === 'reading') return { pending: true, failures: [] };
    if (rows_wait === 'failed' || rows_wait === 'incomplete') return SETTLED_LAYOUT_WAIT;
    if (!initialized || !coverage.settled || (needs_rate_limit && !rate_limit.current)) {
        return { pending: true, failures: [] };
    }
    const failures: LayoutQueryFailure[] = [];
    if (coverage.failed) failures.push({ kind: 'coverage', message: errorMessageOf(coverage.error), repeated, ...(coverage.late && { late: true }) });
    if (needs_rate_limit && rate_limit.failed) failures.push({ kind: 'rate-limit', message: errorMessageOf(rate_limit.error), repeated, ...(rate_limit.late && { late: true }) });
    return failures.length === 0 ? SETTLED_LAYOUT_WAIT : { pending: false, failures };
}

export interface BuildStateOptions {
    itemLabel?: (item: ItemRef | string) => string;
    names?: GameNames;
    entities?: readonly EditorEntity[];
    all_validation_issues?: readonly BuildValidationIssue[];
    /** True while the page is waiting for a newer read, coverage, or rate limit. */
    reading?: boolean;
    /** Failed live queries (coverage or rate limit) that Generate can retry. */
    query_failures?: readonly LayoutQueryFailure[];
    /** Authoritative target refusal from the engine (`targetRefusalOf`). */
    target_refusal?: TargetRefusal;
    /** Snapshot of problems from the last finished read, kept pale in the panel while reading without mixing with the live build. */
    previous?: readonly LayoutProblem[];
    /** True when the open build has been edited in this page (used to word stored product problems). */
    after_edit?: boolean;
}

const SECTION_HINT = 'or another section in Section to clock';

function targetRefusalText(
    refusal: TargetRefusal,
    { has_chosen_section, itemLabel, names }: { has_chosen_section: boolean; itemLabel: (item: ItemRef | string) => string; names: GameNames },
): string {
    if (refusal.kind === 'missing-machine') {
        const name = itemLabel(refusal.item);
        const verb = refusal.counts === 'destroyed' ? 'takes' : 'makes';
        const suffix = refusal.counts === 'destroyed' ? ` ${name} in from outside to destroy it` : ` ${name}`;
        return has_chosen_section
            ? `No machine in the chosen section ${verb}${suffix}. Choose another item in Setpoint ${SECTION_HINT}.`
            : `No machine ${verb}${suffix}. Choose another item in Setpoint.`;
    }
    const base = refusal.kind === 'fluid-quality' ? refusal.message : setpointRefusalWords(refusal.reason, names);
    if (!has_chosen_section) return base;
    return base.endsWith('.') ? `${base} Choose another item ${SECTION_HINT}.` : `${base}, ${SECTION_HINT}.`;
}

const WHOLE_COPIES = 'Copies must be a whole number. To clock a part of a copy, paste the whole build and set Copies to 1.';
const NO_RECIPE = new Set(['machine:no-recipe', 'furnace:no-product']);
const UNCLOCKED_MACHINE_NOTES = new Set<ImportNote['code']>([
    'recycler:no-target',
    'recycler:two-targets',
    'recycler:no-data',
    'ids:crusher',
    'circuit:wired-recipe',
    'ids-problem:no-machine-data',
    'machine:no-clock',
]);
const SECTION_NO_MACHINES = 'The chosen section has no machines. Choose another section in Section to clock, or choose Whole build.';
const ADD_A_MACHINE = 'Add a machine.';

/** Part of a copy is no setpoint of a build in the Layout view; null where the number of copies is whole */
export const wholeCopiesHint = (copies: number): string | null => copies > 0 && !Number.isInteger(copies) ? WHOLE_COPIES : null;

const defaultLabel = (item: ItemRef | string) => isItemRef(item) ? defaultItemLabel(item) : item;

const destOf = (problem: BuildStateValidationItem) => problem.field_target ?? problem.target;

/** Rewrites Form-only panel references so Layout texts name only what is on the Layout page. */
function layoutProblemText(text: string): string {
    return text.replace(' in the Setpoint panel', ' in Setpoint');
}

function entityNumberFromRead(read: LayoutBuildRead, kind: 'machine' | 'chest' | 'inserter' | 'belt' | 'drill', id: number): number | null {
    const map = kind === 'machine' ? read.numbers.machines
        : kind === 'chest' ? read.numbers.chests
            : kind === 'inserter' ? read.numbers.inserters
                : kind === 'belt' ? read.numbers.belts
                    : read.numbers.drills;
    for (const [entity_number, row_id] of Object.entries(map)) {
        if (row_id === id) return Number(entity_number);
    }
    return null;
}

function entityNumberOfValidation(
    issue: BuildStateValidationItem,
    read: LayoutBuildRead | null,
    entities: readonly EditorEntity[] | undefined,
    all_issues: readonly BuildValidationIssue[] | undefined,
): number | null {
    if (entities !== undefined) {
        const from_target = issue.target === null ? null : entityOfTarget(issue.target, entities, all_issues ?? []);
        if (from_target !== null) return from_target.entity_number;
        const from_field = issue.field_target === undefined ? null : entityOfTarget(issue.field_target, entities, all_issues ?? []);
        if (from_field !== null) return from_field.entity_number;
        return null;
    }
    if (read === null) return null;
    if (issue.coverage) return entityNumberFromRead(read, 'machine', issue.coverage.machine_id);
    if (issue.chest) return entityNumberFromRead(read, 'chest', issue.chest.chest.id);
    if (issue.inserters?.length) return entityNumberFromRead(read, 'inserter', issue.inserters[0]);
    const target = destOf(issue);
    if (target === null) return null;
    switch (target.kind) {
        case 'layout-entity': return target.entity_number;
        case 'layout-row':
            return target.type === 'machine' || target.type === 'chest' || target.type === 'inserter' || target.type === 'belt' || target.type === 'drill'
                ? entityNumberFromRead(read, target.type, target.id)
                : null;
        case 'machine-recipe':
        case 'machine-result-target':
            return entityNumberFromRead(read, 'machine', target.machine_id);
        case 'coverage-issue':
            return entityNumberFromRead(read, 'machine', target.issue.machine_id);
        case 'output-chest':
            return entityNumberFromRead(read, 'chest', target.chest_id);
        default:
            return null;
    }
}

interface BlockingSource {
    is_empty: boolean;
    read_state: BuildReadState;
    read_error: string | null;
    read_ready: boolean;
    query_failures?: readonly LayoutQueryFailure[];
    target_refusal?: TargetRefusal;
    names: GameNames;
    notes: readonly ImportNote[];
    questions: readonly BuildQuestion[];
    blockers: BuildFacts['blockers'];
    has_machines_in_read: boolean;
    has_machine_entity: boolean;
    has_chosen_section: boolean;
    product_problem: ProductProblem | null;
    needs_product: boolean;
    typed_other_product?: ItemRef | null;
    setpoint_refusal?: ImportBuild['setpoint_refusal'] | null;
    hasEntity: (entity_number: number) => boolean;
    shownNumber: (entity_number: number) => number;
    machineName: (entity_number: number) => string;
    unclockedName: (entity_number: number) => string;
    chestName: (entity_number: number) => string;
    sourceName: (entity_number: number) => string;
    entityNumberOf: (issue: BuildStateValidationItem) => number | null;
    setpoint: Parameters<typeof layoutTakesSetpoint>[0] & { item: unknown; counts?: TargetCounts };
    validation_problems: readonly BuildStateValidationItem[];
    itemLabel: (item: ItemRef | string) => string;
}

function needsProductChoice(
    products_count: number,
    has_chosen_product: boolean,
    setpoint: { item: unknown; counts?: TargetCounts },
): boolean {
    if (products_count <= 1 || has_chosen_product) return false;
    if (countsOf(setpoint) === 'destroyed') return false;
    if (isItemRef(setpoint.item) && isFluidSetpoint({ item: setpoint.item, counts: setpoint.counts })) return false;
    return true;
}

function typedOtherProductOf(
    products: readonly { item: ItemRef }[],
    setpoint: { item: unknown; counts?: TargetCounts },
): ItemRef | null {
    const item = setpoint.item;
    if (!isItemRef(item) || item.name === '') return null;
    if (isFluidSetpoint({ item, counts: setpoint.counts })) return null;
    return products.some(product => sameItem(product.item, item)) ? null : item;
}

/** Strips links for any entity no longer present in the live build so deleted entities render as plain text while reading. */
const withoutGoneLinks = (problems: readonly LayoutProblem[], hasEntity: (entity_number: number) => boolean): LayoutProblem[] =>
    problems.map(problem => {
        if (problem.entity_number === null || hasEntity(problem.entity_number)) return problem;
        const copy: LayoutProblem = { ...problem, entity_number: null, target: null };
        delete copy.mention_name;
        return copy;
    });

function blockingStateFrom(source: BlockingSource): BuildState {
    if (source.is_empty) return { kind: 'empty' };
    if ((source.read_state === 'failed' || source.read_state === 'refused' || source.read_state === 'problem') && source.read_error !== null) {
        return {
            kind: 'problems',
            problems: [{
                key: `read:${source.read_state}`,
                kind: 'problem',
                text: source.read_error,
                target: { kind: 'layout-issues' },
                entity_number: null,
            }],
        };
    }

    const found: LayoutProblem[] = [];
    const seen_texts = new Set<string>();
    const add = (problem: LayoutProblem) => {
        const dedupe = problem.entity_number === null ? problem.text : `${problem.entity_number}:${problem.text}`;
        if (problem.kind === 'problem' && seen_texts.has(dedupe)) return;
        if (problem.kind === 'problem') seen_texts.add(dedupe);
        found.push(problem);
    };

    // 1. Open blocking questions — one item per question so Header, Panel, and Picture agree
    for (const question of source.questions) {
        if (!question.blocks) continue;
        const live = source.hasEntity(question.subject.entity_number);
        const text = question.kind === 'belt-conflict'
            ? beltConflictHeading(question)
            : questionText(question, item => source.itemLabel(item));
        add({
            key: `question:${question.key}`,
            kind: 'question',
            question_key: question.key,
            text,
            target: live ? { kind: 'layout-issues', entity_number: question.subject.entity_number } : null,
            entity_number: live ? question.subject.entity_number : null,
        });
    }
    for (const entity_number of source.blockers.missing_circuit_recipes) {
        const live = source.hasEntity(entity_number);
        const question_key = `circuit-recipe:${entity_number}`;
        add({
            key: `question:${question_key}`,
            kind: 'question',
            question_key,
            text: IMPORT_CAUSE_WORDS.missingCircuitRecipe(source.shownNumber(entity_number)),
            target: live ? { kind: 'layout-issues', entity_number } : null,
            entity_number: live ? entity_number : null,
        });
    }

    // 2. Read blockers and missing-recipe notes
    for (const { code, entity_number } of source.notes) {
        if (!NO_RECIPE.has(code)) continue;
        const live = source.hasEntity(entity_number);
        const name = source.machineName(entity_number);
        add({
            key: `note:${code}:${entity_number}`,
            kind: 'problem',
            text: code === 'machine:no-recipe' ? `Choose a recipe for ${name}.` : `Nothing shows yet what ${name} makes.`,
            target: live ? { kind: 'layout-entity', entity_number } : null,
            entity_number: live ? entity_number : null,
            ...(live && { mention_name: name }),
        });
    }
    for (const blocker of source.blockers.requester_blockers) {
        const live = source.hasEntity(blocker.entity_number);
        const number = source.shownNumber(blocker.entity_number);
        add({
            key: `requester:${blocker.entity_number}:${blocker.reason}`,
            kind: 'problem',
            text: IMPORT_CAUSE_WORDS.requester({ ...blocker, entity_number: number }, item => source.itemLabel(item)),
            target: live ? { kind: 'layout-entity', entity_number: blocker.entity_number } : null,
            entity_number: live ? blocker.entity_number : null,
            ...(live && { mention_name: `Requester chest ${number}` }),
        });
    }
    for (const { entity_number } of source.blockers.silo_blockers) {
        const live = source.hasEntity(entity_number);
        const name = chestLabel({ id: source.shownNumber(entity_number), type: 'rocket-silo' });
        add({
            key: `silo:${entity_number}`,
            kind: 'problem',
            text: IMPORT_CAUSE_WORDS.layoutAutomaticSilo(name),
            target: live ? { kind: 'layout-entity', entity_number } : null,
            entity_number: live ? entity_number : null,
            ...(live && { mention_name: name }),
        });
    }
    for (const { entity_number, kind, reason, source_entity } of source.blockers.unsourced_chests) {
        const live = source.hasEntity(entity_number);
        const name = source.chestName(entity_number);
        const source_name = source_entity === undefined ? undefined : source.sourceName(source_entity);
        add({
            key: `unsourced:${entity_number}`,
            kind: 'problem',
            text: IMPORT_CAUSE_WORDS.unsourcedChest(name, kind, reason, source_name),
            target: live ? { kind: 'layout-entity', entity_number } : null,
            entity_number: live ? entity_number : null,
            ...(live && { mention_name: name }),
        });
    }
    for (const cause of source.blockers.paste_causes) {
        const live = source.hasEntity(cause.entity_number);
        const said = { ...cause, entity_number: source.shownNumber(cause.entity_number) };
        add({
            key: `paste:${cause.code}:${cause.entity_number}${'index' in cause ? `:${cause.index}` : ''}`,
            kind: 'problem',
            text: IMPORT_CAUSE_WORDS.paste(said, source.itemLabel),
            target: live ? { kind: 'layout-entity', entity_number: cause.entity_number } : null,
            entity_number: live ? cause.entity_number : null,
            ...(live && { mention_name: pasteCauseName(said) }),
        });
    }
    for (const blocker of source.blockers.stated_contradictions) {
        const live = source.hasEntity(blocker.entity_number);
        add({
            key: `stated:${blocker.entity_number}:${blocker.lane}:${blocker.field}`,
            kind: 'problem',
            text: blocker.reason,
            target: live ? { kind: 'layout-entity', entity_number: blocker.entity_number } : null,
            entity_number: live ? blocker.entity_number : null,
        });
    }

    // 3. Product choice, setpoint and validation problems
    const blocks_on_product = source.product_problem !== null || source.needs_product;
    const has_read_setpoint_refusal = !blocks_on_product && source.setpoint.item === null && source.setpoint_refusal != null;
    if (source.product_problem !== null) {
        add({
            key: 'section:product-problem',
            kind: 'problem',
            text: productProblemText(source.product_problem, source.itemLabel),
            target: { kind: 'layout-product' },
            entity_number: null,
        });
    } else if (source.needs_product) {
        add({
            key: 'section:choose-product',
            kind: 'problem',
            text: needsProductChoiceText(source.has_chosen_section, source.typed_other_product, source.itemLabel),
            target: { kind: 'layout-product' },
            entity_number: null,
        });
    } else if (has_read_setpoint_refusal) {
        add({
            key: 'setpoint:read-refusal',
            kind: 'problem',
            text: setpointRefusalWords(source.setpoint_refusal!, source.names),
            target: { kind: 'target-item' },
            entity_number: null,
        });
    }

    const hint = wholeCopiesHint(source.setpoint.copies);
    if (hint !== null) {
        add({
            key: 'setpoint:whole-copies',
            kind: 'problem',
            text: hint,
            target: { kind: 'target-copies' },
            entity_number: null,
        });
    }

    const incomplete_rows = !source.read_ready || !layoutTakesSetpoint(source.setpoint);
    const blocking_issues = source.validation_problems.filter(issue => issue.blocks_generation !== false);
    const known = incomplete_rows
        ? blocking_issues.filter(issue => destOf(issue)?.kind.startsWith('target-'))
        : blocking_issues;

    for (const [index, issue] of known.entries()) {
        const dest = destOf(issue);
        if (hint !== null && dest?.kind === 'target-copies') continue;
        // Without any clocked machine (no recipe yet or empty section), SetpointBar shows "Choose a recipe to set the item"
        if (dest?.kind === 'target-item' && (!source.has_machines_in_read || blocks_on_product || has_read_setpoint_refusal)) continue;
        // Never repeat "Add a machine" when a machine already exists (e.g. without a recipe) or a section choice left machines out
        if (dest?.kind === 'add-machine') continue;
        const entity_number = source.entityNumberOf(issue);
        const live_entity = entity_number !== null && source.hasEntity(entity_number) ? entity_number : null;
        const target: FocusTarget | null = dest?.kind.startsWith('target-')
            ? dest
            : live_entity !== null
                ? { kind: 'layout-entity', entity_number: live_entity }
                : dest ?? { kind: 'layout-issues' };
        add({
            key: issue.id !== undefined ? `validation:${issue.id}` : `validation:${index}:${issue.text}`,
            kind: 'problem',
            text: layoutProblemText(issue.text),
            target,
            entity_number: live_entity,
            ...(issue.source !== undefined && { source: issue.source }),
            ...(issue.verbatim && { verbatim: true }),
        });
    }

    // 4. No machines in the clocked build (all sections left out / empty section, or only non-machines on grid)
    if (!source.has_machines_in_read && found.length === 0) {
        if (source.has_chosen_section) {
            add({
                key: 'section:no-machines',
                kind: 'problem',
                text: SECTION_NO_MACHINES,
                target: { kind: 'layout-issues' },
                entity_number: null,
            });
        } else if (!source.has_machine_entity) {
            add({
                key: 'build:no-machines',
                kind: 'problem',
                text: ADD_A_MACHINE,
                target: { kind: 'layout-issues' },
                entity_number: null,
            });
        } else {
            for (const note of source.notes) {
                if (!UNCLOCKED_MACHINE_NOTES.has(note.code)) continue;
                const body = noteText(note);
                if (body === '') continue;
                const live = source.hasEntity(note.entity_number);
                const name = source.unclockedName(note.entity_number);
                add({
                    key: `note:${note.code}:${note.entity_number}`,
                    kind: 'problem',
                    text: `${name}: ${body}`,
                    target: live ? { kind: 'layout-entity', entity_number: note.entity_number } : null,
                    entity_number: live ? note.entity_number : null,
                    ...(live && { mention_name: name }),
                });
            }
        }
    }

    // While awaiting a newer read, never mix the live build into the problem list or invent "The build is not complete"
    if (source.read_state === 'reading') {
        return { kind: 'reading', previous: found };
    }
    for (const failure of source.query_failures ?? []) {
        add({
            key: `query:${failure.kind}`,
            kind: 'problem',
            text: queryFailureText(failure),
            target: { kind: 'layout-issues' },
            entity_number: null,
        });
    }
    if (source.target_refusal !== undefined && (source.target_refusal.kind !== 'missing-machine' || (source.has_machines_in_read && !blocks_on_product))) {
        add({
            key: source.target_refusal.kind === 'missing-machine' ? 'setpoint:no-target-machine' : 'setpoint:reason',
            kind: 'problem',
            text: targetRefusalText(source.target_refusal, source),
            target: { kind: 'target-item' },
            entity_number: null,
        });
    }
    if (found.length > 0) return { kind: 'problems', problems: found };
    if (!source.read_ready) {
        return {
            kind: 'problems',
            problems: [{
                key: 'read:incomplete',
                kind: 'problem',
                text: 'The build is not complete: the clock generator cannot use it as it is.',
                target: { kind: 'layout-issues' },
                entity_number: null,
            }],
        };
    }
    return { kind: 'ready' };
}

/**
 * Single source of truth for blocking problems and open blocking questions of a build in the Layout view.
 * Header, Panel, Issues badge, Picture marks, and entity Warnings all read from here.
 */
export function buildStateOf(
    { build, read }: Pick<OpenLayout, 'build' | 'read'>,
    setpoint: Parameters<typeof layoutTakesSetpoint>[0] & { item: unknown; counts?: TargetCounts },
    problems: readonly BuildStateValidationItem[],
    options: BuildStateOptions = {},
): BuildState {
    if (build.entities.length === 0) return { kind: 'empty' };
    const live = new Set(build.entities.map(({ entity_number }) => entity_number));
    if (options.reading && options.previous !== undefined) {
        return { kind: 'reading', previous: withoutGoneLinks(options.previous, entity_number => live.has(entity_number)) };
    }
    if (read === null) return { kind: 'reading' };
    if (read.kind === 'failed') {
        const failed = blockingStateFrom({
            is_empty: false, read_state: 'failed', read_error: `The build could not be read: ${read.message}`, read_ready: false,
            notes: [], questions: [], blockers: { missing_circuit_recipes: [], requester_blockers: [], silo_blockers: [], unsourced_chests: [], paste_causes: [], stated_contradictions: [] },
            has_machines_in_read: false, has_machine_entity: false, has_chosen_section: false, product_problem: null, needs_product: false,
            hasEntity: () => false, shownNumber: n => n, machineName: () => 'the machine', unclockedName: () => 'The machine', chestName: () => 'the chest', sourceName: () => 'its source', entityNumberOf: () => null,
            setpoint, validation_problems: [], itemLabel: options.itemLabel ?? defaultLabel, names: options.names ?? NO_NAMES,
        });
        return options.reading ? { kind: 'reading', previous: failed.kind === 'problems' ? failed.problems : [] } : failed;
    }
    if (read.kind === 'refused') {
        const refused = blockingStateFrom({
            is_empty: false, read_state: 'refused', read_error: read.reason, read_ready: false,
            notes: [], questions: [], blockers: { missing_circuit_recipes: [], requester_blockers: [], silo_blockers: [], unsourced_chests: [], paste_causes: [], stated_contradictions: [] },
            has_machines_in_read: false, has_machine_entity: false, has_chosen_section: false, product_problem: null, needs_product: false,
            hasEntity: () => false, shownNumber: n => n, machineName: () => 'the machine', unclockedName: () => 'The machine', chestName: () => 'the chest', sourceName: () => 'its source', entityNumberOf: () => null,
            setpoint, validation_problems: [], itemLabel: options.itemLabel ?? defaultLabel, names: options.names ?? NO_NAMES,
        });
        return options.reading ? { kind: 'reading', previous: refused.kind === 'problems' ? refused.problems : [] } : refused;
    }
    if (read.kind === 'problem') {
        const problem = blockingStateFrom({
            is_empty: false, read_state: 'problem', read_error: BLUEPRINT_PROMPTS[read.problem].text, read_ready: false,
            notes: [], questions: [], blockers: { missing_circuit_recipes: [], requester_blockers: [], silo_blockers: [], unsourced_chests: [], paste_causes: [], stated_contradictions: [] },
            has_machines_in_read: false, has_machine_entity: false, has_chosen_section: false, product_problem: null, needs_product: false,
            hasEntity: () => false, shownNumber: n => n, machineName: () => 'the machine', unclockedName: () => 'The machine', chestName: () => 'the chest', sourceName: () => 'its source', entityNumberOf: () => null,
            setpoint, validation_problems: [], itemLabel: options.itemLabel ?? defaultLabel, names: options.names ?? NO_NAMES,
        });
        return options.reading ? { kind: 'reading', previous: problem.kind === 'problems' ? problem.problems : [] } : problem;
    }
    const shownNumber = (entity_number: number) =>
        read.numbers.machines[entity_number] ?? read.numbers.chests[entity_number] ?? read.numbers.inserters[entity_number]
        ?? read.numbers.belts[entity_number] ?? read.numbers.drills[entity_number] ?? entity_number;
    const questions: BuildQuestion[] = read.questions.map(question => {
        if (question.kind !== 'belt-addition') return { ...question, blocks: isBlockingQuestion(question) };
        const { key, subject, field, values } = question;
        return { kind: 'belt-conflict', key, subject, field: contractFieldOf(field), values, blocks: true };
    });
    return blockingStateFrom({
        is_empty: false,
        read_state: options.reading ? 'reading' : 'current',
        read_error: null,
        read_ready: read.status === 'ready',
        query_failures: options.query_failures,
        target_refusal: options.target_refusal,
        names: options.names ?? NO_NAMES,
        notes: read.build.notes,
        questions,
        blockers: {
            missing_circuit_recipes: read.build.missing_circuit_recipes ?? [],
            requester_blockers: read.build.requester_blockers ?? [],
            silo_blockers: read.build.silo_blockers ?? [],
            unsourced_chests: read.build.unsourced_chests ?? [],
            paste_causes: read.build.paste_causes ?? [],
            stated_contradictions: read.build.stated_contradictions ?? [],
        },
        has_machines_in_read: read.build.machines.length > 0,
        has_machine_entity: build.entities.some(entity => entityKindOf(entity.prototype) === 'machine'),
        has_chosen_section: read.build.selection != null,
        product_problem: options.reading ? null : productProblemOf(build, read, options.after_edit ?? false),
        needs_product: needsProductChoice(read.build.products?.length ?? 0, read.build.selection?.product !== undefined, setpoint),
        typed_other_product: typedOtherProductOf(read.build.products ?? [], setpoint),
        setpoint_refusal: read.build.setpoint_refusal ?? null,
        hasEntity: entity_number => live.has(entity_number),
        shownNumber,
        machineName: entity_number => {
            const id = read.numbers.machines[entity_number];
            return id === undefined ? 'the machine' : entityLabel('machine', id);
        },
        unclockedName: entity_number => {
            const id = read.numbers.machines[entity_number];
            if (id !== undefined) return entityLabel('machine', id);
            const prototype = build.entities.find(entity => entity.entity_number === entity_number)?.prototype;
            return prototype !== undefined ? (options.itemLabel ?? defaultLabel)(prototype) : 'The machine';
        },
        chestName: entity_number => {
            const id = shownNumber(entity_number);
            const prototype = build.entities.find(entity => entity.entity_number === entity_number)?.prototype
                ?? read.build.entities.find(entity => entity.entity_number === entity_number)?.name;
            return prototype === 'infinity-chest' ? `Infinity chest ${id}` : chestLabel({ id, type: prototype });
        },
        sourceName: entity_number => {
            const prototype = build.entities.find(entity => entity.entity_number === entity_number)?.prototype
                ?? read.build.entities.find(entity => entity.entity_number === entity_number)?.name;
            if (read.numbers.chests[entity_number] !== undefined) {
                const id = read.numbers.chests[entity_number];
                return prototype === 'infinity-chest' ? `Infinity chest ${id}` : chestLabel({ id, type: prototype });
            }
            if (read.numbers.machines[entity_number] !== undefined) return entityLabel('machine', read.numbers.machines[entity_number]);
            if (read.numbers.drills[entity_number] !== undefined) return entityLabel('drill', read.numbers.drills[entity_number]);
            if (read.numbers.belts[entity_number] !== undefined) return entityLabel('belt', read.numbers.belts[entity_number]);
            return prototype === undefined ? 'its source' : `the ${nameInSentence((options.itemLabel ?? defaultLabel)(prototype))}`;
        },
        entityNumberOf: issue => entityNumberOfValidation(issue, read, options.entities, options.all_validation_issues),
        setpoint,
        validation_problems: problems,
        itemLabel: options.itemLabel ?? defaultLabel,
    });
}

/** Adapter for callers/tests that hold `BuildFacts` and `EditorEntity[]` without a `LayoutBuildRead`. */
export function buildStateFromFacts({
    entities,
    entityOf,
    facts,
    validation_issues,
    setpoint,
    itemLabel,
}: {
    entities: readonly EditorEntity[];
    entityOf: (n: number) => EditorEntity | null;
    facts: BuildFacts;
    validation_issues: readonly BuildValidationIssue[];
    setpoint: { item?: unknown; items_per_second?: Parameters<typeof layoutTakesSetpoint>[0]['items_per_second']; copies: number; counts?: TargetCounts };
    itemLabel: (item: ItemRef | string) => string;
}): BuildState {
    const has_blockers = facts.questions.some(q => q.blocks)
        || facts.blockers.missing_circuit_recipes.length > 0
        || facts.blockers.requester_blockers.length > 0
        || facts.blockers.silo_blockers.length > 0
        || facts.blockers.unsourced_chests.length > 0
        || facts.blockers.paste_causes.length > 0
        || facts.blockers.stated_contradictions.length > 0;
    const has_machines_in_read = entities.some(entity => entity.kind === 'machine' && entity.row !== null);
    return blockingStateFrom({
        is_empty: entities.length === 0,
        read_state: facts.read_state,
        read_error: facts.read_error,
        read_ready: facts.read_state === 'current' && !has_blockers,
        notes: facts.notes,
        questions: facts.questions,
        blockers: facts.blockers,
        has_machines_in_read,
        has_machine_entity: entities.some(entity => entity.kind === 'machine'),
        has_chosen_section: facts.chosen !== null,
        product_problem: facts.product_problem ?? null,
        needs_product: needsProductChoice(facts.products.length, facts.chosen?.product !== undefined, { item: setpoint.item ?? null, counts: setpoint.counts }),
        typed_other_product: typedOtherProductOf(facts.products, { item: setpoint.item ?? null, counts: setpoint.counts }),
        setpoint_refusal: facts.setpoint_refusal ?? null,
        hasEntity: entity_number => entityOf(entity_number) !== null,
        shownNumber: entity_number => entityOf(entity_number)?.id ?? entity_number,
        machineName: entity_number => entityOf(entity_number)?.label ?? entityLabel('machine', entity_number),
        unclockedName: entity_number => {
            const entity = entityOf(entity_number);
            return entity?.label ?? (entity ? itemLabel(entity.prototype) : entityLabel('machine', entity_number));
        },
        chestName: entity_number => {
            const entity = entityOf(entity_number);
            const id = entity?.id ?? entity_number;
            return entity?.prototype === 'infinity-chest' ? `Infinity chest ${id}` : chestLabel({ id, type: entity?.prototype });
        },
        sourceName: entity_number => {
            const entity = entityOf(entity_number);
            if (entity === null) return 'its source';
            if (entity.kind === 'chest' && entity.id !== null) {
                return entity.prototype === 'infinity-chest' ? `Infinity chest ${entity.id}` : chestLabel({ id: entity.id, type: entity.prototype });
            }
            return entity.label ?? `the ${nameInSentence(itemLabel(entity.prototype))}`;
        },
        entityNumberOf: issue => entityNumberOfValidation(issue, null, entities, validation_issues),
        setpoint: {
            item: setpoint.item ?? null,
            items_per_second: setpoint.items_per_second ?? 1,
            copies: setpoint.copies,
            ...(setpoint.counts !== undefined && { counts: setpoint.counts }),
        },
        validation_problems: validation_issues,
        itemLabel,
        names: NO_NAMES,
    });
}

/** Formats blocking problem and question counts with the panel's words; uses a shorter form on narrow screens when both appear. */
export function blockingCountsText(
    problems: number,
    questions: number,
    { compact = false, other = false }: { compact?: boolean; other?: boolean } = {},
): string {
    const problem_word = other ? 'other problem' : 'problem';
    const problem_words = other ? 'other problems' : 'problems';
    const question_word = other ? 'other question' : 'question';
    const question_words = other ? 'other questions' : 'questions';
    if (problems > 0 && questions > 0) {
        return compact
            ? `${problems} prob, ${questions} q`
            : `${countOf(problems, problem_word, problem_words)}, ${countOf(questions, question_word, question_words)}`;
    }
    if (questions > 0) return countOf(questions, question_word, question_words);
    return countOf(problems, problem_word, problem_words);
}

/** The words of the state in the app bar; null where there is nothing to say */
export function buildStateText(state: BuildState, options?: { compact?: boolean }): string | null {
    if (state.kind === 'problems') {
        const problems = state.problems.filter(item => item.kind === 'problem').length;
        const questions = state.problems.length - problems;
        return blockingCountsText(problems, questions, options);
    }
    if (state.kind === 'reading') return 'Updating…';
    return state.kind === 'ready' ? 'Ready' : null;
}
