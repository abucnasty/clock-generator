import type { ItemRef } from "clock-generator/light";
import type { MachinePrototypeIssue, UncalibratedBeltPickup } from 'clock-generator/browser';
import { OUTPUT_LINE_ADVISORY_COPY, UNMAPPED_SIDE_LOAD_TITLE, outputDropName, type OutputLineAdvisoryGroup, type OutputLineFallbackFact, type SideLoadedDrop, entityLabel } from 'clock-generator/light';
import { groundInsertersHeading } from './blueprintPaste';
import { CHEST_TYPE_LABELS, type GroundInserterNote } from './configForm/formData';
import { nameInSentence, sentenceStart } from './entityLabel';
import type { SharedDrillSlots } from './sharedDrillSlots';
import type { SharedItemSlots } from './sharedItemSlots';
import type { SharedItem, SharedSlots } from './sharedSlots';

/**
 * The advisories of the Build check, as the engine gives each kind: its data (the inserters and numbers), or its words with
 * the inserters or machines they are about. The site words each one: a line that says what it is and which entities, and
 * a window with the rest. Nothing on the line is said again in the window.
 */

export type Advisory =
    | { kind: 'ground-inserters'; inserters: readonly GroundInserterNote[] }
    | { kind: 'side-loaded-drop'; drops: readonly SideLoadedDrop[] }
    | { kind: 'output-line-fallback' | 'output-line-blocked'; groups: readonly OutputLineAdvisoryGroup[] }
    | { kind: 'splitter-route-unchecked'; text: string }
    | { kind: 'shared-drill-slots'; shared: SharedDrillSlots }
    | { kind: 'shared-item-slots'; shared: SharedItemSlots }
    | { kind: 'pickup-not-tested'; pickups: readonly UncalibratedBeltPickup[] }
    /** The engine's words, whole: they say what and what to do in one sentence for each lane */
    | { kind: 'lanes-shared-by-copies'; inserters: readonly number[]; text: string }
    | { kind: 'side-overfilled'; inserters: readonly number[]; text: string }
    | { kind: 'lanes-exactly-full'; inserters: readonly number[]; text: string }
    | { kind: 'copy-gap-needed'; text: string }
    /** The engine's words for each machine with one kind of prototype warning */
    | { kind: 'machine-prototype'; problem: MachinePrototypeIssue['kind']; machines: readonly { machine_id: number; message: string }[] };

type SharedNoun = 'ore' | 'item';

/** Every string of the advisories, in one place for the glossary and for review */
export const ADVISORY_COPY = {
    details: 'Details',
    /** What the mark before a line says to a screen reader, by the issue's severity */
    marks: { warning: 'Advisory, does not block generation', info: 'Note, does not block generation' },
    lines: {
        'side-loaded-drop': 'Drops onto a belt that side-loads',
        'output-line-fallback': 'Output belts simulated with less detail',
        'output-line-blocked': OUTPUT_LINE_ADVISORY_COPY['shut-lane'].title,
        'splitter-route-unchecked': 'Clock unchecked across the splitter',
        'shared-drill-slots': 'Two ores share the free slots of one container',
        'shared-item-slots': 'Two items share the free slots of one container',
        'pickup-not-tested': 'Belt pickup not tested',
        'lanes-shared-by-copies': 'Copies drop more than a shared lane carries',
        'side-overfilled': 'Inserters drop more than one side of a belt carries',
        'lanes-exactly-full': 'Lanes exactly full',
        'copy-gap-needed': 'Copies may drop onto the same belt',
        'recipe-not-made': "Machine can't craft its recipe",
        'unknown-prototype': 'Not a crafting machine of the game data',
    },
    chips: { inserters: 'Inserters', machines: 'Machines' },
    labels: { what: 'What', why: 'Why', cost: 'What it can cost', fix: 'What to do' },
    groundInserters: {
        whyChained: 'The clock generator does not model items dropped on the ground between inserters.',
        whyStandalone: 'The clock generator does not model items on the ground.',
        cost: 'The imported build does not include these inserters. Its maximum rate can be lower than in Factorio.',
        fixChained: 'Put a chest, belt or machine between the inserters in Factorio, then paste again.',
        fixStandalone: 'Put a chest, belt or machine on that tile in Factorio, then paste again.',
    },
    sideLoadedDrop: {
        tiles: (tiles: number) => `${tiles} ${tiles === 1 ? 'tile' : 'tiles'}`,
        otherBelt: 'Other belt',
        /** The name of the drawing's box while it scrolls sideways on a narrow window */
        drawingRegion: 'Drawing of the side-load',
        others: 'Other drops',
        /** The drawing's text alternative */
        drawing: (inserters: number[], tiles: number) => `${inserters.length === 1 ? 'Inserter' : 'Inserters'} ${listed(inserters)} `
            + `${inserters.length === 1 ? 'drops' : 'drop'} onto a belt of ${ADVISORY_COPY.sideLoadedDrop.tiles(tiles)} that side-loads onto another belt. `
            + 'Other inserters drop onto the other belt further on.',
        why: 'The simulator counts only the room on the short belt. In the game, the side-load waits for gaps in the other belt.',
        cost: 'The clock may make less in the game than shown here. It is worst when these inserters are switched on at the same time as others that drop onto the other belt.',
        fix: 'Give each drop a belt of its own, or check the clock in the game.',
    },
    outputLineFallback: OUTPUT_LINE_ADVISORY_COPY,
    /** Each part is chosen on its own by what is true of the case (`sharedDrillSlotsRows`) */
    sharedDrillSlots: {
        title_several: 'Several ores share the free slots of one container',
        drops: {
            two: (ores: string[], container: string) => `The mining drill for ${ores[0]} and the mining drill for ${ores[1]} both drop into ${container}.`,
            two_several_drills: (ores: { name: string; drills: number }[], container: string) =>
                `The ${ores.map(({ name, drills }) => `mining ${drills === 1 ? 'drill' : 'drills'} for ${name}`).join(' and the ')} all drop into ${container}.`,
            several: (ores: string[], container: string) => `The mining drills for ${listed(ores)} all drop into ${container}.`,
        },
        shut_out: {
            two: 'When one ore fills all free slots, the other ore has no room, and the machine that needs it stops.',
            two_one_free: 'When one ore fills the free slot, the other ore has no room, and the machine that needs it stops.',
            two_one_filtered: (filtered: string, other: string) => `When ${filtered} fills all free slots, ${other} has no room, and the machine that needs it stops.`,
            two_one_filtered_one_free: (filtered: string, other: string) => `When ${filtered} fills the free slot, ${other} has no room, and the machine that needs it stops.`,
            several: 'When some of the ores fill all free slots, the rest have no room, and the machines that need them stop.',
            several_one_free: 'When one ore fills the free slot, the rest have no room, and the machines that need them stop.',
            several_some_filtered: 'When other ores fill all free slots, an ore without filtered slots has no room, and the machine that needs it stops.',
            several_some_filtered_one_free: 'When another ore fills the free slot, an ore without filtered slots has no room, and the machine that needs it stops.',
        },
    },
    /** Each part is chosen on its own by what is true of the case (`sharedItemSlotsRows`); `room` is the container's free slots */
    sharedItemSlots: {
        title_several: 'Several items share the free slots of one container',
        go_into: (items: string[], container: string) => `${sentenceStart(listed(items))} ${items.length === 2 ? 'both' : 'all'} go into ${container}.`,
        room: (free: number) => free === 1 ? 'the free slot' : 'all free slots',
        shut_out: {
            two: (room: string) => `When one item stops for a while, the other can fill ${room}. The first item then has no room when it comes back,`,
            two_one_filtered: (filtered: string, other: string, room: string) =>
                `When ${other} stops for a while, ${filtered} can fill ${room}. ${sentenceStart(other)} then has no room when it comes back,`,
            several: (room: string) => `When an item without a filtered slot stops for a while, the others can fill ${room}. That item then has no room when it comes back,`,
        },
        no_recovery: 'and the build does not go back to its rate by itself.',
    },
    /** What the advisories about ores and about items share, with the word for what goes into the container (`sharedSlotsWords`) */
    sharedSlots: {
        free: (count: number, noun: SharedNoun) => count === 1 ? `1 of its slots has no filter, so it takes the first ${noun} that reaches it.`
            : `${count} of its slots have no filter, so each slot takes the first ${noun} that reaches it.`,
        only_filtered: (names: string[]) => `Only ${listed(names)} ${names.length === 1 ? 'has' : 'have'} filtered slots.`,
        one_kind: 'A slot holds one kind of item.',
        filter: {
            two: (names: string[], container: string) => `In the game, filter slots of ${container} for ${names[0]} and other slots for ${names[1]}, then import the build again.`,
            one_free: (container: string, noun: SharedNoun) => `In the game, give each ${noun} a filtered slot of its own in ${container}, then import the build again.`,
            two_one_filtered: (other: string, container: string) => `In the game, filter slots of ${container} for ${other} too, then import the build again.`,
            two_one_filtered_one_free: (other: string, container: string) => `In the game, filter the free slot of ${container} for ${other}, then import the build again.`,
            several: (container: string, noun: SharedNoun) => `In the game, filter slots of ${container} for each of these ${noun}s, then import the build again.`,
        },
        other_ways: (noun: SharedNoun) => `You can also set the filters here, under Filtered slots. Or use one container for each ${noun}.`,
    },
    pickupNotTested: {
        why: 'The timing of this belt pickup is not tested in the game.',
        /** For a pickup by another inserter than the legendary stack inserter (the engine's `recorded_hands` marks it) */
        whyOther: 'Belt pickup by another inserter than the legendary stack inserter is compared with the game for one inserter on a full lane. The hands compared are 1 and 4 (bulk inserter: 10 and 12; stack inserter: 4, 15 and 16).',
        cost: 'The clock may not match the game.',
    },
};

/** What the advisories about shared slots say alike: the names in a sentence, and the three rows around the sentences of their own */
function sharedSlotsWords({ chest_id, type, free, one_of_several }: SharedSlots, items: readonly SharedItem[], noun: SharedNoun, itemLabel: (item: ItemRef) => string) {
    const words = ADVISORY_COPY.sharedSlots;
    const nameOf = ({ item }: SharedItem) => nameInSentence(itemLabel(item));
    const names = items.map(nameOf);
    const filtered = items.filter(row => row.has_filtered_slot).map(nameOf);
    const unfiltered = items.filter(row => !row.has_filtered_slot).map(nameOf);
    const kind = CHEST_TYPE_LABELS[type].toLowerCase();
    const container = one_of_several ? `${kind} ${chest_id}` : `the ${kind}`;
    const two_one_filtered = items.length === 2 && filtered.length > 0;
    const filter = two_one_filtered ? (free === 1 ? words.filter.two_one_filtered_one_free : words.filter.two_one_filtered)(unfiltered[0], container)
        : free === 1 ? words.filter.one_free(container, noun)
            : items.length > 2 ? words.filter.several(container, noun) : words.filter.two(names, container);
    const rows = (brought: string, shut_out: string): [string, string][] => [
        [ADVISORY_COPY.labels.what, [brought, words.free(free, noun), ...(filtered.length > 0 ? [words.only_filtered(filtered)] : [])].join(' ')],
        [ADVISORY_COPY.labels.why, `${words.one_kind} ${shut_out}`],
        [ADVISORY_COPY.labels.fix, `${filter} ${words.other_ways(noun)}`],
    ];
    return { names, filtered, unfiltered, container, rows };
}

/** What, why and what to do of an advisory about slots that ores share, with the ores and the container of the build */
export function sharedDrillSlotsRows(shared: SharedDrillSlots, itemLabel: (item: ItemRef) => string): [string, string][] {
    const { ores, free } = shared;
    const { drops, shut_out } = ADVISORY_COPY.sharedDrillSlots;
    const { names, filtered, unfiltered, container, rows } = sharedSlotsWords(shared, ores, 'ore', itemLabel);
    if (ores.length > 2) {
        return rows(drops.several(names, container), filtered.length > 0
            ? free === 1 ? shut_out.several_some_filtered_one_free : shut_out.several_some_filtered
            : free === 1 ? shut_out.several_one_free : shut_out.several);
    }
    return rows(ores.some(ore => ore.drills > 1) ? drops.two_several_drills(ores.map(({ drills }, index) => ({ name: names[index], drills })), container) : drops.two(names, container),
        filtered.length > 0 ? (free === 1 ? shut_out.two_one_filtered_one_free : shut_out.two_one_filtered)(filtered[0], unfiltered[0])
            : free === 1 ? shut_out.two_one_free : shut_out.two);
}

/** What, why and what to do of an advisory about slots that items share, with the items and the container of the build */
export function sharedItemSlotsRows(shared: SharedItemSlots, itemLabel: (item: ItemRef) => string): [string, string][] {
    const words = ADVISORY_COPY.sharedItemSlots;
    const { names, filtered, unfiltered, container, rows } = sharedSlotsWords(shared, shared.items, 'item', itemLabel);
    const room = words.room(shared.free);
    const shut_out = names.length > 2 ? words.shut_out.several(room)
        : filtered.length > 0 ? words.shut_out.two_one_filtered(filtered[0], unfiltered[0], room) : words.shut_out.two(room);
    return rows(words.go_into(names, container), `${shut_out} ${words.no_recovery}`);
}

/** "11", "11 and 12", "11, 12 and 13" */
function listed(ids: readonly (number | string)[]): string {
    return ids.length < 2 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
}

const inOrder = (ids: readonly number[]) => [...new Set(ids)].sort((a, b) => a - b);

/** The line of an advisory: what it is, at a glance */
export function advisoryLine(advisory: Advisory): string {
    if (advisory.kind === 'ground-inserters') return groundInsertersHeading(advisory.inserters);
    if (advisory.kind === 'side-loaded-drop' && advisory.drops.some(drop => drop.unmapped_copies !== undefined)) return UNMAPPED_SIDE_LOAD_TITLE;
    if (advisory.kind === 'shared-drill-slots' && advisory.shared.ores.length > 2) return ADVISORY_COPY.sharedDrillSlots.title_several;
    if (advisory.kind === 'shared-item-slots' && advisory.shared.items.length > 2) return ADVISORY_COPY.sharedItemSlots.title_several;
    return ADVISORY_COPY.lines[advisory.kind === 'machine-prototype' ? advisory.problem : advisory.kind];
}

/** The inserters an advisory is about, each once, in order: its chips */
export function advisoryInserters(advisory: Advisory): number[] {
    switch (advisory.kind) {
        case 'side-loaded-drop': return inOrder(advisory.drops.map(drop => drop.inserter_id));
        case 'pickup-not-tested': return inOrder(advisory.pickups.map(pickup => pickup.inserter_id));
        case 'output-line-fallback':
        case 'output-line-blocked':
            return inOrder(advisory.groups.flatMap(group => group.drops.map(drop => drop.inserter)));
        case 'lanes-shared-by-copies':
        case 'side-overfilled':
        case 'lanes-exactly-full': return inOrder(advisory.inserters);
        default: return [];
    }
}

/** The machines an advisory is about, each once, in order: its chips */
export function advisoryMachines(advisory: Advisory): number[] {
    if (advisory.kind === 'machine-prototype') return inOrder(advisory.machines.map(machine => machine.machine_id));
    if (advisory.kind === 'ground-inserters') {
        return inOrder(advisory.inserters.flatMap(row => row.connected?.list === 'machines' ? [row.connected.id] : []));
    }
    return [];
}

/** The drops of a side-loaded drop advisory grouped by the tiles to the side-load: one drawing for each length */
export function dropsByTiles(drops: readonly SideLoadedDrop[]): { tiles: number; inserters: number[] }[] {
    const groups = new Map<number, number[]>();
    for (const drop of drops) groups.set(drop.tiles, [...(groups.get(drop.tiles) ?? []), drop.inserter_id]);
    return [...groups.entries()].sort(([a], [b]) => a - b).map(([tiles, inserters]) => ({ tiles, inserters: inOrder(inserters) }));
}

/** The inserters' numbers in the drawing, six to a line, so that a long list stays inside it */
export function idLines(ids: readonly number[], per_line = 6): string[] {
    const lines: string[] = [];
    for (let start = 0; start < ids.length; start += per_line) {
        const end = start + per_line;
        lines.push(`${ids.slice(start, end).join(', ')}${end < ids.length ? ',' : ''}`);
    }
    return lines;
}

export function outputDropFact(drop: Pick<OutputLineFallbackFact, 'inserter' | 'copy'>, belt?: number): string {
    const destination = belt === undefined ? '' : ` drops onto ${entityLabel('belt', belt)}`;
    return `${outputDropName(drop)}${destination}.`;
}

const article = (count: number) => /^(8|1[18]$)/.test(String(count)) ? 'an' : 'a';

/** "Inserter 3 picks up iron plate from belt 2 in 2-item belt stacks with a 12-item hand.", as the log says it */
export function pickupFact(pickup: UncalibratedBeltPickup, itemLabel: (item: ItemRef) => string): string {
    const item = nameInSentence(itemLabel(pickup.item));
    const sizes = pickup.lane_stack_sizes;
    const stacks = sizes.length === 0 ? ''
        : ` in ${sizes.slice(0, -1).map(size => `${size}-`).join(', ')}${sizes.length > 1 ? ' and ' : ''}${sizes[sizes.length - 1]}-item belt stacks`;
    const hand = pickup.hand_size === null ? ''
        : ` with ${article(pickup.hand_size)} ${pickup.hand_size}-item hand${pickup.item_stack_size === null ? '' : ` (${item} stacks to ${pickup.item_stack_size})`}`;
    const lane = pickup.lane_supply === undefined ? '' : pickup.lane_supply === 'shared' ? ' on a lane that the copies share' : ' on a lane that is not full';
    return `${entityLabel('inserter', pickup.inserter_id)} picks up ${item} from ${entityLabel('belt', pickup.belt_id).toLowerCase()}${stacks}${hand}${lane}.`;
}

/**
 * Why the belt pickups of an advisory are not tested: the calibration of the legendary stack inserter for its pickups, the
 * game recordings of the other inserters for theirs, both where the advisory holds both
 */
export function pickupNotTestedWhy(pickups: readonly UncalibratedBeltPickup[]): string {
    const words = ADVISORY_COPY.pickupNotTested;
    const other = pickups.filter(pickup => pickup.recorded_hands !== undefined).length;
    return [...(other < pickups.length ? [words.why] : []), ...(other > 0 ? [words.whyOther] : [])].join(' ');
}
