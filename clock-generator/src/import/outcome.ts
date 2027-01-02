/** The types of the import's one interface, and the codes of its questions and notes */
import type { ItemQuality, ItemRef, RecipeRef } from "../data/item-ref";
import type { ContainerSupplyReason } from "../config/chest-filters";
import type { BeltConfig, ChestConfig } from "../config/schema";
import type { InserterConfig, MachineConfiguration, MiningDrillConfig } from "../config";
import type { ResearchBlock } from "../config/research-block";
import type { OutputLines } from "../config/output-lines";
import type { SuggestedTarget } from "../config/suggested-target";
import type { DecodeOutcome } from "./decode";
import type { BeltShape, EndType, PieceKind, Point, WorldEntityIdentity } from "./world";

/**
 * Why a pasted text gives no build: a problem of the decode (decode.ts), or one the import finds in the whole paste:
 * - labs: an inserter reaches a lab, or labs are the paste's only machines
 */
export type ImportProblem = Extract<DecodeOutcome, { kind: "problem" }>["problem"] | "labs" | "silo-belt-filter-quality-mismatch";

/** The research put on the build: a profile's name, its template, and its final numbers (percent and items) */
export type ImportResearch = Pick<ResearchBlock, "profile" | "template" | "bonuses">;

export interface ImportInputs {
    research: ImportResearch;
    /** The answers so far, by question key; an answer to a key that is not asked is ignored */
    answers: Readonly<Record<string, string | ItemRef | null>>;
    /** Fixed recipes chosen for wired recipe-setting machines, by blueprint entity number. */
    circuit_recipes?: Readonly<Record<number, RecipeRef | null>>;
    /** Edits to circuit-set filters by blueprint entity number. An empty list uses automatic filtering. */
    inserterFilters?: Readonly<Record<number, readonly ItemRef[]>>;
    /** The dialog's own setpoint fields: a drill's ore can settle through the item; the sharing of a belt is asked when copies is above 1 */
    setpoint?: { item?: ItemRef | null; copies?: number };
    /**
     * Blueprint entity numbers, each inside the unit to take (a machine, drill, chest or inserter of it). The cut takes each
     * eligible unit that holds one of them, whole. A cut must have a machine row. Taking no units or every offered unit
     * gives the whole paste.
     */
    selection?: readonly number[];
    /** The terminal product chosen in the dialog. Its units come from the whole import. */
    product?: ItemRef;
    /** The terminal product chosen within the manual selection, which still names the scope before narrowing. */
    sectionProduct?: ItemRef;
    /** Skip building `layout.route_pieces` on rechecks of a paste whose static route geometry the caller already cached. */
    omitRouteGeometry?: true;
    /** The numbers of a saved build (layout-build/numbers.ts). Without them the ids count up in the order of the entity numbers. */
    numbers?: ImportNumbers;
    /** What a saved build states for a lane, by `<line>:<lane>`. It wins over what the blueprint shows and over an answer. A paste has none. */
    lane_values?: Readonly<Record<string, {
        item?: ItemRef | null;
        sharing?: (typeof SHARING_ANSWERS)[number];
        stack_size?: number;
        supply_rate?: number;
        export_rate?: number;
        lane_end?: "dead_end" | "infinite" | "unknown";
    }>>;
    /** What a saved build states for a belt line, by its first piece entity number. */
    belt_overrides?: Readonly<Record<number, { flow_direction?: BeltConfig["flow_direction"] }>>;
    /** What a saved build states for a drill, by blueprint entity number. `productivity` is the total, including research. */
    drill_overrides?: Readonly<Record<number, { speed_bonus?: number; productivity?: number; enable_control?: NonNullable<MiningDrillConfig["overrides"]>["enable_control"] }>>;
    /** What a saved build states for a machine, by blueprint entity number. `productivity` is the total, including research. */
    machine_overrides?: Readonly<Record<number, { crafting_speed?: number; productivity?: number; energy_consumption_bonus?: number }>>;
    /** What a saved build states as the fuel of a machine, by blueprint entity number. */
    machine_fuels?: Readonly<Record<number, ItemRef>>;
    /** What a saved build states for an inserter, by blueprint entity number. */
    inserter_overrides?: Readonly<Record<number, {
        enable_control?: NonNullable<InserterConfig["overrides"]>["enable_control"];
        front_end_supply?: Extract<InserterConfig["source"], { type: "belt" }>["front_end_supply"];
    }>>;
    /** What a saved build states for a vehicle or rocket silo, by blueprint entity number. `productivity` is the total, including research. */
    chest_overrides?: Readonly<Record<number, {
        contents?: NonNullable<Extract<ChestConfig, { type: "car" }>["contents"]> | NonNullable<Extract<ChestConfig, { type: "rocket-silo" }>["contents"]>;
        crafting_speed?: number;
        productivity?: number;
        remove_cargo?: boolean;
    }>>;
}

/** The id of a row by list and blueprint entity number. Each piece of a belt has the id of its belt. */
export type ImportNumbers = Readonly<Record<ImportList, Readonly<Record<number, number>>>>;

export type QuestionKind = "drill-ore" | "lane-item" | "lane-export" | "lane-sharing" | "output-end";

export type LaneItemQuestionReason = "outside-feed" | "fuel";

/**
 * A known feed into a pickup whose item disagrees with the lane answer. `both_reach`: two items, in the order of the
 * candidates, that the blueprint alone proves to reach the lane at one piece where an inserter takes from it, so that no
 * answer can be right.
 */
export type LaneFeedConflict = { entity_number: number; item: ItemRef; source: "inserter" | "loader" | "belt"; both_reach?: readonly [ItemRef, ItemRef] };

export interface ImportQuestion {
    /** `drill-ore:<drill>`, `lane-item:<line>:<lane>`, `lane-export:<line>:<lane>`, `lane-sharing:<line>`, `output-end:<entrance>`: entity numbers of the blueprint, never an id */
    key: string;
    kind: QuestionKind;
    /**
     * The entity asked about and its lane. `label` names it by its place in a list that only the blueprint fixes, from 1:
     * "Drill 2" among the drills, "Belt 3" among the belt lines that inserters reach. It is never a config id. In a saved
     * build the label has the number of the drill or belt from `numbers`, which is also the id of its row. A
     * `lane-export` question also names the item of the lane, and its answer is the number of items a second that leave the lane, as
     * the text of a number above 0. It is asked only once that item is known: not while the lane's item is asked or depends on an
     * answer, and never for an empty lane.
     */
    subject: { label: string; entity_number: number; lane?: 1 | 2; item?: ItemRef };
    /** Sorted; for a sharing or output-end question the two ways; none for a rate question */
    candidates: (ItemRef | string)[];
    /** Preselected answer for a non-blocking question; applied until the user chooses another answer. */
    default_answer?: ItemRef | string;
    /** Why a lane needs an answer even if its candidates would otherwise settle it. */
    reason?: LaneItemQuestionReason;
    suggested_fuel?: ItemRef;
    feed_conflict?: LaneFeedConflict;
}

/** Whether a question requires an explicit user answer before the paste can be imported. */
export const isBlockingQuestion = (question: Pick<ImportQuestion, "default_answer">): boolean =>
    question.default_answer === undefined;

/** The answers of a sharing question */
export const SHARING_ANSWERS = ["shared", "per_copy"] as const;

/** The answers of an output-end question (an unpaired underground entrance at the end of an output line) */
export const OUTPUT_END_ANSWERS = ["drain", "shut"] as const;
export type OutputEndAnswer = (typeof OUTPUT_END_ANSWERS)[number];
/** The answer an output-end question takes when it has none: the belt goes on past the blueprint */
export const OUTPUT_END_DEFAULT: OutputEndAnswer = "drain";

/** The fields of the geometry whose value carries a basis, as a note names them */
export const GEOMETRY_NOTE_FIELDS = [
    "inserter-ends", "pickup", "drop-line", "belt-direction", "side-load-tiles", "belt-type", "lane-end", "flow-direction", "sharing", "copy-offset",
    "front-end-supply",
] as const;
export type GeometryNoteField = (typeof GEOMETRY_NOTE_FIELDS)[number];

/** Every code a note can have. The words are the dialog's. */
export const NOTE_CODES = [
    // the world's problems with an entity (a name with no data row is also counted in `ignored`)
    "world:unknown-name", "world:bad-entity", "world:duplicate-number", "world:no-size", "world:bad-direction", "world:bad-type", "world:no-reach", "world:off-grid", "world:overlap",
    // the geometry's problems, and its values with no game read (unread) or that the blueprint cannot show (default)
    "geometry:no-vectors", "geometry:bad-direction", "geometry:no-box", "geometry:bad-orientation", "geometry:folded-lane-tie",
    ...GEOMETRY_NOTE_FIELDS.map(field => `unread:${field}` as const),
    ...GEOMETRY_NOTE_FIELDS.map(field => `default:${field}` as const),
    // the paste as a whole had circuit wires or combinators, which the import takes out
    "circuit:removed",
    // the flows: values with no game read, what a circuit sets (a
    // recipe with no wire: the blueprint's; a recipe a wire sets: the machine is not read), the drills and recyclers left out
    "flows:mirrored-recycler", "flows:infinity-loader", "flows:drop-lane-outside-pin",
    "circuit:recipe", "circuit:wired-recipe", "circuit:filters",
    "drill:no-target", "drill:two-targets", "drill:onto-belt", "drill:no-ore-item", "drill:no-data",
    // a drill onto a belt that Check does not take for a reason of its own, where `drill:onto-belt` is for any other shape
    "drill:belt-several-drills", "drill:belt-other-supply", "drill:belt-bonus", "drill:belt-stack", "drill:belt-copies", "drill:belt-ore",
    "recycler:no-target", "recycler:two-targets", "recycler:no-data",
    // a furnace with no recipe whose output inserters do not show what it makes
    "furnace:no-product",
    // a crafting machine that gets no row: it has no recipe, or the numbering rule leaves it out (other than the crusher)
    "machine:no-recipe", "machine:no-clock",
    // the speeds: values with no game read, and its problems
    "speeds:beacon-mix", "speeds:quality", "speeds:effect-limit", "speeds:receiver-flags", "speeds:allowed-effects",
    "speeds:module-request", "speeds:consumption-not-read",
    // a machine, drill or silo with quality modules: its speed is right, but the products of better quality are not modelled
    "speeds:quality-modules",
    "speeds-problem:not-placed", "speeds-problem:no-data", "speeds-problem:beacon-not-square", "speeds-problem:unknown-quality",
    // the ids: where the import differs from the Sidecar's export, what is left out, and its problems
    "ids:crusher", "ids:splitter-drop", "ids:splitter-or-loader-lane",
    "inserter-left-out:ground-drop", "inserter-left-out:ground-pickup", "inserter-left-out:ground-both",
    "inserter-left-out:pickup", "inserter-left-out:drop", "inserter-left-out:throttle", "inserter-left-out:unused-supply",
    "inserter-left-out:splitter-supply", "drill-left-out:no-ore", "drill-left-out:target-has-no-id",
    "ids-problem:bad-input", "ids-problem:bad-entry", "ids-problem:no-machine-data",
    // the belt pickups the generator refuses, and the drops whose items side-load onto another belt
    "pickup:bend", "pickup:splitter", "pickup:unsupported", "pickup:inline", "pickup:side-loaded",
    "drop:side-loaded",
    // a drop the output lines hold as a fallback: its words name what the walk of the lines could not read
    "drop:output-line-fallback",
    // a filter row the blueprint holds with no item: an inserter's or a loader's filters, a wagon's or car's slots, a splitter's filter
    "filter-no-item:filters", "filter-no-item:inventory", "filter-no-item:splitter",
    // a slot filter of a wagon, car or tank with an unknown quality or a comparator other than "="
    "filter-inexact-quality:inventory",
    // a chest whose limit leaves it no slot: it is left out, with the inserters at it; a voiding chest that only throttles drop into: left out with them;
    // a chest that no inserter touches, nor a drill or a machine's own results fill: left out, and not counted as read
    "chest:no-slots", "chest:throttle", "chest:untouched",
    // a chest an inserter touches that gets no chest row: its flows give it no one item, or it is a linked chest; a chest that a
    // written output line's loader ends in, with no row: each left out, and still counted as read
    "chest:item-unknown", "chest:linked", "chest:line-end", "chest:requester-stock",
    // a belt line with no id: no lane flow is known on it, or the flows put no item on it
    "belt-left-out:no-value", "belt-left-out:no-item",
    // an inserter set to take spoiled or fresh items first: the clock does not model spoiling, so its row is as without the setting
    "inserter:spoiled-first", "inserter:fresh-first",
    // an inserter whose blueprint sets a larger hand than its prototype and the research allow: its row has the allowed hand
    "inserter:hand-capped",
] as const;
export type NoteCode = (typeof NOTE_CODES)[number];

/** The codes of a value that rests on no read of the game, or that the blueprint cannot show: the dialog marks them "please check" */
export function isPleaseCheck(code: NoteCode): boolean {
    if (code === "speeds:quality-modules") return false;
    return code === "circuit:filters" || code === "geometry:folded-lane-tie" || code === "inserter-left-out:splitter-supply"
        || ["unread:", "default:", "flows:", "speeds:", "filter-no-item:", "filter-inexact-quality:"].some((prefix) => code.startsWith(prefix));
}

export interface ImportNote {
    code: NoteCode;
    /** The entity the note is about; 0 for the build as a whole */
    entity_number: number;
    lane?: 1 | 2;
    /** The field of a speeds note: crafting_speed, speed_bonus, productivity or energy_consumption_bonus */
    field?: string;
    /** A number the words show: the tiles of a side-loading drop, or the hand of a capped inserter */
    value?: number;
    /** The words of an output-line fallback: one plain sentence on what of the lines is not modelled (its rule is the fallback's) */
    reason?: string;
    /** The original name of an invalid entry, which can have the same number as a valid entity. */
    subject_name?: string;
    /** The kept entry and the discarded valid entries of a duplicate number. */
    duplicate?: { kept: WorldEntityIdentity; dropped: WorldEntityIdentity[] };
    please_check: boolean;
}

/** The kinds the import reads, as `read` counts them; belts are counted by physical line */
export const READ_KINDS = ["machine", "rocket-silo", "drill", "inserter", "belt", "chest", "vehicle", "beacon"] as const;
export type ReadKind = (typeof READ_KINDS)[number];

/** The belt piece an inserter drops onto, and the transport line it lands on (null where none is read) */
export type DropLane = { inserter: number; piece: number; line: number | null };
/** The point an inserter drops at, in the blueprint's own coordinates */
export type DropPosition = { inserter: number; x: number; y: number };
/** A belt line that inserters drop onto: its first piece and its pieces, by entity number */
export type OutputLine = { first: number; pieces: number[] };

/** A belt piece that an inserter end reaches, as the blueprint places it: `shape` is a belt's, null for the other pieces */
export type LayoutPiece = { entity_number: number; x: number; y: number; direction: number; shape: "straight" | "left" | "right" | null };
/** A placed belt-network piece of the whole paste, for drawing continuous routes. Display-only. */
export type LayoutRoutePiece = {
    entity_number: number;
    /** Prototype name ("transport-belt", "express-underground-belt", "fast-splitter", "loader") */
    name: string;
    /** First piece entity number of its `geometry.lines` entry (matches `LayoutLine.first`) */
    line: number;
    kind: PieceKind;
    x: number;
    y: number;
    /** Placed footprint in tiles (1×1 belt/underground, 2×1 or 1×2 splitter/loader) */
    width: number;
    height: number;
    /** 0 north, 4 east, 8 south, 12 west */
    direction: number;
    /** Curve turn on a transport belt; omitted when non-belt/null */
    shape?: BeltShape;
    /** Underground belt or loader side; omitted for belts/splitters */
    end?: EndType;
    /** Paired underground partner entity number when known; omitted otherwise */
    partner?: number;
    /** Adjacent downstream belt pieces (`world.piece(n).outputs`, sorted); omitted when empty */
    outputs?: number[];
    /** Adjacent upstream belt pieces (`world.piece(n).inputs`, sorted); omitted when empty */
    inputs?: number[];
    /** True when reached by an inserter pickup or drop (matches `LayoutLine.pieces`) */
    reached?: true;
};
/**
 * A belt line with the number the questions call it by (`place`, from 1) and the belt id the configuration gives it, null
 * where it has none. `lane_lines` is the transport line of each entry of that belt's `lanes` (null where the lanes are not
 * by line); a line with no belt id has the two lines, 1 and 2. `drop_fed_lanes` lists physical lanes whose item comes from
 * drops/loaders rather than external input answers (absent when none). `filled_lanes` lists physical lanes whose item is the
 * one item left once the other lane is answered (absent when none). `pieces` are the pieces that an inserter end reaches.
 */
export type LayoutLine = { first: number; place: number; belt: number | null; lane_lines: (1 | 2)[] | null; drop_fed_lanes?: (1 | 2)[]; filled_lanes?: (1 | 2)[]; pieces: LayoutPiece[] };
/** A drill with the number its question calls it by, and its id in the configuration (null where it has none) */
export type LayoutDrill = { entity_number: number; place: number; drill: number | null };
/**
 * An inserter of the lists, or one held back, with the first piece of the line at each of its belt ends (null at an end that
 * is not a belt). The id of a held-back inserter follows the largest id of the inserters of the lists. In a saved build it is
 * the inserter's own number.
 */
export type LayoutInserterLines = { entity_number: number; id: number; held_back: boolean; source_line: number | null; sink_line: number | null };
/**
 * Rows that the open questions keep out of the lists, in the configuration's own types and in the layout view's numbers: a
 * belt for each line with an open lane (its id is the line's place, an asked lane has no item), an inserter at such a line
 * (its belt ends are the places of their lines), and a drill whose ore is asked (its id is its place).
 */
export interface LayoutHeldBack {
    belts: BeltConfig[];
    inserters: InserterConfig[];
    drills: (Omit<MiningDrillConfig, "mined_item_name"> & { mined_item_name: ItemRef | null })[];
}

/** The codes of the one reason a crafting machine gets no row, in the order they are tested */
export const NOT_CLOCKED_CODES = [
    "ids-problem:no-machine-data", "circuit:wired-recipe", "recycler:no-target", "recycler:two-targets", "recycler:no-data", "furnace:no-product",
    "machine:no-recipe", "ids:crusher", "machine:no-clock",
] as const satisfies readonly NoteCode[];
export type NotClockedCode = (typeof NOT_CLOCKED_CODES)[number];

/**
 * A crafting machine of the blueprint that gets no row, so it is not clocked: as the blueprint places it, with the code of
 * the one note that gives the reason
 */
export type LayoutNotClocked = { entity_number: number; name: string; position: { x: number; y: number }; direction: number; code: NotClockedCode };

/** The codes of the one reason a mining drill gets no row */
export type LeftOutDrillCode = Extract<NoteCode, `drill:${string}` | `drill-left-out:${string}`>;

/**
 * A mining drill of the blueprint that the import leaves out: as the blueprint places it, with the code of the one note that
 * gives the reason (and `reason` when a stated value took it out). A drill whose ore is still asked is not left out.
 */
export type LayoutLeftOutDrill = { entity_number: number; name: string; position: { x: number; y: number }; direction: number; code: LeftOutDrillCode; reason?: string };

/**
 * Every blueprint entity whose pickup or drop reaches a belt line, taken straight from `geometry.ends`,
 * `flows.drills`/`left_out_drills`, and `flows.recyclers` before left-out or section-cut filtering.
 */
export type LayoutBeltTouch =
    | { kind: "inserter"; entity_number: number; source_line: number | null; sink_line: number | null; unknown_lines?: number[] }
    | { kind: "drill"; entity_number: number; sink_line: number }
    | { kind: "recycler"; entity_number: number; sink_line: number };

/** What the layout view can draw; nothing of it is written into the configuration */
export interface ImportLayout {
    /** By inserter */
    drop_lanes: DropLane[];
    /** By inserter */
    drop_positions: DropPosition[];
    /** By first piece */
    output_lines: OutputLine[];
    /** By first piece: every belt line */
    lines: LayoutLine[];
    /** By entity number */
    drills: LayoutDrill[];
    /** By id. In a saved build by entity number: those of the lists, then those held back. */
    inserter_lines: LayoutInserterLines[];
    held_back: LayoutHeldBack;
    /** By entity number: every crafting machine that gets no row */
    not_clocked: LayoutNotClocked[];
    /** By entity number: every mining drill that is left out */
    left_out_drills: LayoutLeftOutDrill[];
    /** All placed belt-network pieces of the whole paste, sorted by entity_number. Display-only. */
    route_pieces?: LayoutRoutePiece[];
    /** Every inserter, drill, and recycler touching a belt line from `geometry.ends` and `flows`, before left-out filtering. */
    belt_touches?: LayoutBeltTouch[];
    /** Sorted entity numbers of unpaired underground entrances ending walked output lines (from `output-walk.ts`, before `outputEndAnswers` filtering). */
    unpaired_output_entrances?: number[];
}

/** The lists of the configuration that an entity of the blueprint can be a row of */
export type ImportList = "machines" | "drills" | "inserters" | "belts" | "chests";

/** An entity of the blueprint by its number: its prototype, and the row of the lists it is, where it is one */
export interface ImportEntity {
    entity_number: number;
    name: string;
    /** An inserter's quality as the blueprint gives it ("normal" where it leaves it out), kept or left out of the lists, for the dialog's icon */
    quality?: string;
    /** Absent for an entity that is in no list: a beacon, a pole, an inserter left out. Each piece of a belt line names the belt. */
    row?: { list: ImportList; id: number };
    /** The effective list for an editable circuit-set inserter, including an empty list for automatic filtering. */
    circuit_filters?: ItemRef[];
}

/** Effective bonus of one kind of module at one quality, in percent per module. */
export interface ImportModuleEffect {
    item: ItemRef;
    count: number;
    speed: number;
    productivity: number;
    energy: number;
}

/** One distinct beacon configuration (prototype, quality and module loadout) reaching an entity. */
export interface ImportBeaconGroup {
    prototype: string;
    quality: ItemQuality;
    count: number;
    /** Distribution effectivity at this beacon's quality */
    efficiency: number;
    /** Modules in each beacon of this group, grouped by item and quality, in percent per module */
    modules: ImportModuleEffect[];
    /** Bonus transmitted by one beacon of this group before the beacon-count profile, in percent */
    passed: { speed: number; productivity: number; energy: number };
}

/** All beacons of one prototype reaching an entity, with their profile multiplier and post-profile bonus in percent. */
export interface ImportBeaconPrototype {
    prototype: string;
    count: number;
    profile: number;
    groups: ImportBeaconGroup[];
    given: { speed: number; productivity: number; energy: number };
}

/** Effect bonus parts in percent (`base + modules + beacons`, floored at `min`). */
export interface ImportEffectBonus {
    base: number;
    modules: number;
    beacons: number;
    min: number;
    total: number;
}

/** Crafting speed breakdown for a machine or rocket silo. */
export interface ImportCraftingSpeed extends ImportEffectBonus {
    base_speed: number;
    quality_multiplier: number;
    quality_speed: number;
    crafting_speed: number;
}

/**
 * What a machine's, a drill's or a rocket silo's values are made of, for the dialog and layout editor to show beside them.
 * Productivity is in percent: the prototype's own effect, what its modules and the beacons in reach give, and what the
 * research gives; the value written is their sum, held to `cap` (null for a drill, which has none).
 */
export interface ImportSpeed {
    list: "machines" | "drills" | "chests";
    id: number;
    /** The beacons in reach that count for it */
    beacons: number;
    /** The modules in its own slots */
    modules: number;
    productivity: {
        base: number;
        /** Own modules plus beacons */
        modules: number;
        own_modules?: number;
        beacons?: number;
        research: number;
        cap: number | null;
    };
    /** Crafting speed parts for machines and rocket silos */
    speed?: ImportCraftingSpeed;
    /** Speed bonus parts in percent for mining drills */
    speed_bonus?: ImportEffectBonus;
    /** Energy consumption bonus parts in percent for nutrient-burning machines */
    energy?: ImportEffectBonus;
    /** Own modules grouped by item and quality */
    own_modules?: ImportModuleEffect[];
    /** Beacons in reach grouped by prototype, then quality and module loadout */
    beacon_prototypes?: ImportBeaconPrototype[];
}

/**
 * A unit: machines, buffer chests and drills, as entity numbers, joined by inserters, by a drill that mines into one of them and
 * by a recycler that places its results into one. Belts and infinity chests never join.
 * `key` is its lowest machine entity number; `part` the key of the part it belongs to. An inserter belongs to the unit that
 * holds either of its ends; one with a belt or an infinity chest at both ends belongs to none.
 */
export interface ImportUnit {
    key: number;
    part: number;
    machines: number[];
    drills: number[];
    chests: number[];
    inserters: number[];
}

/** A part: the units that drop on one belt line, merged (a unit that drops on no belt joins those that make the same recipes). `key` is its lowest machine entity number; `units` are unit keys */
export interface ImportPart {
    key: number;
    units: number[];
    /** Present when all the groups in this section have the same modeled signature. */
    copies?: number;
}

/** A terminal item and the whole units needed for its production and route. */
export interface ImportProduct {
    item: ItemRef;
    units: number[];
    /** A reason the current re-import could not keep the choice. */
    unavailable?: "route" | "rate";
}

/** A lane of the cut where items enter (`takes`) or leave (`drops`) the selection */
export interface ImportCutLane {
    /** The first piece of the belt line */
    line: number;
    /** The line's "Belt N" of the whole paste */
    place: number;
    /** The transport line, 1 or 2, as the dialog numbers it */
    lane: 1 | 2;
    /** The item of the lane, null while its item is asked or the lane is empty. */
    item: ItemRef | null;
    /** Present, and true, where the lane is settled empty: answered with nothing, or no question asks its item and no wired drop reaches it */
    empty?: true;
    /** Present when this blank lane is reached by ore from a drill with an open question. */
    awaits_drill_ore?: true;
    role: "takes" | "drops";
    /** The items a second of that lane at its belt type and the research */
    capacity: number;
    /**
     * `lane-supply:<line>:<lane>`, only for a `takes` lane whose item is known and that a selected pickup's own filters let
     * through: not while its item waits for an answer, not for an empty lane, not for a near lane whose item the pickup blocks
     */
    supply_key?: string;
    /** True for a `drops` lane that carries the setpoint's item */
    target: boolean;
    /** Terminal output lanes reached from a walked `drops` cut lane, sorted by belt place then physical lane. */
    terminal_lanes?: { place: number; lane: number; capacity: number }[];
}

/** A lane that is imported with one item while the whole blueprint drops others onto it too */
export interface SharedLane {
    /** The first piece of the belt line */
    line: number;
    /** The line's "Belt N" of the whole paste */
    place: number;
    lane: 1 | 2;
    /** The item the lane is imported with, the only one the clock counts */
    item: ItemRef;
    /** Sorted; at least one */
    others: ItemRef[];
}

/** A lane imported with stacks of 1 under any research, since all that feeds it in the blueprint lays single items */
export interface SingleItemLane {
    /** The first piece of the belt line */
    line: number;
    /** The line's "Belt N" of the whole paste */
    place: number;
    lane: 1 | 2;
    /** The prototype names of what feeds it, sorted; at least one */
    feeders: string[];
}

/** A supply belt or chest of the chosen section that left-out machines also take from, feed, or reach */
export type SharedSupply =
    | {
        kind: "belt";
        /** The first piece of the belt line */
        line: number;
        /** The line's "Belt N" of the whole paste */
        place: number;
        /**
         * How left-out machines touch this belt's supply:
         * - `takes`: only direct takers on this belt line
         * - `upstream`: takers on an upstream belt, another branch of an upstream splitter, or an upstream linked chest
         * - `feeds`: left-out machines feeding this belt
         * - `both`: a mix of feeding and taking, or both direct and upstream taking
         */
        way: "takes" | "upstream" | "feeds" | "both";
        /** Blueprint entity numbers of the left-out machines, sorted; at least one */
        machines: number[];
        /** Present when the link is only possible (e.g. an open circuit recipe, unknown chest requests, or quality modules) */
        possible?: true;
    }
    | {
        kind: "chest";
        /** Blueprint entity number of the section's supply chest */
        entity_number: number;
        /** How left-out machines reach this chest */
        way: "logistic" | "linked";
        /** Blueprint entity numbers of the left-out machines, sorted; at least one */
        machines: number[];
        /** Present when the link is only possible (e.g. an open circuit recipe, unknown chest requests, or quality modules) */
        possible?: true;
    };

/** What a selection took, as the engine normalised it */
export interface ImportSelection {
    /** The selected terminal item, even where it takes all the units of the paste. */
    product?: ItemRef;
    /** Unit keys, sorted */
    units: number[];
    /** Keys of the parts those units belong to; more than one where the selection crossed parts */
    parts: number[];
    /** The lanes where items enter or leave the selection; a lane that keeps a dropper and a taker is internal and is not listed */
    lanes: ImportCutLane[];
}

/** A machine whose recipe the game data does not have, and the original blueprint numbers used to check a cut. */
type UnknownRecipeCause = {
    code: "unknown-recipe";
    recipe: string;
    entity_number: number;
    dependencies: number[];
    unresolved: number[];
};

export type PasteFilterCause = {
    code: "filter-comparator" | "filter-quality";
    entity_number: number;
    index: number;
    item: string;
    quality: string;
    comparator?: string;
    mode: "whitelist" | "blacklist";
};

/** Each listed belt piece retains both independently established feeds. */
export type MixedLaneCause = {
    code: "mixed-quality-lane";
    entity_number: number;
    lane: 1 | 2;
    items: ItemRef[];
    pieces: number[];
};

type PasteCause = UnknownRecipeCause | PasteFilterCause | MixedLaneCause;

/** An inserter left out because its pickup or drop reaches empty ground. */
export interface GroundInserter {
    entity_number: number;
    name: string;
    quality?: string;
    /** Blueprint centre and hand endpoints, in tiles. */
    position: Point;
    pickup: Point;
    drop: Point;
    end: "drop" | "pickup" | "both";
    /** Another inserter uses the same tile at its opposite end. */
    chained: boolean;
    /** The imported row at the non-ground end in this view of the paste. */
    connected?: { list: ImportList; id: number };
}

/** The lists and layout of the whole paste, kept where a selection is cut */
export interface ImportWhole {
    machines: MachineConfiguration[];
    drills: MiningDrillConfig[];
    inserters: InserterConfig[];
    belts: BeltConfig[];
    chests: ChestConfig[];
    ground_inserters?: GroundInserter[];
    layout: ImportLayout;
    entities: ImportEntity[];
    paste_causes: PasteCause[];
    /** The whole paste's own output lines and the item they were walked for (see `ImportBuild`) */
    output_lines: OutputLines | null;
    output_lines_item: ItemRef | null;
    unsourced_chests?: UnsourcedChest[];
    fluid_topology?: ImportBuild["fluid_topology"];
    /** Blueprint entity numbers of wired recipe-setting machines without a chosen recipe across the whole paste. */
    missing_circuit_recipes?: number[];
}

export interface UnsourcedChest {
    entity_number: number;
    kind: "sourced" | "nothing";
    reason?: ContainerSupplyReason;
    source_entity?: number;
}

export type RequesterBlocker = { entity_number: number } & (
    | { reason: "quality"; item: string; quality: string }
    | { reason: "circuit" | "inexact" | "incoming" }
);

/**
 * A rocket silo set to "Automatic requests from space platforms", by its blueprint number, and the rows of the inserters and
 * drills that bring it cargo: the game keeps that cargo out. Its rocket part ingredients still go in.
 */
export interface SiloBlocker {
    entity_number: number;
    inserters: number[];
    drills: number[];
}

/** A stated value that contradicts what the blueprint proves; the value stays visible and the clock stops with this reason. */
export interface StatedContradiction {
    entity_number: number;
    lane?: 1 | 2;
    field: "stack_size" | "item" | "fuel";
    value: number | ItemRef | null;
    reason: string;
}

export interface ImportBuild {
    kind: "build";
    /** Apply causes and their evidence from the whole paste, even in a cut view. */
    paste_causes: PasteCause[];
    /** Stated values that contradict what the blueprint proves; absent when there are none. */
    stated_contradictions?: StatedContradiction[];
    /** Blueprint entity numbers of wired recipe-setting machines without a chosen recipe that belong to this view (the chosen section, or the whole paste). */
    missing_circuit_recipes?: number[];
    /** Whole-paste choices stay editable after an answer or a change of section. */
    circuit_recipe_choices?: { entity_number: number; options: string[]; blueprint_recipe?: RecipeRef }[];
    /** Requester chests whose affected routes cannot be modelled in this selection. */
    requester_blockers?: RequesterBlocker[];
    /** Rocket silos of this selection whose cargo the build cannot load, by entity number; absent where there is none */
    silo_blockers?: SiloBlocker[];
    /** Containers of this selection that inserters empty and that have no supply, by entity number; absent where there is none */
    unsourced_chests?: UnsourcedChest[];
    /** The five lists, in the configuration's own types, each sorted by id. In a saved build each is in the order of the entity numbers, whatever the ids are. */
    machines: MachineConfiguration[];
    drills: MiningDrillConfig[];
    inserters: InserterConfig[];
    belts: BeltConfig[];
    chests: ChestConfig[];
    ground_inserters?: GroundInserter[];
    /** The setpoint the machines suggest; null while a product choice is needed or no final product is suggested. */
    suggested_target: SuggestedTarget | null;
    /** Why a selection with only one fluid recipe cannot suggest its product. */
    setpoint_refusal?: import("../config/setpoint-refusal").SetpointReason;
    /**
     * The output lines of the build (config/output-lines.ts), walked from the drops of `output_lines_item`: written only
     * where an output drop side-loads or a marked drop falls back; null where not
     */
    output_lines: OutputLines | null;
    /** The item the output lines were walked for: the setpoint's, else the one the machines suggest; null with no section */
    output_lines_item: ItemRef | null;
    fluid_products?: ItemRef[];
    fluid_topology?: import("../config/fluid-topology").FluidTopology;
    /** The step from one copy to the next, where the paste shows copies at one spacing */
    copy_offset: { x: number; y: number } | null;
    research: ResearchBlock;
    /** By kind, then entity number, then lane */
    questions: ImportQuestion[];
    /** By entity number, then code, then lane, then field */
    notes: ImportNote[];
    /** What the blueprint holds that the import reads, by kind in the order of `READ_KINDS`; no answer changes it */
    read: { name: ReadKind; count: number }[];
    /** The entities the import does not read, by prototype name */
    ignored: { name: string; count: number }[];
    layout: ImportLayout;
    /** By line, then lane, of this view of the paste; absent where no lane is shared */
    shared_lanes?: SharedLane[];
    /** By line, then lane, of this view of the paste; absent where there is none */
    single_item_lanes?: SingleItemLane[];
    /** Supply belts and chests of the chosen section touched by left-out machines; absent for the whole paste or where none is shared */
    shared_supply?: SharedSupply[];
    /** The accepted entries of the blueprint, by entity number: what the notes and questions name them by */
    entities: ImportEntity[];
    /** By list (machines, drills, chests), then id */
    speeds: ImportSpeed[];
    /** The units in selectable parts of the whole paste; both empty where fewer than two parts have a machine row */
    units: ImportUnit[];
    parts: ImportPart[];
    /** Product choices of the manual scope when one is selected, otherwise of the whole paste. */
    products?: ImportProduct[];
    /** Null for the whole paste */
    selection: ImportSelection | null;
    /** The entity numbers a selection or product took out of the paste, sorted, those of units not on offer included; empty for the whole paste */
    removed_entities: number[];
    /** Null for the whole paste; with a selection, every other field is the cut's and this holds the whole paste's lists */
    whole: ImportWhole | null;
}

export type ImportOutcome = { kind: "problem"; problem: ImportProblem; entity_number?: number } | ImportBuild;
