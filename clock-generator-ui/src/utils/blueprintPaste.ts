import { containerSupplyMessage, isItemQuality, itemLabel as defaultItemLabel, type ItemRef, entityLabel, laneStack } from "clock-generator/light";
import type { ImportBuild, ImportCutLane, ImportEntity, ImportNote, ImportProblem, ImportQuestion, ImportSpeed, NoteCode, OutputEndAnswer, ResearchBonuses } from 'clock-generator/browser';
import { beltLaneLabel, chestLabel, entityLabelIn, nameInSentence, sentenceStart } from './entityLabel';
import { asksCopyOffset, copyOffsetShown } from './copyOffset';
import { FLOW_DIRECTIONS } from './laneFacts';
import { formatNumberText } from './numberText';
import { inserterHand } from './researchProfiles';
import type { PastePrompt } from './wayIn';
import type { ImportList } from 'clock-generator/light';
import type { GroundInserterNote } from './configForm/formData';
import type { PastedBlueprint } from '../worker/types';

/**
 * The words of the blueprint paste: its prompts, its questions, the notes on what the import read and what it did not,
 * and the steps that copy a blueprint in the game. In one place, so the copy changes together. An entity is named by its
 * row in the build and its icon, never by where it stands.
 */

export function groundInsertersHeading(rows: readonly GroundInserterNote[]): string {
    if (rows.every(row => row.end === 'drop')) return 'Inserters dropping onto the ground were left out';
    if (rows.every(row => row.end === 'pickup')) return 'Inserters picking up from the ground were left out';
    return 'Inserters dropping onto and picking up from the ground were left out';
}

export const groundInserterName = (row: GroundInserterNote, itemLabel: (id: string) => string) => `${itemLabel(row.name)} ${row.entity_number}`;
export const connectedName = ({ list, id }: NonNullable<GroundInserterNote['connected']>) => entityLabel(LIST_KINDS[list], id);

export function groundInserterLine(row: GroundInserterNote, itemLabel: (id: string) => string): string {
    const action = {
        drop: 'drops onto the ground',
        pickup: 'picks up from the ground',
        both: 'picks up from and drops onto the ground',
    }[row.end];
    const via = row.connected === undefined ? '' : ` (${row.end === 'drop' ? 'from' : 'into'} ${connectedName(row.connected)})`;
    return `${groundInserterName(row, itemLabel)}${via}: ${action}.`;
}

export function groundInsertersGuidance(rows: readonly Pick<GroundInserterNote, 'chained'>[]): string {
    return rows.some(row => row.chained)
        ? 'Dropping items onto the ground between inserters is not supported. Place a chest, belt or machine between them, or clock the remaining build without them.'
        : 'Dropping onto the ground or picking up from the ground is not supported. Place a chest, belt or machine on that tile, or clock the remaining build without these inserters.';
}

/** A text whose first character that is not a space opens JSON: an export of the Sidecar mod or a build file. Anything else is read as a blueprint. */
export function isJsonText(text: string): boolean {
    const first = text.trimStart().charAt(0);
    return first === '{' || first === '[';
}

/** What the Paste from Factorio dialog says when the text gives no build, one line per reason */
export const BLUEPRINT_PROMPTS: Record<ImportProblem, PastePrompt> = {
    'not-a-blueprint': {
        severity: 'warning',
        text: 'Your clipboard does not hold a blueprint. Copy a blueprint of your build in Factorio as below, then paste it again.',
    },
    book: {
        severity: 'warning',
        text: 'That is a blueprint book. Open it in Factorio, copy one blueprint of it, and paste that one.',
    },
    planner: {
        severity: 'warning',
        text: 'That is a planner, not a blueprint. Copy a blueprint of your build in Factorio, then paste it again.',
    },
    'no-entities': {
        severity: 'warning',
        text: 'That blueprint is empty. Make a blueprint of one complete copy of your build, or of all its copies, then paste it again.',
    },
    'game-version': {
        severity: 'warning',
        text: 'That blueprint is from a game before Factorio 2.0. This site reads blueprints of Factorio 2.0 and later.',
    },
    labs: {
        severity: 'error',
        text: 'Labs are not supported yet. This build cannot be clocked.',
    },
    'silo-belt-filter-quality-mismatch': {
        severity: 'error',
        text: "This inserter's filter quality does not match the item on its belt.",
    },
};

/** The blueprint was read, but the site could not use what it gave; never the engine's own words */
export const BLUEPRINT_FAILED_PROMPT: PastePrompt = {
    severity: 'error',
    text: 'The site could not read this blueprint. Copy it again from Factorio. If it keeps happening, report it with the blueprint.',
};

/** How to copy a blueprint in the game, for the Paste from Factorio dialog */
export const BLUEPRINT_COPY_STEPS = [
    'In Factorio, make a blueprint of your build: one complete copy, or all its copies with their beacons.',
    'Open the blueprint and click Export to string. The game copies it as text.',
] as const;

/** The dialog's words for the blueprint way in */
export const BLUEPRINT_WAY_IN = {
    lead: 'Copy a blueprint of your build:',
} as const;

// ---- the questions

/** The question's words, with the name of what it is about; a rate question names its item by `itemLabel`, and says "items" while the lane's item is asked */
export function questionText(question: ImportQuestion, itemLabel: (item: ItemRef) => string = defaultItemLabel): string {
    switch (question.kind) {
        case 'drill-ore': return `${question.subject.label} mines`;
        case 'lane-item': return `${question.subject.label}, lane ${question.subject.lane} holds`;
        case 'lane-export': return `How many ${question.subject.item ? itemLabel(question.subject.item) : 'items'} a second leave ${question.subject.label}, lane ${question.subject.lane}?`;
        case 'lane-sharing': return `${question.subject.label}: do all copies use this belt?`;
        case 'output-end': return `${question.subject.label}: does its underground entrance continue past the blueprint?`;
    }
}

/** The two answers of a sharing question */
export const SHARING_ANSWER_TEXT: Record<'shared' | 'per_copy', string> = {
    shared: 'Yes, one belt for all copies',
    per_copy: 'No, each copy has its own',
};

/** The two answers of an output-end question (unpaired underground entrance at the edge of an output line) */
export const OUTPUT_END_ANSWER_TEXT: Record<OutputEndAnswer, string> = {
    drain: 'Drains (the belt goes on past the blueprint)',
    shut: 'Stops here (shut)',
};

export const ANOTHER_ITEM = 'Another item';
export const PICK_AN_ITEM = 'Pick an item';
/** The answer that a lane is empty */
export const NOTHING = 'Nothing';

export function outsideFeedText(question: ImportQuestion): string | undefined {
    if (question.kind !== 'lane-item' || question.reason !== 'outside-feed') return undefined;
    return `Items can enter ${question.subject.label}, lane ${question.subject.lane}, from outside the blueprint. Pick the item it carries, or ${NOTHING}.`;
}
export const FOUND_IN_BLUEPRINT = 'Found in the blueprint';
export const POSSIBLE_ITEMS = 'Possible items';
export const SUGGESTED_FUEL = 'Suggested fuel';

type LaneFeedConflict = NonNullable<ImportQuestion['feed_conflict']>;

export const laneFeedName = ({ source, entity_number }: LaneFeedConflict) => `${{ inserter: 'Inserter', loader: 'Loader', belt: 'Belt entity' }[source]} ${entity_number}`;

export function laneFeedConflictText(conflict: LaneFeedConflict, itemLabel: (item: ItemRef) => string): string {
    if (conflict.both_reach !== undefined) {
        const [one, other] = conflict.both_reach;
        return `${sentenceStart(itemLabel(one))} and ${nameInSentence(itemLabel(other))} both reach this lane, and the site can read only one item on it. Put each item on its own lane.`;
    }
    return `${laneFeedName(conflict)} brings ${itemLabel(conflict.item)} to this lane. The selected item conflicts with that feed.`;
}

// ---- what was read

/** "Read: 9 machines, 21 inserters, 5 belts, 50 beacons." The kinds as the import counts them; belts by line */
const READ_NAMES: Record<string, [string, string]> = {
    machine: ['machine', 'machines'],
    'rocket-silo': ['rocket silo', 'rocket silos'],
    drill: ['mining drill', 'mining drills'],
    inserter: ['inserter', 'inserters'],
    belt: ['belt', 'belts'],
    chest: ['chest', 'chests'],
    vehicle: ['car or wagon', 'cars and wagons'],
    beacon: ['beacon', 'beacons'],
};

const counted = (count: number, [one, many]: [string, string]) => `${count} ${count === 1 ? one : many}`;

export function readText(read: readonly { name: string; count: number }[]): string {
    return read.length === 0 ? 'Read: nothing.' : `Read: ${read.map(row => counted(row.count, READ_NAMES[row.name] ?? [row.name, row.name])).join(', ')}.`;
}

/** The notes of an entity the import leaves out that the line of what is not read names, with the reason it gives */
const NOT_READ_REASONS: Partial<Record<NoteCode, string>> = {
    'chest:untouched': 'no inserter takes from it or drops into it',
    'circuit:wired-recipe': 'a circuit wire sets its recipe',
    // a crafting machine that gets no row: it is not clocked, and its box says why
    'ids-problem:no-machine-data': 'the site has no data for it',
    'recycler:no-target': 'its results go into nothing the site reads',
    'recycler:two-targets': 'its results go where two entities are',
    'recycler:no-data': 'the site has no data for where its results go',
    'furnace:no-product': 'what it makes is not known',
    'machine:no-recipe': 'it has no recipe',
    'ids:crusher': 'the site makes no clock for it',
    'machine:no-clock': 'the site makes no clock for it',
};

/** The entries accepted by the import, indexed by blueprint number. */
export function entitiesByNumber<T extends Pick<ImportEntity, 'entity_number'>>(entities: readonly T[]): Map<number, T> {
    return new Map(entities.map(entity => [entity.entity_number, entity]));
}

/**
 * The entities left out with a reason of `NOT_READ_REASONS`, counted by name and reason, sorted by name. An entity with a row
 * of the lists is read, so a note of it is not a reason here (a recycler with a recipe can have a recycler note)
 */
export function leftOutRows(notes: readonly Pick<ImportNote, 'code' | 'entity_number'>[], entities: readonly Pick<ImportEntity, 'entity_number' | 'name' | 'row'>[]): { name: string; count: number; reason: string }[] {
    const entity_of = entitiesByNumber(entities);
    const counts = new Map<string, { name: string; count: number; reason: string }>();
    for (const note of notes) {
        const reason = NOT_READ_REASONS[note.code];
        const entity = entity_of.get(note.entity_number);
        if (reason === undefined || entity === undefined || entity.row !== undefined) continue;
        const name = entity.name;
        const row = counts.get(`${name}\n${reason}`) ?? { name, count: 0, reason };
        counts.set(`${name}\n${reason}`, { ...row, count: row.count + 1 });
    }
    return [...counts.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));
}

/**
 * "Not read: 14 × Constant combinator, 2 × Infinity chest (no inserter takes from it or drops into it)." With the game's
 * names: what the import does not read, then what it leaves out with a reason (`leftOutRows`); null when all was read
 */
export function notReadText(ignored: readonly { name: string; count: number }[], nameOf: (id: string) => string, left_out: readonly { name: string; count: number; reason: string }[] = []): string | null {
    const rows = [...ignored.map(row => `${row.count} × ${nameOf(row.name)}`), ...left_out.map(row => `${row.count} × ${nameOf(row.name)} (${row.reason})`)];
    return rows.length === 0 ? null : `Not read: ${rows.join(', ')}.`;
}

// ---- the research numbers

/** "mining +79990 %, stack inserter 16, bulk inserter 12, inserter 4, belt stacks 4" */
export function numbersUsedText(bonuses: ResearchBonuses): string {
    const recipes = Object.keys(bonuses.recipes).length;
    return [
        `mining +${formatNumberText(bonuses.mining_drill_productivity_bonus)} %`,
        `stack inserter ${inserterHand('stack-inserter', bonuses)}`,
        `bulk inserter ${inserterHand('bulk-inserter', bonuses)}`,
        `inserter ${inserterHand('inserter', bonuses)}`,
        `belt stacks ${laneStack(bonuses)}`,
        ...(recipes > 0 ? [`${recipes} ${recipes === 1 ? 'recipe' : 'recipes'} with research productivity`] : []),
    ].join(', ');
}

// ---- the entities and their values

const LIST_KINDS = { machines: 'machine', drills: 'drill', inserters: 'inserter', belts: 'belt', chests: 'chest' } as const;

/** What the dialog names an entity by: its row in the build ("Inserter 7", "Rocket silo 1", "Car 1"), else its game name; "The build" for none */
export function entityName(entity: ImportEntity | undefined, nameOf: (id: string) => string): string {
    if (entity === undefined) return 'The build';
    if (entity.row === undefined) return nameOf(entity.name);
    const { list, id } = entity.row;
    return list === 'chests' ? chestLabel({ id, type: entity.name }) : entityLabel(LIST_KINDS[list], id);
}

/** "speed 199.75 (8 beacons, 4 modules)" */
export function speedText(speed: number, row: ImportSpeed | undefined, field: 'speed' | 'speed bonus' = 'speed'): string {
    const parts = row ? ` (${counted(row.beacons, ['beacon', 'beacons'])}, ${counted(row.modules, ['module', 'modules'])})` : '';
    return `${field} ${formatNumberText(speed)}${parts}`;
}

/** "productivity 300 % = base 50 + modules 0 + research 250, at most 300" */
export function productivityText(productivity: number, row: ImportSpeed | undefined): string {
    const total = `productivity ${formatNumberText(productivity)} %`;
    if (!row) return total;
    const { base, modules, research, cap } = row.productivity;
    const parts = `base ${formatNumberText(base)} + modules ${formatNumberText(modules)} + research ${formatNumberText(research)}`;
    return `${total} = ${parts}${cap === null ? '' : `, at most ${formatNumberText(cap)}`}`;
}

// ---- the notes

export const PLEASE_CHECK = 'please check';
export const NOTES_HEADING = 'Notes';
/** The one sentence of the note `circuit:removed`: said once, never repeated per entity */
const CIRCUITS_REMOVED = 'Circuit wires and combinators were removed. The clock generator builds its own clock circuit.';

/** One sentence when the build had circuit wires or combinators removed; null when none were removed. */
export function circuitsRemovedText(facts: { readonly notes: readonly Pick<ImportNote, 'code'>[] }): string | null {
    return facts.notes.some(note => note.code === 'circuit:removed') ? CIRCUITS_REMOVED : null;
}

/** One line leading to Supply rate in a belt's Lanes tab for a lane entering a chosen section from outside. */
export function sectionEdgeSupplyText(lane: Pick<ImportCutLane, 'place' | 'lane' | 'capacity'>): string {
    return `${beltLaneLabel(lane.place, lane.lane)} enters this section from outside, so the clock assumes its full capacity (${formatNumberText(lane.capacity)}/s). Set Supply rate in its Lanes tab if less arrives.`;
}

type SharedLane = NonNullable<ImportBuild['shared_lanes']>[number];

/** The warning at the top of the dialog on a lane that carries more than the item it is imported with */
export function sharedLaneText({ place, lane, item, others }: SharedLane, itemLabel: (item: ItemRef) => string): string {
    const nameOf = (it: ItemRef) => nameInSentence(itemLabel(it));
    return `${beltLaneLabel(place, lane)} also carries ${listed(others.map(nameOf))}. The clock counts only ${nameOf(item)}, so the lane has less room than it assumes.`;
}

const listed = (names: readonly string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);

/** The lanes imported with stack size 1 under a research that gives stacks: one sentence for lanes of one belt with the same feeders */
export function singleItemLaneTexts(lanes: NonNullable<ImportBuild['single_item_lanes']>, bonuses: ResearchBonuses, itemLabel: (id: string) => string): { line: number; place: number; text: string }[] {
    if (laneStack(bonuses) === 1) return [];
    const namesOf = (feeders: readonly string[]) => listed(feeders.map(id => nameInSentence(itemLabel(id))));
    const twin = (row: typeof lanes[number], lane: 1 | 2) => lanes.some(other => other.line === row.line && other.lane === lane && namesOf(other.feeders) === namesOf(row.feeders));
    return lanes.filter(row => !(row.lane === 2 && twin(row, 1))).map(row => ({
        line: row.line, place: row.place,
        text: `${entityLabel('belt', row.place)} gets stack size 1 on ${row.lane === 1 && twin(row, 2) ? 'both lanes' : `lane ${row.lane}`}: what feeds it places single items (${namesOf(row.feeders)}).`,
    }));
}
export const otherLanesText = (bonuses: ResearchBonuses) => `Every other lane gets stack size ${laneStack(bonuses)}, assumed from the research profile.`;
export const assumedStacksText = (bonuses: ResearchBonuses) => laneStack(bonuses) === 1 ? null
    : `The import assumes stack size ${laneStack(bonuses)} on belts, except on a lane that only single items reach.`;

export const circuitFilterLabel = (number: number) => `${entityLabel('inserter', number)} filters`;
export const circuitFilterCheck = (number: number) =>
    `${entityLabel('inserter', number)} gets its filters from the circuit network. Check its filters and change them if needed.`;

/** What a value rests on, for notes about a default the blueprint cannot show */
const FIELD_WORDS: Record<string, string> = {
    'inserter-ends': 'what its arm takes from and drops into',
    pickup: 'its pickup on the belt',
    'drop-line': 'the belt lane it drops onto',
    'belt-direction': 'the way the belt runs where it drops',
    'side-load-tiles': 'the belt tiles before a side load',
    'belt-type': 'its belt type',
    'lane-end': 'what is at the end of its lane',
    'flow-direction': 'the way its items flow',
    sharing: 'whether the copies share it',
    'copy-offset': 'the step from one copy to the next',
    'lane-item': 'what the lane holds',
    'front-end-supply': 'Front-end supply',
};

const NOTE_WORDS: Record<Exclude<NoteCode, `unread:${string}` | `default:${string}` | 'drop:side-loaded' | 'drop:output-line-fallback' | 'circuit:removed' | 'inserter:hand-capped'>, string> = {
    'world:unknown-name': 'not read: the site has no data for it.',
    'world:bad-entity': 'not read: the blueprint gives it no place or direction the site can use.',
    'world:duplicate-number': 'not read: another entity of the blueprint has its number.',
    'world:no-size': 'not read: the site has no size for it.',
    'world:bad-direction': 'not read: its direction is not one the game uses.',
    'world:bad-type': 'not read: it is of a kind the site cannot place.',
    'world:no-reach': 'the site has no reach for this underground belt, so its other end is not found.',
    'world:off-grid': 'it is not on the tile grid. The site puts it on the nearest tiles.',
    'world:overlap': 'it stands on the tiles of another entity.',
    'geometry:no-vectors': 'the site has no data for where its arm takes and drops.',
    'geometry:bad-direction': 'its direction is not one the site can turn.',
    'geometry:no-box': 'the site has no size for it.',
    'geometry:folded-lane-tie': 'its belt folds back past another pickup at the same place on the row. The clock checks it as one straight row.',
    'geometry:bad-orientation': 'its direction on the rails is not one the site reads.',
    'flows:mirrored-recycler': 'a mirrored recycler: where each result goes is not checked in the game yet.',
    'flows:infinity-loader': 'a loader at an infinity chest: what it carries is not checked in the game yet.',
    'flows:drop-lane-outside-pin': 'a drop on a curve or an underground end: its lane is not checked in the game yet.',
    'circuit:recipe': 'it is set to take its recipe from a circuit, and no wire reaches it. The site uses the recipe the blueprint holds.',
    'circuit:wired-recipe': 'not read: a circuit wire sets its recipe, so the site cannot tell what it makes.',
    'circuit:filters': 'a circuit sets its filters. The site uses the filters the blueprint holds.',
    'drill:no-target': 'left out: it drops into nothing the site reads.',
    'drill:two-targets': 'left out: it drops where two entities stand.',
    'drill:onto-belt': 'left out: it drops onto a belt in a way that the site does not take. The site takes a big mining drill that faces north and drops onto a turbo belt running east, four tiles before its dead end, with one inserter south of the last tile.',
    'drill:belt-several-drills': 'left out: more than one mining drill or recycler drops onto its belt. The site takes a belt with one drill.',
    'drill:belt-other-supply': 'left out: something else feeds its belt, or may feed it. The site takes a belt that only the drill supplies.',
    'drill:belt-bonus': 'left out: it drops onto a belt and has a mining speed or productivity bonus from modules, beacons or research. The site takes such a drill only without these two bonuses.',
    'drill:belt-stack': 'left out: it drops onto a belt, and the research does not give belt stacks of 4.',
    'drill:belt-copies': 'left out: it drops onto a belt, which the site takes only in a build of one copy.',
    'drill:belt-ore': 'left out: it drops onto a belt, which the site takes only from a drill that mines stone.',
    'drill:no-ore-item': 'left out: its ore gives no item.',
    'drill:no-data': 'left out: the site has no data for it.',
    'recycler:no-target': 'its results go into nothing the site reads.',
    'recycler:two-targets': 'its results go where two entities stand.',
    'recycler:no-data': 'the site has no data for where its results go.',
    'furnace:no-product': 'what it makes is not read from what reaches it or from where its output goes.',
    'machine:no-recipe': 'not clocked: it has no recipe.',
    'machine:no-clock': 'not clocked: the site makes no clock for this machine.',
    'speeds:beacon-mix': 'beacons of different kinds reach it: its speed is not checked in the game yet.',
    'speeds:quality': 'a quality between normal and legendary: its value is not checked in the game yet.',
    'speeds:effect-limit': 'its effects reach a limit of the game: the value is not checked in the game yet.',
    'speeds:receiver-flags': 'its data says it takes no effect from modules or beacons: the value is not checked in the game yet.',
    'speeds:allowed-effects': 'a module gives an effect it does not take: the value is not checked in the game yet.',
    'speeds:module-request': 'the blueprint asks for modules it cannot hold as written.',
    'speeds:consumption-not-read': 'its energy use is not read from the game.',
    'speeds:quality-modules': 'has quality modules. Their slower speed counts, but products of better quality are not modelled.',
    'speeds-problem:not-placed': 'its speed is not worked out: it is not placed.',
    'speeds-problem:no-data': 'its speed is not worked out: the site has no data for it.',
    'speeds-problem:beacon-not-square': 'a beacon that is not square: what it reaches is not worked out.',
    'speeds-problem:unknown-quality': 'its quality is not one the site knows.',
    'ids:crusher': 'a crusher: left out, as the site makes no clock for it.',
    'ids:splitter-drop': 'it drops onto a splitter: the site reads the drop as onto a belt.',
    'ids:splitter-or-loader-lane': 'a lane through a splitter or a loader: the site reads it as one belt lane.',
    'inserter-left-out:pickup': 'left out: it takes from nothing the site reads.',
    'inserter-left-out:drop': 'left out: it drops into nothing the site reads.',
    'inserter-left-out:unused-supply': 'left out because its items reach nothing in the selected section.',
    'inserter-left-out:splitter-supply': 'left out because the clock generator cannot follow its items through the splitter.',
    'inserter-left-out:ground-drop': 'left out: it drops onto the ground. Dropping onto the ground is not supported.',
    'inserter-left-out:ground-pickup': 'left out: it picks up from the ground. Picking up from the ground is not supported.',
    'inserter-left-out:ground-both': 'left out: it picks up from and drops onto the ground. Items on the ground are not supported.',
    'inserter-left-out:throttle': 'left out: it takes from a belt into an infinity chest that removes every item. The site asks how many items a second leave that lane, and makes the lane an export at that rate.',
    'drill-left-out:no-ore': 'left out: its ore is not known.',
    'drill-left-out:target-has-no-id': 'left out: what it drops into is left out.',
    'ids-problem:bad-input': 'the site could not give it a number.',
    'ids-problem:bad-entry': 'the site could not give it a number.',
    'ids-problem:no-machine-data': 'the site has no data for this machine.',
    'pickup:bend': 'this belt bend pickup is not supported.',
    'pickup:splitter': 'it picks up from a splitter, which the clock generator does not take.',
    'pickup:unsupported': 'its pickup is of a kind the clock generator does not take.',
    'pickup:inline': 'it picks up in line with the belt, but not in front of the end of the belt. The clock generator does not take this pickup.',
    'pickup:side-loaded': 'another belt side-loads onto its pickup tile, which the clock generator does not take.',
    'filter-no-item:filters': 'a filter with no item is left out.',
    'filter-no-item:inventory': 'a slot filter with no item is left out.',
    'filter-inexact-quality:inventory': 'a slot filter without an exact quality is left out.',
    'filter-no-item:splitter': 'a filter with no item is left out.',
    'chest:no-slots': 'left out, with the inserters at it: its limit leaves it no slot.',
    'chest:throttle': 'left out: it removes every item, and only inserters the site leaves out drop into it.',
    'chest:untouched': 'left out: no inserter takes from it or drops into it.',
    'chest:requester-stock': 'its requested items are treated as available.',
    'chest:item-unknown': 'left out: the site does not know the one item it holds.',
    'chest:linked': 'left out: the site does not read a linked chest.',
    'chest:line-end': 'left out: an output belt line ends in it.',
    'belt-left-out:no-value': 'left out: nothing the site reads moves on it.',
    'belt-left-out:no-item': 'left out: the site reads no item on it.',
    'inserter:spoiled-first': 'it takes spoiled items first. The clock does not model spoiling.',
    'inserter:fresh-first': 'it takes fresh items first. The clock does not model spoiling.',
};

/** Why the import gave an entity no row, by its own notes: "Left out: it takes from nothing the site reads." */
export const leftOutReasons = (notes: readonly Pick<ImportNote, 'code' | 'reason'>[]): string[] =>
    [...new Set(notes.flatMap(({ code, reason }) => reason ?? (NOTE_WORDS as Partial<Record<NoteCode, string>>)[code] ?? []))].map(text => text.charAt(0).toUpperCase() + text.slice(1));

/** The category row of the dialog whose read parts a note leaves out of the lists: each read part it leaves out has one such note */
const LEFT_OUT_CATEGORY: Partial<Record<NoteCode, ImportList>> = {
    'inserter-left-out:ground-drop': 'inserters', 'inserter-left-out:ground-pickup': 'inserters', 'inserter-left-out:ground-both': 'inserters',
    'inserter-left-out:pickup': 'inserters', 'inserter-left-out:drop': 'inserters', 'inserter-left-out:throttle': 'inserters',
    'inserter-left-out:unused-supply': 'inserters', 'inserter-left-out:splitter-supply': 'inserters',
    // an inserter the geometry cannot place has no ends: its note is why it is left out
    'geometry:no-vectors': 'inserters', 'geometry:bad-direction': 'inserters',
    'drill:no-target': 'drills', 'drill:two-targets': 'drills', 'drill:onto-belt': 'drills', 'drill:no-ore-item': 'drills', 'drill:no-data': 'drills',
    'drill:belt-several-drills': 'drills', 'drill:belt-other-supply': 'drills', 'drill:belt-bonus': 'drills',
    'drill:belt-stack': 'drills', 'drill:belt-copies': 'drills', 'drill:belt-ore': 'drills',
    'drill-left-out:no-ore': 'drills', 'drill-left-out:target-has-no-id': 'drills',
    'belt-left-out:no-value': 'belts', 'belt-left-out:no-item': 'belts',
    'chest:no-slots': 'chests', 'chest:throttle': 'chests', 'chest:item-unknown': 'chests', 'chest:linked': 'chests', 'chest:line-end': 'chests',
};

/** The kinds `read` counts for each category row: the chests row lists chests, cars, wagons and rocket silos */
const READ_KINDS_OF: Record<ImportList, readonly string[]> = {
    machines: ['machine'], drills: ['drill'], inserters: ['inserter'], belts: ['belt'], chests: ['chest', 'vehicle', 'rocket-silo'],
};

/**
 * What a category row of a pasted blueprint does not import of what was read, with the reasons, or null where it imports
 * all of it: "2 of the 4 read are not imported: 1 wait for an answer, 1 left out: it drops into nothing the site reads.".
 * Read and the lists are of the import's own answer, so a split or a category left unticked is never counted here.
 */
export function leftOutLine(category: ImportList, pasted: Pick<PastedBlueprint, 'read' | 'notes' | 'entities' | 'layout' | 'questions' | ImportList>): string | null {
    const read = pasted.read.filter(row => READ_KINDS_OF[category].includes(row.name)).reduce((sum, row) => sum + row.count, 0);
    const missing = read - pasted[category].length;
    if (missing <= 0) return null;
    const with_row = new Set(pasted.entities.filter(entity => entity.row !== undefined).map(entity => entity.entity_number));
    const ore_asked = category === 'drills' ? new Set(pasted.questions.flatMap(question =>
        question.kind === 'drill-ore' && !with_row.has(question.subject.entity_number) ? [question.subject.entity_number] : [])) : null;
    // a drill onto a belt also waits for the lanes of its belt
    if (ore_asked !== null) for (const { entity_number, place } of pasted.layout.drills) if (pasted.layout.held_back.drills.some(drill => drill.id === place) && !with_row.has(entity_number)) ore_asked.add(entity_number);
    const held = ore_asked?.size ?? (category === 'belts' || category === 'inserters' ? pasted.layout.held_back[category].length : 0);
    // each left-out part once, by the words of its note, in the order of the notes
    const by_words = new Map<string, Set<number>>();
    for (const note of pasted.notes) {
        if (LEFT_OUT_CATEGORY[note.code] !== category || with_row.has(note.entity_number)) continue;
        if (note.code === 'drill-left-out:no-ore' && ore_asked?.has(note.entity_number)) continue;
        const words = noteText(note).split('. ')[0].replace(/\.$/, '');
        by_words.set(words, (by_words.get(words) ?? new Set()).add(note.entity_number));
    }
    const parts = [...(held > 0 ? [`${held} ${WAIT_FOR_AN_ANSWER}`] : []), ...[...by_words].map(([words, numbers]) => `${numbers.size} ${words}`)];
    return `${missing} of the ${read} read are not imported: ${parts.join(', ')}.`;
}

/** The left-out line's words for the parts an open question holds back */
const WAIT_FOR_AN_ANSWER = 'wait for an answer';

/** The heading of the causes that keep Import off */
export const IMPORT_CAUSES_HEADING = 'This paste cannot be imported yet:';
/** The heading of the clock generator's refusals of the build after import */
export const CLOCK_CAUSES_HEADING = 'After import, the clock generator refuses this build:';
/** What the words of a paste's cause call its entity */
export function pasteCauseName(cause: ImportBuild['paste_causes'][number]): string {
    if (cause.code === 'mixed-quality-lane') return beltLaneLabel(cause.entity_number, cause.lane);
    return entityLabel(cause.code === 'filter-quality' || cause.code === 'filter-comparator' ? 'inserter' : 'machine', cause.entity_number);
}

/** The words of each cause that keeps Import off, but the failed ask's and the geometry problem's, which have their own */
export const IMPORT_CAUSE_WORDS = {
    paste: (cause: ImportBuild['paste_causes'][number], itemLabel: (item: ItemRef | string) => string): string => {
        const name = pasteCauseName(cause);
        switch (cause.code) {
            case 'unknown-recipe':
                return `${name} uses recipe “${cause.recipe}”, which is not in the recipe catalog. Choose a supported recipe for it.`;
            case 'mixed-quality-lane': {
                const items = new Intl.ListFormat('en', { type: 'conjunction' }).format(cause.items.map(itemLabel));
                return `${name} carries ${items}. Put each quality on a separate lane.`;
            }
            case 'filter-quality':
                return `The filter on ${name} names an unknown quality for ${itemLabel(cause.item)}. Choose an exact quality filter.`;
            case 'filter-comparator': {
                const item = isItemQuality(cause.quality) ? { name: cause.item, quality: cause.quality } : cause.item;
                return `The filter on ${name} uses ${cause.comparator} for ${itemLabel(item)}. Choose an exact quality filter.`;
            }
        }
    },
    requester: (blocker: NonNullable<ImportBuild['requester_blockers']>[number], itemLabel: (item: string) => string) => {
        const prefix = `Requester chest ${blocker.entity_number} cannot supply this build because`;
        if (blocker.reason === 'quality') {
            const name = itemLabel(blocker.item);
            const words = name === blocker.item ? name.replaceAll('-', ' ') : nameInSentence(name);
            return `${prefix} it requests ${blocker.quality} ${words}.`;
        }
        const reasons = { circuit: 'a circuit sets its requests', inexact: 'a request does not name one item and quality', incoming: 'items also go into this chest' };
        return `${prefix} ${reasons[blocker.reason]}.`;
    },
    automaticSilo: (name: string) =>
        `${name} is set to "Automatic requests from space platforms", so inserters and mining drills cannot load its cargo. Switch the setting off in Factorio, then copy the blueprint again.`,
    layoutAutomaticSilo: (name: string) =>
        `${name} is set to "Automatic requests from space platforms", so inserters and mining drills cannot load its cargo. Uncheck "Automatic requests from space platforms" in its settings.`,
    unsourcedChest: containerSupplyMessage,
    missingCircuitRecipe: (number: number) =>
        `${entityLabel('machine', number)} gets its recipe from the circuit network. Choose a fixed recipe for the model.`,
    product: 'This blueprint has more than one product. Choose one as the setpoint.',
    sectionProduct: 'This section has more than one product. Choose one as the setpoint.',
    questions: (count: number) => `Answer the ${count} open question${count === 1 ? '' : 's'}.`,
    asking: 'Reading the blueprint again…',
    crossings: 'Select the box under the entity-number warning.',
    nothing: 'Nothing is selected to import.',
} as const;

export const PRODUCT_UNAVAILABLE = {
    route: 'The section cannot keep the product’s route.',
    rate: 'The section has no positive rate for this product.',
} as const;

export interface BlueprintNoteValues {
    copy_offset: PastedBlueprint['copy_offset'];
    belts: readonly Pick<PastedBlueprint['belts'][number], 'id' | 'flow_direction' | 'lanes'>[];
    inserters: readonly {
        id?: number;
        source: Pick<PastedBlueprint['inserters'][number]['source'], 'type' | 'id'>;
        sink: Pick<PastedBlueprint['inserters'][number]['sink'], 'type' | 'id'>;
    }[];
    chests: readonly PastedBlueprint['chests'][number][];
    layout: { lines: readonly PastedBlueprint['layout']['lines'][number][] };
}

type NoteContext = { pasted: BlueprintNoteValues; copies: number; row?: ImportEntity['row']; entity_number?: number };
type NoteWords = Pick<ImportNote, 'code' | 'lane' | 'value' | 'reason'>;

/** The words of a note, after the name of its entity. An empty string leaves the note out of the import list. */
export function noteText(note: NoteWords, context?: NoteContext): string {
    const lane = note.lane === undefined ? '' : ` (lane ${note.lane})`;
    // a drop the output lines hold as a fallback: the import's sentence says what of the lines is not modelled
    if (note.code === 'drop:output-line-fallback') {
        return note.reason === undefined ? 'its drop is not on the output lines.' : `its drop is not on the output lines. ${note.reason}`;
    }
    if (note.code === 'drop:side-loaded') {
        return `it drops onto a ${note.value ?? '?'} tile belt buffer that side-loads onto another belt. Modelled as an ordinary drop: where the other belt is busy, the game has less room than the clock generator assumes.`;
    }
    if (note.code === 'inserter:hand-capped') {
        return `it gets stack size ${note.value ?? '?'}, the most the research profile allows. The blueprint sets a higher one.`;
    }
    if (note.code === 'circuit:removed') return '';
    if (note.code.startsWith('unread:')) return context === undefined ? '' : unreadNoteText(note, context);
    if (note.code === 'default:front-end-supply') {
        return `the blueprint does not show if its belt stays full. The site chose “Full and kept fed” for ${FIELD_WORDS['front-end-supply']}. Check it in the Layout view.`;
    }
    if (note.code.startsWith('default:')) {
        const field = note.code.slice('default:'.length);
        return `${FIELD_WORDS[field] ?? field}${lane}: the blueprint cannot show it, so the site took the usual value.`;
    }
    const base = note.reason ?? NOTE_WORDS[note.code as keyof typeof NOTE_WORDS];
    return `${base}${lane === '' ? '' : ` Lane ${note.lane}.`}`;
}

function unreadNoteText(note: NoteWords, { pasted, copies, row, entity_number }: NoteContext): string {
    switch (note.code) {
        case 'unread:copy-offset': {
            const offset = pasted.copy_offset;
            if (offset === null || !asksCopyOffset({ copies })) return '';
            const shown = copyOffsetShown(offset);
            const spacing = shown === 'diagonal'
                ? `${counted(Math.abs(offset.x), ['tile', 'tiles'])} ${offset.x < 0 ? 'west' : 'east'} and ${counted(Math.abs(offset.y), ['tile', 'tiles'])} ${offset.y < 0 ? 'north' : 'south'}`
                : `${shown.tiles} ${shown.tiles === 1 ? 'tile' : 'tiles'} ${shown.side}`;
            return `the next copy stands ${spacing}. Check Next copy stands in Configure.`;
        }
        case 'unread:inserter-ends': {
            const inserter = row?.list === 'inserters' ? pasted.inserters.find(inserter => inserter.id === row.id) : undefined;
            if (inserter === undefined) return '';
            const name = ({ type, id }: Pick<typeof inserter.source, 'type' | 'id'>) => entityLabelIn(pasted.chests, type, id);
            const drop = inserter.sink.type === 'belt' ? 'onto' : 'into';
            return `takes from ${name(inserter.source)} and drops ${drop} ${name(inserter.sink)}. Check Source and Destination in the Layout view.`;
        }
        case 'unread:flow-direction':
        case 'unread:lane-end':
        case 'unread:sharing': {
            const belt = row?.list === 'belts' ? pasted.belts.find(belt => belt.id === row.id) : undefined;
            if (belt === undefined) return '';
            if (note.code === 'unread:flow-direction') {
                const direction = FLOW_DIRECTIONS.find(direction => direction.value === belt.flow_direction);
                return direction === undefined ? '' : `items flow ${direction.label.toLowerCase()}. Check Flow direction in the Layout view.`;
            }
            // Notes use the physical lane number. The editor numbers the lanes kept on the imported belt.
            const line = pasted.layout.lines.find(line => line.first === entity_number && line.belt === belt.id);
            if (note.code === 'unread:lane-end' && line?.lane_lines === null && belt.lanes.some(lane => lane.lane_end?.kind === 'unknown')) {
                return 'the lane end is unknown. Set Lane end in the Layout view.';
            }
            const index = note.lane === undefined ? -1 : line?.lane_lines?.indexOf(note.lane) ?? -1;
            const lane = belt.lanes[index];
            if (lane === undefined) return '';
            const number = index + 1;
            if (note.code === 'unread:sharing') {
                if (!asksCopyOffset({ copies }) || lane.sharing === undefined) return '';
                const sharing = lane.sharing === 'per_copy' ? `each copy has its own lane ${number}` : `the copies share lane ${number}`;
                return `${sharing}. Check Sharing in the Layout view.`;
            }
            const end = lane.lane_end?.kind;
            if (end === undefined || ('consumption_per_second' in lane && lane.consumption_per_second !== undefined)) return '';
            if (end === 'unknown') return `the end of lane ${number} is unknown. Set Lane end in the Layout view.`;
            return `lane ${number} has ${end === 'dead_end' ? 'a dead end' : 'an infinite end'}. Check Lane end in the Layout view.`;
        }
        default:
            // The pickup and side-load notes have their own messages. The drop-line detail has no editor.
            // Belt type and direction at a drop come directly from the blueprint.
            return '';
    }
}

export function duplicateNoteText(number: number, duplicate: NonNullable<ImportNote['duplicate']>, nameOf: (id: string) => string) {
    const entries = [duplicate.kept, ...duplicate.dropped];
    const label = (entry: typeof duplicate.kept) => {
        const { x, y } = entry.position;
        const tied = entries.some(other => other !== entry && other.name === entry.name && other.position.x === x && other.position.y === y);
        return `${nameOf(entry.name)} at (${x}, ${y})${tied ? ` (entry ${entry.order})` : ''}`;
    };
    return {
        summary: `Entity number ${number} is used more than once. The paste kept ${label(duplicate.kept)}.`,
        dropped: duplicate.dropped.map(entry => `${label(entry)} was left out.`),
    };
}

/**
 * The words of the box of a machine that is not clocked: "not clocked: " and its note's words, with a "not read: " in front
 * of them taken off
 */
export function notClockedText(code: NoteCode): string {
    const words = noteText({ code });
    return words.startsWith('not clocked') ? words : `not clocked: ${words.replace(/^not read: /, '')}`;
}

/** The words of a mining drill that the import leaves out: its note's, and for one that drops onto a belt what its lane is taken for */
export function leftOutDrillText(code: NoteCode, reason?: string): string {
    const words = noteText({ code, ...(reason !== undefined && { reason }) });
    return code === 'drill:onto-belt' || code.startsWith('drill:belt-') ? `${words} The site assumes this belt lane is full unless you set its supply rate.` : words;
}

/** The notes the dialog groups in one line: the entities the site has no data for */
export const GROUPED_NOTE: NoteCode = 'world:unknown-name';
