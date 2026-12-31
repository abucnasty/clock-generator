import { entityLabel, type ItemRef } from 'clock-generator/light';
import type { ImportNote } from 'clock-generator/browser';
import {
    duplicateNoteText, GROUPED_NOTE, IMPORT_CAUSE_WORDS, noteText, notReadText, otherLanesText, pasteCauseName, sharedLaneText, singleItemLaneTexts,
} from '@/utils/blueprintPaste';
import type { BuildValidationIssue } from '@/utils/buildValidation';
import { beltLaneLabel, chestLabel, sentenceStart } from '@/utils/entityLabel';
import type { NamedEntity } from '@/utils/entityMentions';
import type { FocusTarget } from '@/utils/firstProblem';
import { wholeCopiesHint } from '../model/buildState';
import type { EditorEntity } from '../model/entities';
import type { BeltConflict, BuildFacts, BuildQuestion } from '../model/facts';
import { entityOfTarget } from '../model/showTarget';
import { unusedFieldLabel } from './formatConflict';

/** A machine whose recipe a circuit wire sets, asked as an open blocking question beside the picture */
interface CircuitRecipeQuestion {
    kind: 'circuit-recipe';
    key: string;
    entity_number: number;
    label: string;
    options: readonly string[];
    blocks: true;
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
    please_check?: boolean;
}

export interface GroundPickupItem {
    entity_number: number;
    entity: EditorEntity;
    end: 'pickup' | 'drop' | 'both';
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

/** All questions from `facts` (import questions, belt conflicts, and missing circuit recipes), ordered blocking first */
export function allQuestionsOf(facts: BuildFacts, entityOf: (n: number) => EditorEntity | null): QuestionEntry[] {
    const circuit: CircuitRecipeQuestion[] = facts.blockers.missing_circuit_recipes.map(entity_number => {
        const entity = entityOf(entity_number);
        return {
            kind: 'circuit-recipe',
            key: `circuit-recipe:${entity_number}`,
            entity_number,
            label: entity?.label ?? entityLabel('machine', entity_number),
            options: facts.circuit_recipes.get(entity_number) ?? [],
            blocks: true,
        };
    });
    return orderQuestions([...facts.questions, ...circuit]);
}

/** Blocking questions always come before non-blocking ones with defaults, keeping engine order within each group */
function orderQuestions(questions: readonly QuestionEntry[]): QuestionEntry[] {
    return [...questions.filter(question => question.blocks), ...questions.filter(question => !question.blocks)];
}

/**
 * Snapshot of the live stated value behind a question. Comparing the current build's snapshot to the snapshot taken when
 * `facts` arrived tells whether the user has already answered (or cleared) this question while the next read is in flight.
 */
function questionStatedSignature(
    question: QuestionEntry,
    entityOf: (n: number) => EditorEntity | null,
    beltOf: BuildFacts['beltOf'],
): string {
    const entity = entityOf(questionEntityNumber(question));
    if (entity === null) return 'gone';
    if (question.kind === 'circuit-recipe') {
        return entity.kind === 'machine' ? JSON.stringify(entity.stated.recipe ?? null) : 'none';
    }
    switch (question.kind) {
        case 'drill-ore':
            return entity.kind === 'drill' ? JSON.stringify(entity.stated.ore ?? null) : 'none';
        case 'output-end':
            return entity.kind === 'belt' ? JSON.stringify(entity.stated.output_end ?? null) : 'none';
        case 'lane-item': {
            const lane = beltOf(entity)?.lanes[(question.subject.lane ?? 1) - 1];
            return JSON.stringify(lane?.stated.item?.map(entry => entry.value) ?? []);
        }
        case 'lane-export': {
            const lane = beltOf(entity)?.lanes[(question.subject.lane ?? 1) - 1];
            return JSON.stringify(lane?.stated.secondary_setpoint?.map(entry => entry.value) ?? []);
        }
        case 'lane-sharing': {
            const belt = beltOf(entity);
            return JSON.stringify(belt?.lanes.map(lane => lane.stated.sharing?.map(entry => entry.value) ?? []) ?? []);
        }
        case 'belt-conflict':
            return conflictSignature(question, beltOf(entity));
    }
}

function conflictSignature(question: BeltConflict, belt: ReturnType<BuildFacts['beltOf']>): string {
    if (belt === null) return 'none';
    if (question.field === 'flow_direction') {
        return belt.flow_direction.length <= 1 ? `settled:${JSON.stringify(belt.flow_direction[0]?.value ?? null)}` : `conflict:${belt.flow_direction.length}`;
    }
    const stated = belt.lanes[(question.subject.lane ?? 1) - 1].stated[question.field] ?? [];
    return stated.length <= 1 ? `settled:${JSON.stringify(stated[0]?.value ?? null)}` : `conflict:${stated.length}`;
}

/** Captures the stated signatures of every question at the moment `facts` arrives */
export function snapshotQuestions(
    questions: readonly QuestionEntry[],
    entityOf: (n: number) => EditorEntity | null,
    beltOf: BuildFacts['beltOf'],
): ReadonlyMap<string, string> {
    return new Map(questions.map(question => [question.key, questionStatedSignature(question, entityOf, beltOf)]));
}

/**
 * Splits `questions` into those still open and those already answered in the live build while the next read runs.
 * When the read has failed or been refused, questions are never hidden behind an "Updating…" state.
 */
export function partitionQuestions(
    questions: readonly QuestionEntry[],
    facts: BuildFacts,
    entityOf: (n: number) => EditorEntity | null,
    read_snapshot: ReadonlyMap<string, string>,
): { open: QuestionEntry[]; pending: QuestionEntry[] } {
    const open: QuestionEntry[] = [];
    const pending: QuestionEntry[] = [];
    const is_reading = facts.read_state === 'reading';
    for (const question of questions) {
        const entity = entityOf(questionEntityNumber(question));
        if (entity === null) continue;
        if (is_reading) {
            const now = questionStatedSignature(question, entityOf, facts.beltOf);
            const at_read = read_snapshot.get(question.key);
            if (at_read !== undefined && now !== at_read) {
                pending.push(question);
                continue;
            }
        }
        open.push(question);
    }
    return { open, pending };
}

/** Ground-pickup / drop / both inserters still present in the build */
export function groundPickupNotesOf(notes: readonly ImportNote[], entityOf: (n: number) => EditorEntity | null): GroundPickupItem[] {
    const seen = new Set<number>();
    const found: GroundPickupItem[] = [];
    for (const note of notes) {
        const end = GROUND_CODES[note.code];
        if (end === undefined || seen.has(note.entity_number)) continue;
        const entity = entityOf(note.entity_number);
        if (entity === null) continue;
        seen.add(note.entity_number);
        found.push({ entity_number: note.entity_number, entity, end, code: note.code as GroundPickupItem['code'] });
    }
    return found;
}

/** Builds a shared mention table of every entity currently in the build that has a display name */
function entityMentionsOf(entities: readonly EditorEntity[]): { all: NamedEntity[]; keys: ReadonlySet<string> } {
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

/** Shown display number of an entity in the current build (falls back to `entity_number`) */
const displayNumberOf = (entity_number: number, entityOf: (n: number) => EditorEntity | null) => entityOf(entity_number)?.id ?? entity_number;

const displayNameOf = (entity: EditorEntity | null, entity_number: number, itemLabel: (id: string) => string): string => {
    if (entity === null) return `Entity ${entity_number}`;
    if (entity.kind === 'chest' && entity.id !== null) return chestLabel({ id: entity.id, type: entity.prototype });
    return entity.label ?? itemLabel(entity.prototype);
};

interface CollectIssuesInput {
    entities: readonly EditorEntity[];
    entityOf: (n: number) => EditorEntity | null;
    facts: BuildFacts;
    validation_issues: readonly BuildValidationIssue[];
    setpoint: { copies: number };
    itemLabel: (item: ItemRef | string) => string;
}

export interface CollectedIssues {
    problems: IssueItem[];
    ground_notes: GroundPickupItem[];
    unused_notes: IssueItem[];
    notes_and_warnings: IssueItem[];
}

/** Collects all blocking problems, ground pickup notes, unused statements, and non-blocking notes/warnings for the build */
export function collectIssues({ entities, entityOf, facts, validation_issues, setpoint, itemLabel }: CollectIssuesInput): CollectedIssues {
    const { all: all_mentions, keys: mention_keys } = entityMentionsOf(entities);
    const extraMention = (entity: EditorEntity | null, name: string | null): NamedEntity | undefined =>
        entity === null || name === null || (entity.id !== null && mention_keys.has(`${entity.kind}:${entity.id}`))
            ? undefined
            : { name, entity: { entity_number: entity.entity_number } };
    const problems: IssueItem[] = [];
    const seen_problems = new Set<string>();
    const addProblem = (item: IssueItem) => {
        if (seen_problems.has(item.text)) return;
        seen_problems.add(item.text);
        problems.push(item);
    };

    if ((facts.read_state === 'failed' || facts.read_state === 'refused' || facts.read_state === 'problem') && facts.read_error !== null) {
        addProblem({ key: `read:${facts.read_state}`, text: facts.read_error, severity: 'error', blocks: true, target: null, entity_number: null, mentions: [] });
    }

    for (const note of facts.notes) {
        if (!NO_RECIPE_CODES.has(note.code)) continue;
        const entity = entityOf(note.entity_number);
        if (entity === null) continue;
        const name = entity.label ?? entityLabel('machine', note.entity_number);
        const text = note.code === 'machine:no-recipe' ? `Choose a recipe for ${name}.` : `Nothing shows yet what ${name} makes.`;
        addProblem({
            key: `note:${note.code}:${note.entity_number}`, text, severity: 'error', blocks: true,
            target: { kind: 'layout-entity', entity_number: note.entity_number }, entity_number: note.entity_number,
            mentions: [{ name, entity: { entity_number: note.entity_number } }],
        });
    }

    for (const blocker of facts.blockers.requester_blockers) {
        const entity = entityOf(blocker.entity_number);
        const number = displayNumberOf(blocker.entity_number, entityOf);
        const text = IMPORT_CAUSE_WORDS.requester({ ...blocker, entity_number: number }, item => itemLabel(item));
        addProblem({
            key: `requester:${blocker.entity_number}:${blocker.reason}`, text, severity: 'error', blocks: true,
            target: entity ? { kind: 'layout-entity', entity_number: blocker.entity_number } : null,
            entity_number: entity ? blocker.entity_number : null,
            mentions: entity ? [{ name: `Requester chest ${number}`, entity: { entity_number: blocker.entity_number } }] : [],
        });
    }

    for (const { entity_number } of facts.blockers.silo_blockers) {
        const entity = entityOf(entity_number);
        const name = chestLabel({ id: displayNumberOf(entity_number, entityOf), type: 'rocket-silo' });
        addProblem({
            key: `silo:${entity_number}`, text: IMPORT_CAUSE_WORDS.layoutAutomaticSilo(name), severity: 'error', blocks: true,
            target: entity ? { kind: 'layout-entity', entity_number } : null,
            entity_number: entity ? entity_number : null,
            mentions: entity ? [{ name, entity: { entity_number } }] : [],
        });
    }

    for (const cause of facts.blockers.paste_causes) {
        const entity = entityOf(cause.entity_number);
        const said = { ...cause, entity_number: displayNumberOf(cause.entity_number, entityOf) };
        const text = IMPORT_CAUSE_WORDS.paste(said, itemLabel);
        const name = pasteCauseName(said);
        addProblem({
            key: `paste:${cause.code}:${cause.entity_number}${'index' in cause ? `:${cause.index}` : ''}`, text, severity: 'error', blocks: true,
            target: entity ? { kind: 'layout-entity', entity_number: cause.entity_number } : null,
            entity_number: entity ? cause.entity_number : null,
            mentions: entity ? [{ name, entity: { entity_number: cause.entity_number } }] : [],
        });
    }

    for (const blocker of facts.blockers.stated_contradictions) {
        const entity = entityOf(blocker.entity_number);
        const name = entity ? displayNameOf(entity, blocker.entity_number, item => itemLabel(item)) : null;
        const extra_mention = extraMention(entity, name);
        addProblem({
            key: `stated:${blocker.entity_number}:${blocker.lane}:${blocker.field}`, text: blocker.reason, severity: 'error', blocks: true,
            target: entity ? { kind: 'layout-entity', entity_number: blocker.entity_number } : null,
            entity_number: entity ? blocker.entity_number : null,
            ...(extra_mention !== undefined && { extra_mention }),
            mentions: all_mentions,
        });
    }

    const copies_hint = wholeCopiesHint(setpoint.copies);
    if (copies_hint !== null) {
        addProblem({ key: 'setpoint:whole-copies', text: copies_hint, severity: 'error', blocks: true, target: { kind: 'target-copies' }, entity_number: null, mentions: [] });
    }

    const incomplete_rows = facts.questions.some(q => q.blocks)
        || facts.blockers.missing_circuit_recipes.length > 0
        || facts.blockers.requester_blockers.length > 0
        || facts.blockers.silo_blockers.length > 0
        || facts.blockers.paste_causes.length > 0
        || facts.blockers.stated_contradictions.length > 0
        || facts.read_state !== 'current';

    const notes_and_warnings: IssueItem[] = [];
    for (const issue of validation_issues) {
        const dest = issue.field_target ?? issue.target;
        if (copies_hint !== null && dest?.kind === 'target-copies') continue;
        // Ground inserters have their own dedicated section from `facts.notes`
        if (issue.advisory?.kind === 'ground-inserters') continue;
        // While blocking questions or import blockers hold back rows, only setpoint problems count (as in `buildStateOf`)
        if (issue.blocks_generation && incomplete_rows && !dest?.kind.startsWith('target-')) continue;
        const resolved = issue.target === null ? null : entityOfTarget(issue.target, entities, validation_issues);
        const entry: IssueItem = {
            key: `validation:${issue.id}`,
            text: issue.text,
            severity: issue.severity,
            blocks: issue.blocks_generation,
            target: resolved !== null ? { kind: 'layout-entity', entity_number: resolved.entity_number } : dest,
            entity_number: resolved?.entity_number ?? null,
            mentions: all_mentions,
        };
        if (issue.blocks_generation) addProblem(entry);
        else notes_and_warnings.push(entry);
    }

    const ground_notes = groundPickupNotesOf(facts.notes, entityOf);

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

    const row_by_number = new Map((facts.note_context?.entities ?? []).map(entry => [entry.entity_number, entry.row]));
    const lane_ends_shown = new Set<string>();
    for (const [index, note] of facts.notes.entries()) {
        if (note.code === GROUPED_NOTE || note.code === 'circuit:removed' || NO_RECIPE_CODES.has(note.code) || GROUND_CODES[note.code] !== undefined) continue;
        const entity = note.entity_number === 0 ? null : entityOf(note.entity_number);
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

    return { problems, ground_notes, unused_notes, notes_and_warnings };
}
