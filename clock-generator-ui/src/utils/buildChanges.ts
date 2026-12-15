import { formatCopies, formatRateText, formatRateValue } from './numberText';
import { itemLabel as defaultItemLabel, sameItem, type ItemRef } from 'clock-generator/light';
import { productKindOf } from './fluids';
import type { Config } from 'clock-generator/browser';
import type { ChestType } from 'clock-generator/light';
import { entityLabelIn, nameInSentence, type LabelKind } from './entityLabel';
import { COUNTS_TEXT, countsLabel, countsOf } from './targetCounts';

/** The same JSON for the same values, whatever order the keys were written in */
function canonical(value: unknown): string {
    return JSON.stringify(value, (_, it: unknown) => it && typeof it === 'object' && !Array.isArray(it)
        ? Object.fromEntries(Object.entries(it as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
        : it);
}

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** One kind of entity: its name for several, and its list in a config */
const KINDS: { kind: LabelKind; many: string; of: (config: Config) => { id?: number }[] }[] = [
    { kind: 'machine', many: 'Machines', of: (config) => config.machines },
    { kind: 'inserter', many: 'Inserters', of: (config) => config.inserters },
    { kind: 'belt', many: 'Belts', of: (config) => config.belts },
    { kind: 'chest', many: 'Chests', of: (config) => config.chests ?? [] },
    { kind: 'drill', many: 'Drills', of: (config) => config.drills?.configs ?? [] },
];

/** The overrides with words of their own; any other is "Advanced Overrides" */
const OWN_OVERRIDES = ['search_for_fewer_wake_ups'];

/** The parts of a config this file names a change in; anything else that changed is "other settings" */
const NAMED_PARTS = ['setpoint', 'machines', 'inserters', 'belts', 'chests', 'drills', 'overrides'];

/** A lane's stated end in the change list's words */
const END_TEXT: Record<string, string> = { dead_end: 'Dead end', infinite: 'Infinite', unknown: 'Unknown' };
const NOT_STATED = 'not stated';

type BeltOfConfig = Config['belts'][number];
const lanesOf = (belt: BeltOfConfig) => belt.lanes;
/** A belt without its lanes' stated ends, for whether anything else of it changed */
const withoutEnds = (belt: BeltOfConfig) => ({ ...belt, lanes: lanesOf(belt).map(({ lane_end: _end, ...lane }) => { void _end; return lane; }) });

/**
 * "Lane end of the iron gear wheel lane (Dead end → Infinite)" for each lane of a belt whose stated end changed, the
 * lane by its item, and by its belt too where the item is on more than one lane; the belts whose only change is lane
 * ends, which are then not named again
 */
function laneEndChanges(generated: BeltOfConfig[], current: BeltOfConfig[], itemLabel: (item: ItemRef) => string): { changes: string[]; beltsWithEndsOnly: Set<number> } {
    const changes: string[] = [];
    const beltsWithEndsOnly = new Set<number>();
    const lanesWithItem = (item: ItemRef) => current.flatMap(lanesOf).filter(lane => sameItem(lane.ingredient, item)).length;
    current.forEach((belt, index) => {
        const before = generated[index];
        if (before === undefined || before.id !== belt.id) return;
        const lanes = lanesOf(belt);
        const own: string[] = [];
        lanes.forEach((lane, laneIndex) => {
            const was = lanesOf(before)[laneIndex];
            if (was === undefined || !sameItem(was.ingredient, lane.ingredient) || was.lane_end?.kind === lane.lane_end?.kind) return;
            const name = lane.ingredient === null ? `lane ${laneIndex + 1} of Belt ${belt.id}`
                : `the ${nameInSentence(itemLabel(lane.ingredient))} lane${lanesWithItem(lane.ingredient) > 1 ? ` of Belt ${belt.id}` : ''}`;
            const text = (end?: { kind: string }) => end === undefined ? NOT_STATED : END_TEXT[end.kind] ?? end.kind;
            own.push(`Lane end of ${name} (${text(was.lane_end)} → ${text(lane.lane_end)})`);
        });
        if (own.length > 0 && same(withoutEnds(before), withoutEnds(belt))) beltsWithEndsOnly.add(belt.id);
        changes.push(...own);
    });
    return { changes, beltsWithEndsOnly };
}
const onOff = (on: boolean) => (on ? 'on' : 'off');

/** "Inserters (5 → 4)" when the count changed, else "Inserter 3" or "Inserters 3, 5" for the ones that changed */
function entityChanges(kind: LabelKind, many: string, generated: { id?: number }[], current: { id?: number }[], unnamed: ReadonlySet<number> = new Set()): string | null {
    if (generated.length !== current.length) {
        return `${many} (${generated.length} → ${current.length})`;
    }
    const ids = current.flatMap((entity, i) => (same(entity, generated[i]) || unnamed.has(entity.id ?? i + 1) ? [] : [entity.id ?? i + 1]));
    if (ids.length === 0) {
        return null;
    }
    // a chest by what it is: "Car 1"
    const chests = kind === 'chest' ? current.map((entity, i) => ({ ...(entity as { type?: ChestType }), id: entity.id ?? i + 1 })) : undefined;
    return ids.length === 1 ? entityLabelIn(chests, kind, ids[0]) : `${many} ${ids.join(', ')}`;
}

/**
 * What changed in the build since the clocks were made for `generated`, in the form's words and in the form's order:
 * "Recipe (logistic-science-pack → automation-science-pack)", "Items per second (240 → 200)", "Copies (1 → 2)", "Counts (Items made → Items destroyed)", then
 * per kind of entity (a drill's productivity is its own) with the lane ends that changed after the belts, drills turned on or off, the deeper search, the other overrides, and
 * "other settings" for anything else. `itemLabel` gives an item's game name.
 */
export function buildChangesOf(generated: Config, current: Config, recipeLabel: (id: string) => string = (id) => id,
    itemLabel: (item: ItemRef) => string = defaultItemLabel): string[] {
    const changes: string[] = [];
    const before = generated.setpoint;
    const after = current.setpoint;
    if (!sameItem(before.item, after.item)) {
        changes.push(`Item (${nameInSentence(itemLabel(before.item))} → ${nameInSentence(itemLabel(after.item))})`);
    }
    if (!same(before.items_per_second, after.items_per_second)) {
        const oldKind = productKindOf(before.item?.name ?? '');
        const newKind = productKindOf(after.item?.name ?? '');
        if (oldKind === newKind) {
            const label = newKind === 'fluid' ? 'Fluid per second' : 'Items per second';
            changes.push(`${label} (${formatRateValue(before.items_per_second)} → ${formatRateValue(after.items_per_second)})`);
        } else {
            const oldRate = formatRateText(before.items_per_second, { productKind: oldKind });
            const newRate = formatRateText(after.items_per_second, { productKind: newKind });
            changes.push(`Rate (${oldRate} → ${newRate})`);
        }
    }
    if (before.copies !== after.copies) {
        changes.push(`Copies (${formatCopies(before.copies)} → ${formatCopies(after.copies)})`);
    }
    if (countsOf(before) !== countsOf(after)) {
        changes.push(`${COUNTS_TEXT.label} (${countsLabel(countsOf(before))} → ${countsLabel(countsOf(after))})`);
    }
    const ends = generated.belts.length === current.belts.length ? laneEndChanges(generated.belts, current.belts, itemLabel)
        : { changes: [], beltsWithEndsOnly: new Set<number>() };
    for (const { kind, many, of } of KINDS) {
        const change = entityChanges(kind, many, of(generated), of(current), kind === 'belt' ? ends.beltsWithEndsOnly : undefined);
        if (change) {
            changes.push(change);
        }
        if (kind === 'belt') {
            changes.push(...ends.changes);
        }
    }
    if (Boolean(generated.drills) !== Boolean(current.drills) && !changes.some((it) => it.startsWith('Drills'))) {
        changes.push(`Mining drills (${onOff(Boolean(generated.drills))} → ${onOff(Boolean(current.drills))})`);
    }
    const deeperBefore = generated.overrides?.search_for_fewer_wake_ups === true;
    const deeperAfter = current.overrides?.search_for_fewer_wake_ups === true;
    if (deeperBefore !== deeperAfter) {
        changes.push(`Search for fewer wakeups (${onOff(deeperBefore)} → ${onOff(deeperAfter)})`);
    }
    const otherOverrides = (config: Config) => Object.fromEntries(Object.entries(config.overrides ?? {})
        .filter(([key, value]) => value !== undefined && !OWN_OVERRIDES.includes(key)));
    if (!same(otherOverrides(generated), otherOverrides(current))) {
        changes.push('Advanced Overrides');
    }
    const rest = (config: Config) => Object.fromEntries(Object.entries(config).filter(([key]) => !NAMED_PARTS.includes(key)));
    if (!same(rest(generated), rest(current))) {
        changes.push('other settings');
    }
    return changes;
}

/**
 * The changes as the stale banner and the Copy-old dialog list them: at most `max`, the last of them with "and N more"
 * when there are more ("Inserter 3 and 2 more changes")
 */
export function buildChangesText(generated: Config, current: Config, max = 3, recipeLabel?: (id: string) => string,
    itemLabel?: (id: string) => string): string[] {
    const changes = buildChangesOf(generated, current, recipeLabel, itemLabel);
    if (changes.length <= max) {
        return changes;
    }
    const shown = changes.slice(0, max);
    const more = changes.length - max;
    shown[max - 1] = `${shown[max - 1]} and ${more} more ${more === 1 ? 'change' : 'changes'}`;
    return shown;
}
