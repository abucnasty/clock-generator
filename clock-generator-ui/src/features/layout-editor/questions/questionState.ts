import { entityLabel, type ItemRef, type RecipeRef } from 'clock-generator/light';
import type { ImportNote } from 'clock-generator/browser';
import {
    circuitFilterCheck, circuitsRemovedText, duplicateNoteText, GROUPED_NOTE, noteText, notReadText, otherLanesText,
    sectionEdgeSupplyText, sharedLaneText, sharedSupplyText, singleItemLaneTexts,
} from '@/utils/blueprintPaste';
import type { BuildValidationIssue } from '@/utils/buildValidation';
import { beltLaneLabel, chestLabel, sentenceStart } from '@/utils/entityLabel';
import type { NamedEntity } from '@/utils/entityMentions';
import type { FocusTarget } from '@/utils/firstProblem';
import { beltOverrideFieldId } from '../belts/beltState';
import { buildStateFromFacts, type BuildState } from '../model/buildState';
import type { EditorEntity } from '../model/entities';
import type { BuildFacts, BuildQuestion } from '../model/facts';
import { entityOfTarget } from '../model/showTarget';
import type { BeltLaneFocus } from './EntityLink';
import { unusedFieldLabel } from './formatConflict';

/** A machine whose recipe a circuit wire sets, asked as an open question beside the picture (blocking in its section, non-blocking outside) */
interface CircuitRecipeQuestion {
    kind: 'circuit-recipe';
    key: string;
    entity_number: number;
    label: string;
    options: readonly string[];
    blueprint_recipe?: RecipeRef;
    blocks: boolean;
}

/** Any open question shown beside the picture: every import question, belt conflicts, and missing circuit recipes */
export type QuestionEntry = BuildQuestion | CircuitRecipeQuestion;

export interface IssueItem {
    key: string;
    text: string;
    severity: 'error' | 'warning' | 'info';
    blocks: boolean;
    /** Target to focus when no entity mention is clicked (e.g. setpoint fields) */
    target: FocusTarget | null;
    /** Primary entity number when the issue belongs to one entity */
    entity_number: number | null;
    /** Mention for the issue's own entity when it is not already in the shared `mentions` table */
    extra_mention?: NamedEntity;
    /** Entity mentions in `text` that become links to select and show the entity (shared across issues) */
    mentions: readonly NamedEntity[];
    /** When present, clicking a belt mention opens the Lanes tab for this lane and focuses `field_id` */
    belt_lane?: BeltLaneFocus;
    please_check?: boolean;
}

export interface GroundPickupItem {
    entity_number: number;
    entity: EditorEntity;
    end: 'pickup' | 'drop' | 'both';
    chained: boolean;
    code: 'inserter-left-out:ground-pickup' | 'inserter-left-out:ground-drop' | 'inserter-left-out:ground-both';
}

const NO_RECIPE_CODES = new Set<ImportNote['code']>(['machine:no-recipe', 'furnace:no-product']);
const GROUND_CODES: Readonly<Partial<Record<ImportNote['code'], GroundPickupItem['end']>>> = {
    'inserter-left-out:ground-pickup': 'pickup',
    'inserter-left-out:ground-drop': 'drop',
    'inserter-left-out:ground-both': 'both',
};

/** The entity number a question is about */
export const questionEntityNumber = (question: QuestionEntry): number =>
    question.kind === 'circuit-recipe' ? question.entity_number : question.subject.entity_number;

/** Whether any open question still blocks Generate and target-rate queries for the current view */
export const hasBlockingQuestions = (questions: readonly QuestionEntry[]): boolean =>
    questions.some(question => question.blocks);

/** All questions from `facts` (import questions, belt conflicts, and missing circuit recipes), ordered blocking first */
export function allQuestionsOf(facts: BuildFacts, entityOf: (n: number) => EditorEntity | null): QuestionEntry[] {
    if (facts.read_state === 'failed' || facts.read_state === 'refused' || facts.read_state === 'problem') return [];
    const circuitEntry = (entity_number: number, blocks: boolean): CircuitRecipeQuestion => {
        const entity = entityOf(entity_number);
        const blueprint_recipe = facts.circuit_blueprint_recipes?.get(entity_number);
        return {
            kind: 'circuit-recipe',
            key: `circuit-recipe:${entity_number}`,
            entity_number,
            label: entity?.label ?? entityLabel('machine', entity_number),
            options: facts.circuit_recipes.get(entity_number) ?? [],
            ...(blueprint_recipe !== undefined && { blueprint_recipe }),
            blocks,
        };
    };
    const circuit: CircuitRecipeQuestion[] = [
        ...facts.blockers.missing_circuit_recipes.map(entity_number => circuitEntry(entity_number, true)),
        ...(facts.outside_circuit_recipes ?? []).map(entity_number => circuitEntry(entity_number, false)),
    ];
    return orderQuestions([...facts.questions, ...circuit]);
}

/** Blocking questions always come before non-blocking ones with defaults, keeping engine order within each group */
function orderQuestions(questions: readonly QuestionEntry[]): QuestionEntry[] {
    return [...questions.filter(question => question.blocks), ...questions.filter(question => !question.blocks)];
}

/** Ground-pickup / drop / both inserters still present in the build */
export function groundPickupNotesOf(
    notes: readonly ImportNote[],
    entityOf: (n: number) => EditorEntity | null,
    ground_inserters?: BuildFacts['ground_inserters'],
): GroundPickupItem[] {
    const seen = new Set<number>();
    const found: GroundPickupItem[] = [];
    for (const note of notes) {
        const end = GROUND_CODES[note.code];
        if (end === undefined || seen.has(note.entity_number)) continue;
        const entity = entityOf(note.entity_number);
        if (entity === null) continue;
        seen.add(note.entity_number);
        found.push({
            entity_number: note.entity_number,
            entity,
            end,
            chained: ground_inserters?.get(note.entity_number)?.chained ?? false,
            code: note.code as GroundPickupItem['code'],
        });
    }
    return found;
}

/** Builds a shared mention table of every entity currently in the build that has a display name */
export function entityMentionsOf(entities: readonly EditorEntity[]): { all: NamedEntity[]; keys: ReadonlySet<string> } {
    const seen = new Set<string>();
    const names: NamedEntity[] = [];
    for (const entity of entities) {
        if (entity.id === null) continue;
        const key = `${entity.kind}:${entity.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const name = entity.kind === 'chest' ? chestLabel({ id: entity.id, type: entity.prototype }) : entity.label;
        if (name === null) continue;
        const generic = entity.kind === 'chest' ? entityLabel('chest', entity.id) : null;
        names.push({
            name,
            entity: { entity_number: entity.entity_number },
            listed: entity.id,
            ...(generic !== null && generic !== name && { aliases: [generic] }),
        });
    }
    return { all: names, keys: seen };
}

const displayNameOf = (entity: EditorEntity | null, entity_number: number, itemLabel: (id: string) => string): string => {
    if (entity === null) return `Entity ${entity_number}`;
    if (entity.kind === 'chest' && entity.id !== null) return chestLabel({ id: entity.id, type: entity.prototype });
    return entity.label ?? itemLabel(entity.prototype);
};

interface CollectIssuesInput {
    entities: readonly EditorEntity[];
    entityOf: (n: number) => EditorEntity | null;
    facts: BuildFacts;
    /** Unified build state from `buildStateOf`; when omitted (e.g. unit tests), derived from `facts` via the same rules */
    build_state?: BuildState;
    validation_issues: readonly BuildValidationIssue[];
    setpoint: { item?: unknown; items_per_second?: number | { numerator: number; denominator: number }; copies: number };
    itemLabel: (item: ItemRef | string) => string;
}

export interface CollectedIssues {
    problems: IssueItem[];
    check_notes: IssueItem[];
    ground_notes: GroundPickupItem[];
    unused_notes: IssueItem[];
    notes_and_warnings: IssueItem[];
}

/** Collects all blocking problems (from `buildStateOf`), ground pickup notes, unused statements, and non-blocking notes/warnings */
export function collectIssues({ entities, entityOf, facts, build_state, validation_issues, setpoint, itemLabel }: CollectIssuesInput): CollectedIssues {
    const { all: all_mentions, keys: mention_keys } = entityMentionsOf(entities);
    const extraMention = (entity: EditorEntity | null, name: string | null): NamedEntity | undefined =>
        entity === null || name === null || (entity.id !== null && mention_keys.has(`${entity.kind}:${entity.id}`))
            ? undefined
            : { name, entity: { entity_number: entity.entity_number } };
    const state = build_state ?? buildStateFromFacts({ entities, entityOf, facts, validation_issues, setpoint, itemLabel });
    const raw_problems = state.kind === 'problems'
        ? state.problems
        : state.kind === 'reading'
            ? (state.previous ?? [])
            : [];
    const problems: IssueItem[] = raw_problems
        .filter(problem => problem.kind === 'problem')
        .map(problem => {
            const entity = problem.entity_number === null ? null : entityOf(problem.entity_number);
            const name = problem.mention_name ?? (entity ? displayNameOf(entity, problem.entity_number!, item => itemLabel(item)) : null);
            const extra_mention = extraMention(entity, name);
            const is_unlinked_blocker = entity === null && !problem.key.startsWith('validation:') && !problem.key.startsWith('stated:');
            return {
                key: problem.key,
                text: problem.text,
                severity: 'error',
                blocks: true,
                target: problem.target,
                entity_number: entity === null ? null : problem.entity_number,
                ...(extra_mention !== undefined && { extra_mention }),
                mentions: is_unlinked_blocker ? [] : all_mentions,
            };
        });

    const notes_and_warnings: IssueItem[] = [];
    for (const issue of validation_issues) {
        if (issue.blocks_generation) continue;
        // Ground inserters have their own dedicated section from `facts.notes`
        if (issue.advisory?.kind === 'ground-inserters') continue;
        const dest = issue.field_target ?? issue.target;
        const resolved = issue.target === null ? null : entityOfTarget(issue.target, entities, validation_issues);
        notes_and_warnings.push({
            key: `validation:${issue.id}`,
            text: issue.text,
            severity: issue.severity,
            blocks: false,
            target: resolved !== null ? { kind: 'layout-entity', entity_number: resolved.entity_number } : dest,
            entity_number: resolved?.entity_number ?? null,
            mentions: all_mentions,
        });
    }

    const ground_notes = groundPickupNotesOf(facts.notes, entityOf, facts.ground_inserters);

    const check_notes: IssueItem[] = [];
    for (const lane of facts.chosen?.lanes ?? []) {
        if (lane.role !== 'takes' || lane.supply_key === undefined) continue;
        const entity = entityOf(lane.line);
        if (entity === null) continue;
        const belt = facts.beltOf(entity);
        if ((belt?.lanes[lane.lane - 1]?.stated.supply_rate?.length ?? 0) > 0) continue;
        const name = beltLaneLabel(lane.place, lane.lane);
        check_notes.push({
            key: `cut-supply:${lane.line}:${lane.lane}`,
            text: sectionEdgeSupplyText(lane),
            severity: 'warning',
            blocks: false,
            target: { kind: 'layout-entity', entity_number: lane.line },
            entity_number: lane.line,
            belt_lane: { lane: lane.lane, field_id: beltOverrideFieldId('supply_rate', lane.lane) },
            mentions: [{ name, entity: { line: lane.line } }],
            please_check: true,
        });
    }

    const shared_supplies = facts.shared_supply ?? [];
    const machineEntriesOf = (numbers: readonly number[]) => numbers.map(entity_number => {
        const machine = entityOf(entity_number);
        const id = machine?.id ?? entity_number;
        return { entity_number, id, label: machine?.label ?? entityLabel('machine', entity_number) };
    }).sort((a, b) => a.id - b.id || a.entity_number - b.entity_number);
    for (const [index, shared] of shared_supplies.entries()) {
        const subject_entity = entityOf(shared.line);
        const subject = entityLabel('belt', shared.place);
        const feeders = machineEntriesOf(shared.feeders);
        const takers = machineEntriesOf(shared.takers);
        const open_takers = machineEntriesOf(shared.open_takers);
        const seen_machines = new Set<number>();
        const machine_mentions: NamedEntity[] = [];
        for (const { entity_number, id, label } of [...feeders, ...takers, ...open_takers]) {
            if (seen_machines.has(entity_number)) continue;
            seen_machines.add(entity_number);
            machine_mentions.push({ name: label, entity: { entity_number }, listed: id });
        }
        const mentions: NamedEntity[] = [
            ...(subject_entity ? [{ name: subject, entity: { entity_number: shared.line } }] : []),
            ...machine_mentions,
        ];
        check_notes.push({
            key: `shared-supply:${shared.line}`,
            text: sharedSupplyText(
                subject,
                {
                    feeders: feeders.map(entry => entry.label),
                    takers: takers.map(entry => entry.label),
                    open_takers: open_takers.map(entry => entry.label),
                },
                index === shared_supplies.length - 1,
            ),
            severity: 'warning',
            blocks: false,
            target: subject_entity ? { kind: 'layout-entity', entity_number: shared.line } : null,
            entity_number: subject_entity ? shared.line : null,
            mentions,
        });
    }

    const seen_circuit_filters = new Set<number>();
    for (const note of facts.notes) {
        if (note.code !== 'circuit:filters' || seen_circuit_filters.has(note.entity_number)) continue;
        const entity = entityOf(note.entity_number);
        if (entity === null || entity.kind !== 'inserter') continue;
        seen_circuit_filters.add(note.entity_number);
        if (facts.circuit_filters.get(note.entity_number) === true) continue;
        const number = entity.id ?? note.entity_number;
        const name = entityLabel('inserter', number);
        const extra_mention = extraMention(entity, name);
        check_notes.push({
            key: `circuit-filter:${note.entity_number}`,
            text: circuitFilterCheck(number),
            severity: 'warning',
            blocks: false,
            target: { kind: 'layout-entity', entity_number: note.entity_number },
            entity_number: note.entity_number,
            ...(extra_mention !== undefined && { extra_mention }),
            mentions: all_mentions,
            please_check: true,
        });
    }

    const unused_notes: IssueItem[] = [];
    for (const unused of facts.unused) {
        const entity = entityOf(unused.entity_number);
        if (entity === null) continue;
        const name = displayNameOf(entity, unused.entity_number, item => itemLabel(item));
        const where = unused.lane === undefined ? name : `${name}, lane ${unused.lane}`;
        const field = unusedFieldLabel(unused.field);
        unused_notes.push({
            key: `unused:${unused.entity_number}:${unused.lane ?? 0}:${unused.field}`,
            text: `${where}: stated ${field} is not used by this build.`,
            severity: 'warning',
            blocks: false,
            target: { kind: 'layout-entity', entity_number: unused.entity_number },
            entity_number: unused.entity_number,
            mentions: [{ name, entity: { entity_number: unused.entity_number } }],
        });
    }

    for (const shared of facts.shared_lanes) {
        const entity = entityOf(shared.line);
        const name = beltLaneLabel(shared.place, shared.lane);
        notes_and_warnings.push({
            key: `shared-lane:${shared.line}:${shared.lane}`,
            text: sharedLaneText(shared, item => itemLabel(item)),
            severity: 'warning',
            blocks: false,
            target: entity ? { kind: 'layout-entity', entity_number: shared.line } : null,
            entity_number: entity ? shared.line : null,
            mentions: entity ? [{ name, entity: { entity_number: shared.line } }] : [],
        });
    }

    if (facts.research_bonuses !== null && facts.single_item_lanes.length > 0) {
        const singles = singleItemLaneTexts(facts.single_item_lanes, facts.research_bonuses, id => itemLabel(id));
        for (const { line, place, text } of singles) {
            const entity = entityOf(line);
            notes_and_warnings.push({
                key: `single-item:${line}:${text}`,
                text,
                severity: 'info',
                blocks: false,
                target: entity ? { kind: 'layout-entity', entity_number: line } : null,
                entity_number: entity ? line : null,
                mentions: entity ? [{ name: entityLabel('belt', place), entity: { entity_number: line } }] : [],
            });
        }
        if (singles.length > 0) {
            notes_and_warnings.push({
                key: 'single-item:others',
                text: otherLanesText(facts.research_bonuses),
                severity: 'info',
                blocks: false,
                target: null,
                entity_number: null,
                mentions: [],
            });
        }
    }

    const not_read = notReadText(facts.ignored, id => itemLabel(id));
    if (not_read !== null) {
        const has_unknown = facts.notes.some(note => note.code === GROUPED_NOTE);
        notes_and_warnings.push({
            key: 'ignored:not-read',
            text: not_read,
            severity: has_unknown ? 'warning' : 'info',
            blocks: false,
            target: null,
            entity_number: null,
            mentions: [],
        });
    }

    const circuits_removed = circuitsRemovedText(facts);
    if (circuits_removed !== null) {
        notes_and_warnings.push({
            key: 'circuit:removed',
            text: circuits_removed,
            severity: 'info',
            blocks: false,
            target: null,
            entity_number: null,
            mentions: [],
        });
    }

    const surfaced_problem_keys = new Set(problems.map(problem => problem.key));
    const row_by_number = new Map((facts.note_context?.entities ?? []).map(entry => [entry.entity_number, entry.row]));
    const lane_ends_shown = new Set<string>();
    for (const [index, note] of facts.notes.entries()) {
        const entity = note.entity_number === 0 ? null : entityOf(note.entity_number);
        if (note.code === GROUPED_NOTE || note.code === 'circuit:removed' || (note.code === 'circuit:filters' && entity?.kind === 'inserter') || NO_RECIPE_CODES.has(note.code) || GROUND_CODES[note.code] !== undefined || surfaced_problem_keys.has(`note:${note.code}:${note.entity_number}`)) continue;
        if (note.entity_number !== 0 && entity === null && note.duplicate === undefined) continue;
        if (note.duplicate !== undefined) {
            const { summary, dropped } = duplicateNoteText(note.entity_number, note.duplicate, id => itemLabel(id));
            notes_and_warnings.push({
                key: `note:${index}:${note.entity_number}:${note.code}`,
                text: [summary, ...dropped].join(' '),
                severity: note.please_check ? 'warning' : 'info',
                blocks: false,
                target: entity ? { kind: 'layout-entity', entity_number: note.entity_number } : null,
                entity_number: entity ? note.entity_number : null,
                mentions: all_mentions,
                please_check: note.please_check,
            });
            continue;
        }
        const context = facts.note_context === null ? undefined : {
            pasted: facts.note_context,
            copies: setpoint.copies,
            row: row_by_number.get(note.entity_number),
            entity_number: note.entity_number,
        };
        const body = noteText(note, context);
        if (body === '') continue;
        if (note.code === 'unread:lane-end') {
            const dedupe = `${note.entity_number}|${body}`;
            if (lane_ends_shown.has(dedupe)) continue;
            lane_ends_shown.add(dedupe);
        }
        const subject = note.entity_number === 0 ? 'The build' : displayNameOf(entity, note.entity_number, id => itemLabel(id));
        const text = note.code === 'unread:copy-offset' ? sentenceStart(body) : `${subject}: ${body}`;
        const extra_mention = extraMention(entity, subject);
        notes_and_warnings.push({
            key: `note:${index}:${note.entity_number}:${note.code}:${note.lane ?? ''}:${note.field ?? ''}`,
            text,
            severity: note.please_check ? 'warning' : 'info',
            blocks: false,
            target: entity ? { kind: 'layout-entity', entity_number: note.entity_number } : null,
            entity_number: entity ? note.entity_number : null,
            ...(extra_mention !== undefined && { extra_mention }),
            mentions: all_mentions,
            please_check: note.please_check,
        });
    }

    return { problems, check_notes, ground_notes, unused_notes, notes_and_warnings };
}
