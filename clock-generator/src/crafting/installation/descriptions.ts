import { type ItemRef } from "../../data/item-ref";
/**
 * The text a player reads on a clock's combinators. An enabling combinator names what it switches on, then how
 * much and when over the clock's window cycle. Large groups lead with their routes and wiring instructions and
 * put numbered details last. The combinators that make up the clock say so in one line. Lines come
 * in order of how much they matter: Factorio keeps 500 bytes of a description (fitPlayerDescription drops the rest).
 */
import { exactRateUnits, rateText, type SetpointRate } from "../../config/setpoint-rate";
import Fraction from "../../data-types/fraction";
import { OpenRange } from "../../data-types";
import { MAX_PLAYER_DESCRIPTION_BYTES, SignalId } from "../../blueprints/components";
import { fitPlayerDescription, WIRING_REFERENCE_NOTICE } from "../../blueprints/components/player-description";
import { GENERATOR, GENERATOR_SITE_TEXT } from "../../generator";
import { ChestType } from "../../common/entity-types";
import { entityLabel } from "../../common/entity-label";
import { Chest, Entity, EntityId, EntityType, ReadableEntityRegistry } from "../../entities";
import { DRILL_PLAN_UNIT } from "../plan";
import { InserterClock } from "../sequence/unplanned-inserter-clock";
import { endpointKindOf, WIRING_DETAILS_OPEN_LIMIT, wiringGroupCount, wiringGroupSummary } from "./wiring-summary";

/** The first words of every combinator that is part of the clock itself */
export const PART_OF_THE_CLOCK = "Part of the clock: do not wire or change.";

const CLOCK_ICON = SignalId.toDescriptionString(SignalId.clock);
const LOCK_ICON = SignalId.toDescriptionString(SignalId.lock);

/** A number with at most 3 decimals and no trailing zeros: 380, 53, 452.83 */
export function formatRate(value: number): string {
    return String(Number(value.toFixed(3)));
}

/** A count that is a whole number when it is one, else to 3 decimals: a plan can count half a swing a window cycle */
function formatCount(value: Fraction): string {
    return value.get_denominator === 1 ? String(value.get_numerator) : formatRate(value.toDecimal());
}

/** The ticks a line gives as the window cycle: the exact window cycle, or for a clock of whole ticks of a fractional window cycle, the whole ticks it counts */
export function shownWindowCycleTicks(window_cycle_ticks: number, subtick: boolean): string {
    return subtick || Number.isInteger(window_cycle_ticks) ? formatRate(window_cycle_ticks) : String(Math.floor(window_cycle_ticks));
}

const plural = (count: number, word: string) => `${word}${count === 1 ? "" : "s"}`;
const fitsDescriptionBytes = (lines: string[]) => new TextEncoder().encode(lines.join("\n")).length <= MAX_PLAYER_DESCRIPTION_BYTES;

/**
 * One end of a route: an entity the config names (a car, a belt, a machine whose prototype it has) by its icon, else by
 * its kind and config id ("machine 3"). `key` is what two ends have in common to be said once: ends that differ only by
 * their ids are listed together ("machines 1, 2").
 */
interface End {
    key: string;
    id: number;
    /** Rendered by its ids, not an icon */
    by_id: boolean;
    render(ids: number[]): string;
}

function prototypeOf(entity: Entity): string | null {
    if (Entity.isMachine(entity)) {
        return entity.metadata.prototype ?? null;
    }
    if (Entity.isChest(entity)) {
        // a chest of the config is any container; only its prototype, when the config has it, says which
        return entity.chest_type === ChestType.BUFFER_CHEST ? (entity as Chest & { prototype?: string }).prototype ?? null : entity.chest_type;
    }
    if (Entity.isBelt(entity)) {
        return entity.prototype ?? null;
    }
    if (Entity.isDrill(entity)) {
        return entity.meta.type;
    }
    return null;
}

const NOUN: Record<string, string> = {
    [EntityType.MACHINE]: "machine",
    [EntityType.CHEST]: "chest",
    [EntityType.BELT]: "belt",
    [EntityType.DRILL]: "drill",
    [EntityType.INSERTER]: "inserter",
};

function endOf(entity_id: EntityId, registry: ReadableEntityRegistry, show_recipe: boolean): End {
    const entity = registry.getEntityById(entity_id);
    let recipe = "";
    if (entity !== null && Entity.isMachine(entity)) {
        const { name, quality } = entity.metadata.recipe;
        const quality_tag = quality === "normal" ? "" : `,quality=${quality}`;
        recipe = ` [recipe=${name}${quality_tag}]`;
    }
    const icon = entity === null ? null : prototypeOf(entity);
    if (icon !== null) {
        const text = `[entity=${icon}]${show_recipe ? recipe : ""}`;
        return { key: text, id: entity_id.number, by_id: false, render: () => text };
    }
    // without an icon a machine keeps its recipe, which is all that tells it from another
    const noun = NOUN[entity_id.type] ?? entity_id.type;
    return {
        key: `${noun}${recipe}`,
        id: entity_id.number,
        by_id: true,
        render: ids => `${plural(ids.length, noun)} ${ids.join(", ")}${recipe}`,
    };
}

interface Route {
    /** The config ids of the inserters or drills that take it */
    ids: number[];
    /** "[entity=car] → [item=iron-plate] → machine 1 [recipe=iron-gear-wheel]": source, the items it moves, sink */
    text: string;
}

function numberedRoute(route: Route, noun: string, bare: boolean): string {
    const numbers = route.ids.join(", ");
    const name = bare ? numbers : `${plural(route.ids.length, noun)} ${numbers}`.replace(/^./, first => first.toUpperCase());
    return `${name}: ${route.text}`;
}

/** The item icons an inserter or a drill moves itself; `shared` (the combinator's) when the registry does not say */
function itemIconsOf(entity: Entity, shared: string): string {
    const names = Entity.isInserter(entity) ? Array.from(entity.filtered_items ?? []) : Entity.isDrill(entity) && entity.item ? [entity.item.name] : [];
    return names.length > 0 ? itemIcons(names) : shared;
}

/**
 * The routes of the inserters or drills of one combinator, the ones that differ only by the ids of their ends together.
 * `merged` puts the inserters that share both ends in one route even when they move different items: its line then gives
 * all of their items.
 */
function routesOf(entity_ids: EntityId[], registry: ReadableEntityRegistry, shared_items: string, by_product: boolean, merged: boolean): Route[] {
    const groups = new Map<string, { ids: number[]; from: End[]; to: End[]; items: string }>();
    for (const entity_id of entity_ids.slice().sort((a, b) => a.number - b.number)) {
        const entity = registry.getEntityById(entity_id);
        if (entity === null) {
            continue;
        }
        const [from, to] = Entity.isInserter(entity)
            ? [endOf(entity.source.entity_id, registry, by_product), endOf(entity.sink.entity_id, registry, true)]
            : Entity.isDrill(entity) ? [endOf(entity_id, registry, false), endOf(entity.sink_id, registry, true)] : [null, null];
        if (from === null || to === null) {
            continue;
        }
        const items = itemIconsOf(entity, shared_items);
        const key = merged ? `${from.key} → ${to.key}` : `${from.key} → ${items} → ${to.key}`;
        const group = groups.get(key) ?? { ids: [], from: [], to: [], items: "" };
        group.items = Array.from(new Set([...group.items.split(" ").filter(icon => icon !== ""), ...items.split(" ")])).join(" ");
        group.ids.push(entity_id.number);
        group.from.push(from);
        group.to.push(to);
        groups.set(key, group);
    }
    return Array.from(groups.values()).map(group => {
        const ids = (ends: End[]) => Array.from(new Set(ends.map(end => end.id))).sort((a, b) => a - b);
        return {
            ids: group.ids,
            text: `${group.from[0].render(ids(group.from))} → ${group.items} → ${group.to[0].render(ids(group.to))}`,
        };
    });
}

/**
 * The lines that say what a combinator switches on. The header has the count, the items it outputs and the config ids:
 * "2 inserters [item=iron-gear-wheel] [item=copper-plate] (1, 5) (E)", the letter last (combinator-letters.ts), when it has one. Under it, a line for each route, in the one shape the
 * wiring reference uses too, source, then the items it moves, then the sink with its recipe:
 * "Inserter 1: [entity=car] → [item=iron-ore] → machine 1 [recipe=iron-plate]", "Inserters 7, 8: [entity=rocket-silo] → [item=lithium] → [entity=electric-furnace] [recipe=lithium-plate]".
 * A drill's line starts at the drill with its item: "Drill 1: [entity=big-mining-drill] → [item=stone] → machine 2 [recipe=rail]".
 */
function identityLines(entity_ids: EntityId[], registry: ReadableEntityRegistry, item_icons: string, compaction: Compaction, prefix = "", by_product = false, letter?: string): { header: string; routes: string[] } {
    const sorted = entity_ids.map(it => it.number).sort((a, b) => a - b);
    const noun = EntityId.isDrill(entity_ids[0]) ? "drill" : "inserter";
    return {
        header: `${prefix}${sorted.length} ${plural(sorted.length, noun)} ${compaction.header_without_items ? "" : `${item_icons} `}(${sorted.join(", ")})${letter === undefined ? "" : ` (${letter})`}`,
        routes: routesOf(entity_ids, registry, item_icons, by_product, compaction.merged).map(route => numberedRoute(route, noun, compaction.bare)),
    };
}

/** How much of a description's lines are given up to fit the bytes Factorio keeps of it: none, then one more of these at each step */
interface Compaction {
    /** The inserters that share both ends are one line, with all their items */
    merged: boolean;
    /** A line starts at the numbers of its inserters: the header names them as inserters */
    bare: boolean;
    /** The header has no items: each line of an inserter has them */
    header_without_items: boolean;
}

const COMPACTIONS: Compaction[] = [
    { merged: false, bare: false, header_without_items: false },
    { merged: true, bare: false, header_without_items: false },
    { merged: true, bare: true, header_without_items: false },
    { merged: true, bare: true, header_without_items: true },
];

/**
 * The lines in full, one line for each route of each item; when they do not fit in the bytes Factorio keeps of a description,
 * with as little given up as makes them fit (`Compaction`), so that no line is cut. The last step is used when none fits.
 */
function fitted(linesOf: (compaction: Compaction) => string[]): { lines: string[]; compaction: Compaction } {
    const last = COMPACTIONS[COMPACTIONS.length - 1];
    for (const compaction of COMPACTIONS.slice(0, -1)) {
        const lines = linesOf(compaction);
        if (fitsDescriptionBytes(lines)) {
            return { lines, compaction };
        }
    }
    return { lines: linesOf(last), compaction: last };
}

/** Before optional numbered details, give a large group the same summary the wiring reference shows. */
function enablingDescription(
    ids: EntityId[],
    registry: ReadableEntityRegistry,
    items: string,
    { timing, detailed_timing = timing, repeat, extra = [], counts, turn, letter, prefix = "", by_product = false }: {
        timing: string; detailed_timing?: string; repeat?: DeciderWindows["repeat"]; extra?: string[]; counts?: string;
        turn?: string; letter?: string; prefix?: string; by_product?: boolean;
    },
): string[] {
    const turn_details = turn === undefined ? [] : [turn];
    const original_details = [...turn_details, ...unusualWindowLines(repeat, false), ...extra];
    const other_details = [...turn_details, ...unusualWindowLines(repeat, true), ...extra];
    const { lines: complete, compaction: original } = fitted(compaction => {
        const { header, routes } = identityLines(ids, registry, items, compaction, prefix, by_product, letter);
        return [header, ...routes, detailed_timing, ...original_details];
    });
    if (ids.length <= WIRING_DETAILS_OPEN_LIMIT) return complete;

    const kind = EntityId.isDrill(ids[0]) ? "drill" : "inserter";
    const label = (id: EntityId) => {
        const endpoint = registry.getEntityById(id);
        return entityLabel(id.type, id.number, endpoint && Entity.isChest(endpoint) ? endpoint.chest_type : undefined);
    };
    const moves = [...ids].sort((a, b) => a.number - b.number).flatMap<{ from?: string; to: string }>(id => {
        const entity = registry.getEntityById(id);
        if (entity === null) return [];
        if (Entity.isInserter(entity)) return [{ from: label(entity.source.entity_id), to: label(entity.sink.entity_id) }];
        return Entity.isDrill(entity) ? [{ to: label(entity.sink_id) }] : [];
    });
    const summary = prefix + wiringGroupSummary(kind, ids.length, moves);
    const suffix = letter === undefined ? "" : ` (${letter})`;
    const wire = `Wire this output to these ${kind}s with green wire.`;
    const short_wire = `Green wire to ${kind}s.`;
    const header = (icons: string, text = summary) => `${text}${icons !== "" ? ` ${icons}` : ""}${suffix}`;
    const routes = routesOf(ids, registry, items, by_product, original.merged);
    const unlisted = (shown: Route[]) => {
        const routed = new Set(shown.flatMap(route => route.ids));
        const numbers = ids.map(id => id.number).filter(id => !routed.has(id));
        return OpenRange.reduceRanges(numbers.map(id => OpenRange.from(id, id))).map(rangeText).join(", ");
    };
    const idsLine = (missing: string) => missing === "" ? [] : [`IDs: ${missing}`];
    const missing_ids = idsLine(unlisted(routes));
    const needed_icons = original.header_without_items ? "" : items.split(" ")
        .filter(icon => !routes.some(route => route.text.includes(icon))).join(" ");
    // Keep the original route grouping, so combining two routes cannot erase who moves each item.
    for (const { bare, header_without_items } of COMPACTIONS.slice(1)) {
        const compact = [
            header(header_without_items ? needed_icons : items),
            bare ? short_wire : wire, timing, ...other_details,
            ...routes.map(route => numberedRoute(route, kind, bare)),
            ...(counts === undefined ? [] : [counts]),
            ...missing_ids,
        ];
        if (fitsDescriptionBytes(compact)) return compact;
    }
    // Keep a complete description when its old form fits closer to the byte limit.
    if (fitsDescriptionBytes(complete)) return complete;

    const reference = WIRING_REFERENCE_NOTICE[kind];
    // When the original description was cut, it used bare routes and an item-free header.
    // Reserve those visible routes and the IDs in the header before adding the wiring summary.
    const visible = fitPlayerDescription(complete).split("\n").slice(1, -1);
    const required = routes.filter(route => visible.includes(numberedRoute(route, kind, true)));
    const required_details = visible.slice(required.length);
    const required_timing = required_details.includes(detailed_timing) ? detailed_timing : timing;
    const required_extras = other_details.filter((_, index) => required_details.includes(original_details[index]));
    let best: { lines: string[]; details: number } | undefined;
    const short_summary = prefix + wiringGroupSummary(kind, ids.length, moves.map(({ from, to }) =>
        ({ from: from === undefined ? undefined : endpointKindOf(from), to: endpointKindOf(to) })));
    const last = COMPACTIONS[COMPACTIONS.length - 1];
    const formats = [
        ...COMPACTIONS.slice(1).map(compaction => ({ ...compaction, summary })),
        { ...last, summary: short_summary },
    ];
    for (const { bare, header_without_items, summary } of formats) {
        const chosen = new Set(required);
        const extras = [...required_extras];
        let shown_timing = required_timing;
        let shown_counts: string | undefined;
        const lines = () => {
            const shown_routes = routes.filter(route => chosen.has(route));
            const missing = shown_counts !== undefined || shown_timing !== timing ? "" : unlisted(shown_routes);
            return [
                header(header_without_items ? "" : items, summary), bare ? short_wire : wire, shown_timing,
                ...other_details.filter(line => extras.includes(line)),
                ...shown_routes.map(route => numberedRoute(route, kind, bare)),
                ...(shown_counts === undefined ? [] : [shown_counts]),
                ...idsLine(missing), reference,
            ];
        };
        for (const detail of other_details) {
            if (extras.includes(detail)) continue;
            extras.push(detail);
            if (!fitsDescriptionBytes(lines())) extras.pop();
        }
        if (shown_timing === timing && counts !== undefined) {
            shown_counts = counts;
            if (!fitsDescriptionBytes(lines())) {
                shown_counts = undefined;
                shown_timing = detailed_timing;
                if (!fitsDescriptionBytes(lines())) shown_timing = timing;
            }
        }
        for (const route of routes) {
            if (chosen.has(route)) continue;
            chosen.add(route);
            if (!fitsDescriptionBytes(lines())) chosen.delete(route);
        }
        const candidate = lines();
        const kept_details = extras.length + chosen.size + Number(shown_counts !== undefined || shown_timing !== timing);
        if (fitsDescriptionBytes(candidate) && (best === undefined || kept_details > best.details)) best = { lines: candidate, details: kept_details };
    }
    if (best !== undefined) return best.lines;

    // The routes can take the whole space of the summary. List just the IDs those routes did not name.
    const missing = unlisted(required);
    const count = prefix + wiringGroupCount(kind, ids.length);
    const short_header = `${count}${missing === "" ? "" : ` (also ${missing})`}${suffix}`;
    const with_reference = [short_header, short_wire, ...visible, reference];
    return fitsDescriptionBytes(with_reference) ? with_reference : complete;
}

/** The item icons of a combinator's line, one after the other: "[item=iron-gear-wheel] [item=copper-plate]" */
export function itemIcons(item_names: Iterable<ItemRef>): string {
    return Array.from(item_names).map(item_name => SignalId.toDescriptionString(SignalId.item(item_name))).join(" ");
}

/** The windows of a decider over the window cycle, as its conditions read them */
export interface DeciderWindows {
    /** Windows a window cycle (a window the window cycle's end splits counts twice, as it does in the conditions) */
    count: number;
    /** The clock values of each window when they are few enough to read, else null */
    listed: OpenRange[] | null;
    /** The windows repeat every `modulus` ticks on `signal`, the clock modulo it */
    repeat?: { modulus: number; signal: SignalId };
    /** The windows are in 1/`scale` ticks, on a subtick clock */
    subtick_scale?: number;
}

/** A window's clock values as its conditions read them: "2–4", or "28" for a window of one value */
function rangeText(range: OpenRange): string {
    return range.start_inclusive === range.end_inclusive ? `${range.start_inclusive}` : `${range.start_inclusive}–${range.end_inclusive}`;
}

/** Windows are listed by their values when there are at most this many */
const LISTED_WINDOWS = 3;

export function deciderWindows(ranges: OpenRange[], conditionValues: (ranges: OpenRange[]) => OpenRange[], repeat?: DeciderWindows["repeat"], subtick_scale?: number): DeciderWindows {
    return {
        count: ranges.length,
        listed: repeat === undefined && ranges.length <= LISTED_WINDOWS ? conditionValues(ranges) : null,
        ...(repeat !== undefined ? { repeat } : {}),
        ...(subtick_scale !== undefined ? { subtick_scale } : {}),
    };
}

/**
 * The description of the combinator of inserters or drills in the plan: who, how much and when.
 * "15 swings in 19 windows per 886.154-tick period" or, for a drill, "Mines 240 in 2 windows per 336-tick window cycle: open 2–4, 227–231".
 */
export function plannedDescriptionLines(
    entity_ids: EntityId[],
    registry: ReadableEntityRegistry,
    item_names: Iterable<ItemRef>,
    /** The swings each of the entities makes in a window cycle */
    swings_a_window_cycle: readonly { entity_id: EntityId; swings: Fraction }[],
    windows: DeciderWindows,
    window_cycle_text: string,
    /** The line of the group's turn, after the counts */
    turn_line?: string,
    /** The combinator's letter, which ends its first line (combinator-letters.ts) */
    letter?: string,
): string[] {
    const drill = EntityId.isDrill(entity_ids[0]);
    const counts = Array.from(new Set(swings_a_window_cycle.map(it => it.swings.toDecimal()))).sort((a, b) => a - b);
    const swingsOf = (count: number) => swings_a_window_cycle.find(it => it.swings.toDecimal() === count)!.swings;
    const countText = (swings: Fraction) => formatCount(drill ? swings.multiply(DRILL_PLAN_UNIT) : swings);
    let what: string;
    let counts_detail: { named: string; numbered: string } | undefined;
    if (counts.length > 1) {
        // inserters or drills that share the window but move different numbers: the range, then each number by who moves it
        const noun = drill ? "drill" : "inserter";
        const by_count = counts.map(count => {
            const numbers = swings_a_window_cycle.filter(it => it.swings.toDecimal() === count).map(it => it.entity_id.number).sort((a, b) => a - b);
            return { count: numbers.length, line: `${numbers.join(", ")}: ${countText(swingsOf(count))}` };
        });
        const [lowest, highest] = [countText(swingsOf(counts[0])), countText(swingsOf(counts[counts.length - 1]))];
        what = `${drill ? "Mines " : ""}${lowest} to ${highest}${drill ? "" : " swings"}`;
        counts_detail = {
            named: by_count.map(({ count, line }) => `${plural(count, noun)} ${line}`).join("; "),
            numbered: by_count.map(({ line }) => line).join("; "),
        };
    } else {
        const swings = swingsOf(counts[0]);
        const each = entity_ids.length > 1 ? " each" : "";
        what = `${drill ? `Mines ${countText(swings)}` : `${countText(swings)} ${plural(swings.toDecimal() === 1 ? 1 : 2, "swing")}`}${each}`;
    }
    const when = windowsText(windows, window_cycle_text);
    return enablingDescription(entity_ids, registry, itemIcons(item_names), {
        timing: `${what} in ${when}`,
        detailed_timing: counts_detail === undefined ? undefined : `${what} (${counts_detail.named}) in ${when}`,
        counts: counts_detail === undefined ? undefined : `${drill ? "Items mined" : "Swings"}: ${counts_detail.numbered}`,
        repeat: windows.repeat, turn: turn_line, letter,
    });
}

/** The description of the inserters or drills in windows of the user's, or of one the clock keeps off, which has none: "1 enable window per 120-tick window cycle: open 1–10", without the plan's swing counts */
export function ownWindowsDescriptionLines(
    entity_ids: EntityId[],
    registry: ReadableEntityRegistry,
    item_names: Iterable<ItemRef>,
    windows: DeciderWindows,
    window_cycle_text: string,
    turn_line?: string,
    letter?: string,
): string[] {
    return enablingDescription(entity_ids, registry, itemIcons(item_names), {
        timing: windowsText(windows, window_cycle_text), repeat: windows.repeat, turn: turn_line, letter,
    });
}

/**
 * The windows' line: "1 window per 72-tick window cycle: open 28". On a subtick clock the unit of the windows is on the same
 * line, so the numbers are not read as ticks: "1 window per 886.154-tick window cycle: open 4486–4499 (in 1/13 ticks)", or
 * "19 windows per 886.154-tick window cycle; windows in 1/13 ticks" when they are too many to list.
 */
function windowsText(windows: DeciderWindows, window_cycle_text: string): string {
    const unit = windows.subtick_scale ? `in 1/${windows.subtick_scale} ticks` : null;
    const listed = windows.count === 0 ? "" : windows.listed === null
        ? unit === null ? "" : `; enable windows ${unit}`
        : `: open ${windows.listed.map(rangeText).join(", ")}${unit === null ? "" : ` (${unit})`}`;
    return `${windows.count} ${plural(windows.count, "enable window")} per ${window_cycle_text}-tick period${listed}`;
}

/** What a decider's windows say beyond when they open: a repeat on a modulo of the clock */
function unusualWindowLines(repeat: DeciderWindows["repeat"], compact: boolean): string[] {
    if (repeat === undefined) return [];
    const { modulus, signal } = repeat;
    const icon = SignalId.toDescriptionString(signal);
    return [compact
        ? `Repeat every ${modulus} ticks: ${icon}=clock mod ${modulus}`
        : `Enable windows repeat every ${modulus} ticks: ${icon} = clock mod ${modulus}`];
}

/** The chest the drills drop into, as the lines about it name it: "the [entity=car]", "chest 2"; null when they drop into several */
function sinkOfDrills(drill_ids: EntityId[], registry: ReadableEntityRegistry): string | null {
    const sinks = new Set(drill_ids.flatMap(drill_id => {
        const drill = registry.getEntityById(drill_id);
        if (drill === null || !Entity.isDrill(drill)) {
            return [];
        }
        const end = endOf(drill.sink_id, registry, false);
        return [end.by_id ? end.render([end.id]) : `the ${end.render([end.id])}`];
    }));
    return sinks.size === 1 ? Array.from(sinks)[0] : null;
}

/**
 * The description of a drill into a chest, whose windows are made from the takes out of the chest (see
 * chestDrillWindows), outside the swing counts: "[entity=big-mining-drill] [item=iron-ore] → [entity=car] (drill 1)",
 * "Tops the [entity=car] up just in time, 1 window per 72-tick window cycle: open 28",
 * "Not counted as swings: opens just before the inserters take from the [entity=car]".
 */
export function chestDrillDescriptionLines(
    drill_ids: EntityId[],
    registry: ReadableEntityRegistry,
    item_names: Iterable<ItemRef>,
    windows: DeciderWindows,
    window_cycle_text: string,
    turn_line?: string,
    letter?: string,
): string[] {
    const sink = sinkOfDrills(drill_ids, registry);
    return enablingDescription(drill_ids, registry, itemIcons(item_names), {
        timing: `Tops ${sink ?? "each drill's container"} up just in time, ${windowsText(windows, window_cycle_text)}`,
        repeat: windows.repeat,
        extra: [`Not counted as swings: opens just before the inserters take from ${sink ?? "it"}`],
        turn: turn_line, letter,
    });
}

/**
 * The description of a fuel or by-product inserter, on a clock of its own beside the plan. `signal` is what its window is
 * read on: a modulo of the one clock, the clock itself, or null for a fuel clock on a network of its own.
 */
export function unplannedDescriptionLines(
    inserter_ids: EntityId[],
    registry: ReadableEntityRegistry,
    item_names: Iterable<ItemRef>,
    inserter_clock: InserterClock,
    /** The window, or each of several, as the condition reads it (the 0-based window plus the clock's first value) */
    window: OpenRange | readonly OpenRange[],
    signal: SignalId | null,
    turn_line?: string,
    letter?: string,
    /** For several windows: the window cycle they are in, as the other descriptions show it, and the scale of a subtick clock */
    window_cycle?: { ticks: string; subtick_scale?: number },
): string[] {
    const items = itemIcons(item_names);
    const open = `${signal === null ? CLOCK_ICON : SignalId.toDescriptionString(signal)} ${[window].flat().map(rangeText).join(", ")}`;
    if (inserter_clock.kind === "fuel") {
        return enablingDescription(inserter_ids, registry, items, {
            timing: `Open ${open}${signal === null ? " of the fuel clock" : ""}, once every ${inserter_clock.modulus} ticks; does not swing while the fuel slot is full`,
            turn: turn_line, letter, prefix: "Fuel: ",
        });
    }
    const unit = window_cycle?.subtick_scale ? ` (in 1/${window_cycle.subtick_scale} ticks)` : "";
    return enablingDescription(inserter_ids, registry, items, {
        timing: `Clears it: open ${open}${unit} of every ${window_cycle?.ticks ?? inserter_clock.modulus} ticks; outside the main plan`,
        turn: turn_line, letter, prefix: "By-product: ", by_product: true,
    });
}

/**
 * The line on the first combinator of a group that takes its turn, when the combinators stand in groups: which group it is and
 * the ticks of its turn, as the clock counts them (the windows' own numbers, so a turn that runs over the end of the window cycle is two):
 * "Group 2 of 2: takes its turn in ticks 57–100 of the 112-tick window cycle. Its combinators stand together, in the order of the turn."
 */
export function turnLine(group: number, groups: number, turn: OpenRange[], window_cycle_text: string): string {
    return `Group ${group} of ${groups}: takes its turn in ticks ${turn.map(rangeText).join(" and ")} of the ${window_cycle_text}-tick period. `
        + "Its combinators stand together, in the order of the turn.";
}

/** The line that says which generator made a clock, the clock decider's last: "Made by Clock Generator: clock.abucnasty.dev" */
export function generatorLine(): string {
    return `Made by ${GENERATOR.name} ${GENERATOR.version}: ${GENERATOR_SITE_TEXT}`;
}

/** "inserters 5, 8, 11; drill 1" */
function idsText(inserters: number[], drills: number[]): string {
    const part = (ids: number[], noun: string) => ids.length === 0 ? [] : [`${plural(ids.length, noun)} ${ids.join(", ")}`];
    return [...part(inserters, "inserter"), ...part(drills, "drill")].join("; ");
}

/**
 * The clock decider's description: the rate and how it counts the window cycle, how to wire the rest, the inserters and drills
 * that are not on the clock when that line fits, and last which generator made it. The generator's line is never the one
 * Factorio's 500 bytes cut: the line before it is left out when the two do not fit.
 */
export function clockDescriptionLines(args: {
    item_name: ItemRef;
    fluid?: boolean;
    items_per_second: SetpointRate;
    copies: number;
    window_cycle_text: string;
    drills: boolean;
    /** The config's inserters and drills that no combinator switches on */
    not_clocked: { inserters: number[]; drills: number[] };
    /** Reasons for unclocked machine drills (full-duty-cycle or fallback), included when they fit in Factorio's description limit */
    drill_reasons?: string[];
}): string[] {
    const item = args.fluid ? `[fluid=${args.item_name.name}]` : itemIcons([args.item_name]);
    const { items_per_second, copies } = args;
    const total = typeof items_per_second === "number" ? formatRate(items_per_second) : rateText(items_per_second);
    const unit = args.fluid ? " fluid/s" : "/s";
    let rate = `${total}${unit}`;
    if (copies !== 1) {
        const each = typeof items_per_second === "number" ? formatRate(items_per_second / copies)
            : exactRateUnits(items_per_second, copies).copy_second.toString();
        rate += ` over ${formatRate(copies)} copies (${each}${unit} each)`;
    }
    const lines = [
        `Clock for ${item} ${rate}. ${args.window_cycle_text}`,
        `Wire every other combinator's output to the ${args.drills ? "inserters and drills" : "inserters"} it names${args.copies > 1 ? ", in every copy" : ""}; set them Enable if Anything > 0${args.drills ? ", drills with Read resources off" : ""}`,
    ];
    const not_clocked = idsText(args.not_clocked.inserters, args.not_clocked.drills);
    const reasons = args.drill_reasons ?? [];
    const with_not_clocked = not_clocked === "" ? lines : [...lines, `Not on the clock, so not wired: ${not_clocked}`];
    const with_reasons = [...with_not_clocked, ...reasons];
    if (reasons.length > 0 && fitsDescriptionBytes([...with_reasons, generatorLine()])) return [...with_reasons, generatorLine()];
    return fitsDescriptionBytes([...with_not_clocked, generatorLine()]) ? [...with_not_clocked, generatorLine()] : [...lines, generatorLine()];
}

/** The lines the generator adds to a clock blueprint's own description, so whoever finds it can find the generator */
export function generatorDescriptionLines(): string[] {
    return [`Made by ${GENERATOR.name} ${GENERATOR.version}: ${GENERATOR.site}`, `Source: ${GENERATOR.source}`];
}

/** The lock filter: one line, since it is part of the clock */
export function lockFilterDescription(clock_name: string): string[] {
    return [`${PART_OF_THE_CLOCK} Passes the ${clock_name} while ${LOCK_ICON} is off`];
}
