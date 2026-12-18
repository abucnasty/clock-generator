import { recipeLabel, type RecipeRef } from "../data/item-ref";
import { itemLabel } from "../data/item-ref";
import { sameItem, type ItemRef } from "../data/item-ref";
import { rateText, type SetpointRate } from "./setpoint-rate";
import { ZodError } from "zod";
import { chestName, type ChestType } from "../common/entity-types";
import { placedChestInSentence, textWords, type BuildToName } from "../crafting/entity-name";
import { setpointReasonOf, type SetpointReason } from "./setpoint-refusal";

/**
 * Represents a single validation error with user-friendly details.
 */
export interface ConfigValidationIssue {
    /** The path to the invalid field (e.g., "machines[0].productivity") */
    path: string;
    /** User-friendly error message */
    message: string;
    /** Expected type or value */
    expected?: string;
    /** Actual value received */
    received?: unknown;
    /** Why the engine refused a setpoint (its code and data), for the page to word; `message` is its technical string */
    reason?: SetpointReason;
    /** The message names what is wrong itself, in the user's words: it is said without its path */
    standalone?: true;
}

/**
 * What the generator does not model yet, by the `type` a config or a sidecar export names for it. A config naming one
 * of these is refused with the reason, not with the list of types it takes.
 */
export const NOT_SUPPORTED_YET: Readonly<Record<string, string>> = {
    "rocket-silo": "a rocket silo as a machine, crafting rocket parts and launching, is not modelled; "
        + "a rocket silo is taken as a chest: list it under `chests` with type \"rocket-silo\"",
    "lab": "labs are not modelled: they consume no recipe",
};

/** The refusal of a build whose target product passes through more than one container on its way out */
export const CONTAINER_OUTPUT_PATH_REFUSAL = "the target product passes through more than one container on its way out of the build, "
    + "which is not modelled yet: the generator models a product taken out of the machine "
    + "that makes it, or out of the one container that machine's inserters put it into";

/**
 * What the generator leaves out on purpose, not for a later version. A config or capture naming one of these is refused
 * with the reason, never modelled as the nearest thing the generator does support.
 */
export const OUT_OF_SCOPE = {
    side_loaded_pickup: "picking up from a belt tile that another belt side-loads onto, as one stream or two merging, is out of scope, "
        + "as splitters are: the generator models a belt that runs straight onto the pickup tile, an underground endpoint "
        + "and an over-the-hood pickup",
    splitter_pickup: "picking up from a splitter is out of scope",
} as const;

/** The refusal of a field that only a side-loaded pickup has */
export function sideLoadedPickupRefusal(field: string): string {
    return `\`${field}\` is refused: ${OUT_OF_SCOPE.side_loaded_pickup}`;
}

function formatPath(path_array: readonly (string | number)[]): string {
    return path_array.length > 0
        ? path_array.map((p: string | number, i: number) =>
            typeof p === "number" ? `[${p}]` : (i === 0 ? String(p) : `.${String(p)}`)
          ).join("")
        : "(root)";
}

function valueAt(input: unknown, path_array: readonly (string | number)[]): unknown {
    let value: unknown = input;
    for (const step of path_array) {
        if (value === null || typeof value !== "object") {
            return undefined;
        }
        value = (value as Record<string | number, unknown>)[step];
    }
    return value;
}

/**
 * Custom error class for configuration validation failures.
 * Wraps Zod errors with user-friendly field-level messages.
 */
export class ConfigValidationError extends Error {
    public readonly issues: ConfigValidationIssue[];
    public readonly zod_error: ZodError;

    /** `input` is the config that failed, when known: the value at an issue's path is then named in the message */
    constructor(zod_error: ZodError, input?: unknown) {
        const issues = ConfigValidationError.formatZodIssues(zod_error.issues, input);
        const message = ConfigValidationError.formatErrorMessage(issues);
        
        super(message);
        this.name = "ConfigValidationError";
        this.issues = issues;
        this.zod_error = zod_error;
    }

    /**
     * Convert Zod issues to user-friendly validation issues.
     */
    private static formatZodIssues(zod_issues: readonly any[], input?: unknown): ConfigValidationIssue[] {
        return zod_issues.map((issue) => {
            const path_array = issue.path ?? [];
            const received = input === undefined ? undefined : valueAt(input, path_array);
            const unsupported = path_array[path_array.length - 1] === "type" && typeof received === "string" && Object.prototype.hasOwnProperty.call(NOT_SUPPORTED_YET, received) ? NOT_SUPPORTED_YET[received] : undefined;
            if (unsupported !== undefined) {
                // an entity the generator knows of and does not support yet: say so, instead of listing what it takes
                return { path: formatPath(path_array), message: `${JSON.stringify(received)} is not supported yet: ${unsupported}`, received };
            }
            const path = formatPath(path_array);

            const formatted_issue: ConfigValidationIssue = {
                path,
                message: issue.message ?? "Invalid value"
            };
            if (issue.code === "custom" && issue.params?.standalone === true) formatted_issue.standalone = true;
            const reason = issue.code === "custom" ? setpointReasonOf(issue.params?.reason) : undefined;
            if (reason !== undefined) {
                formatted_issue.reason = reason;
            }

            // Extract expected/received info when available
            if ("expected" in issue) {
                if (Array.isArray(issue.expected)) {
                    formatted_issue.expected = `one of: ${issue.expected.join(", ")}`;
                } else {
                    formatted_issue.expected = String(issue.expected);
                }
            }
            
            if ("received" in issue) {
                formatted_issue.received = issue.received;
            }

            // Handle specific issue codes
            const code = issue.code;
            if (code === "too_small" && "minimum" in issue) {
                const op = issue.inclusive ? ">=" : ">";
                formatted_issue.expected = `value ${op} ${issue.minimum}`;
            } else if (code === "too_big" && "maximum" in issue) {
                const op = issue.inclusive ? "<=" : "<";
                formatted_issue.expected = `value ${op} ${issue.maximum}`;
            }

            return formatted_issue;
        });
    }

    /**
     * Format issues into a human-readable error message.
     */
    private static formatErrorMessage(issues: ConfigValidationIssue[]): string {
        if (issues.length === 0) {
            return "Configuration validation failed";
        }

        if (issues.length === 1) {
            const issue = issues[0];
            if (issue.standalone) return issue.message;
            let msg = `Configuration check failed at '${issue.path}': ${issue.message}`;
            if (issue.expected) {
                msg += ` (expected ${issue.expected}`;
                if (issue.received !== undefined) {
                    msg += `, received ${JSON.stringify(issue.received)}`;
                }
                msg += ")";
            }
            return msg;
        }

        const lines = [
            `Configuration check failed with ${issues.length} errors:`
        ];

        for (const issue of issues) {
            let line = issue.standalone ? `  - ${issue.message}` : `  - ${issue.path}: ${issue.message}`;
            if (issue.expected) {
                line += ` (expected ${issue.expected}`;
                if (issue.received !== undefined) {
                    line += `, received ${JSON.stringify(issue.received)}`;
                }
                line += ")";
            }
            lines.push(line);
        }

        return lines.join("\n");
    }

    /**
     * Get a formatted string representation of all issues.
     */
    public getFormattedIssues(): string {
        return this.issues.map(issue => {
            let str = `${issue.path}: ${issue.message}`;
            if (issue.expected) {
                str += ` (expected ${issue.expected}`;
                if (issue.received !== undefined) {
                    str += `, received ${JSON.stringify(issue.received)}`;
                }
                str += ")";
            }
            return str;
        }).join("\n");
    }
}

// ============================================================================
// Inserter Coverage Validation Types
// ============================================================================

export type InserterCoverageIssueKind = 'missing_input_inserter' | 'missing_output_inserter';

export type InserterFixOption =
    | { type: 'existing_connection'; endpoint_type: 'machine' | 'belt' | 'chest'; endpoint_id: number; item_name: ItemRef }
    | { type: 'review_filters'; inserter_id: number; item_name: ItemRef }
    | { type: 'machine_to_machine'; source_machine_id: number; item_name: ItemRef }
    | { type: 'fill_empty_lane'; belt_id: number; item_name: ItemRef }
    | { type: 'new_belt'; item_name: ItemRef }
    | { type: 'infinity_chest'; item_name: ItemRef };

export interface InserterCoverageIssue {
    kind: InserterCoverageIssueKind;
    machine_id: number;
    recipe: RecipeRef;
    item_name: ItemRef;
    is_fuel?: boolean;
    fix_options: InserterFixOption[];
}

export class InserterCoverageError extends Error {
    public readonly issues: InserterCoverageIssue[];

    constructor(issues: InserterCoverageIssue[]) {
        const message = InserterCoverageError.formatMessage(issues);
        super(message);
        this.name = 'InserterCoverageError';
        this.issues = issues;
    }

    private static formatMessage(issues: InserterCoverageIssue[]): string {
        const lines = [
            `Missing inserter coverage (${issues.length} issue${issues.length === 1 ? '' : 's'}):`
        ];
        for (const issue of issues) {
            const dir = issue.kind === 'missing_input_inserter' ? 'input' : 'output';
            lines.push(
                `  - Machine ${issue.machine_id} (${recipeLabel(issue.recipe)}): missing ${dir} inserter for '${itemLabel(issue.item_name)}'`
            );
        }
        return lines.join('\n');
    }
}

// ============================================================================
// Belt pickup into something it cannot drop into
// ============================================================================

/** One inserter that takes from a belt and drops where a belt pickup cannot: onto a belt, or into a chest other than a plain chest */
export interface BeltPickupSinkInserter {
    inserter_id: number;
    belt_id: number;
    /** What the inserter drops into: a chest, or a belt */
    sink: { type: 'chest' | 'belt'; id: number };
    /**
     * Why the inserter is refused, where it is not the sink itself: an infinity chest that removes unfiltered items, or
     * that has filters; or `items`, a chest a belt pickup can drop into that the inserter would give more than its one
     * item, or an item other than its own. Left out for any other sink.
     */
    reason?: 'removes' | 'filters' | 'items' | 'blacklist-empty' | 'silo-recipe' | 'silo-cargo-unproven';
    /** An idle pickup whose repair is to remove the inserter, leaving the infinity chest as set. */
    idle?: { belt_empty: boolean; setting: 'removes' | 'filters' };
    /**
     * For `items`, what the chest holds: one item (`holds`), the two or more items its belt pickups give an infinity chest
     * (`several`), none set on a chest of one item (`unset`), or none at all for an empty infinity chest whose belt pickups'
     * filters name only items their belts do not carry (`no-item`)
     */
    chest_kind?: 'holds' | 'several' | 'unset' | 'no-item';
    /** For `items` or `blacklist-empty`, the chest's one item, or null */
    chest_item?: ItemRef | null;
    /** For `items`, the items that reach the chest */
    chest_items?: ItemRef[];
    /** For `items`, the items the inserter's belt carries, each once */
    belt_items?: ItemRef[];
    /** For `items`, the inserter's whitelist, or null without one */
    whitelist?: ItemRef[] | null;
    /** For `items`, set when the inserter's filter mode is a blacklist, with filters or without: its fix sets a whitelist */
    blacklist?: boolean;
    /** For `items` into a chest of no item, the other inserters that take from a belt into the chest: none of them moves an item */
    idle_arms?: number[];
    /** For `items` into a chest of no item, set when an inserter that takes from no belt drops into the chest */
    chest_fed?: boolean;
    /**
     * For `items` into a chest of one item that the inserter's belt does not carry: set when another inserter the text names
     * takes from the same belt and its fix leaves its filters as they are. Putting the item on the belt would give that
     * inserter a second item, so the fix moves this inserter or removes it.
     */
    no_put?: boolean;
    /**
     * For `several` once a chest's fix is followed: the one item of those that reach the chest that the inserters taking
     * from the chest need (their whitelists, or else the recipes of the machines they feed). The fix names it alone.
     */
    consumer_item?: ItemRef;
    /** For `removes`, set when the chest also has filter rows: its fix clears them too */
    also_filters?: boolean;
    /**
     * For `removes` and `filters`, the inserter's refusal for its items once the chest is fixed (removal off, no filter
     * rows), said in the same text so that the fixes, followed, clear the refusal
     */
    then?: Omit<BeltPickupSinkInserter, 'inserter_id' | 'belt_id' | 'sink' | 'then' | 'also_filters'>;
}

/**
 * Whether the items fix of an inserter leaves its filters as they are: a chest with no item set, the inserter alone into
 * it, and its belt carrying the one item it moves, so the fix sets the chest's item only. Every other items fix sets the
 * inserter's filters, moves it or removes it.
 */
export function itemsFixKeepsFilters(it: BeltPickupSinkInserter): boolean {
    const belt = it.belt_items ?? [];
    const moves = it.whitelist ?? belt;
    return it.chest_kind === 'unset' && !it.blacklist && moves.length === 1 && belt.some(item => sameItem(item, moves[0]));
}

/** The words of the rule that a belt pickup into a chest moves one item */
const ONE_ITEM = {
    rule: 'A belt pickup into a chest moves one item, so this build cannot be clocked.',
    mixed: 'A belt pickup into a chest moves one item.',
} as const;

/**
 * The route appositive and the fixes of the inserters refused for the items they would move into a chest. Filters choose
 * only among the items an inserter's own belt carries, so a fix that sets them names an item of that belt; where the belt
 * carries none of the chest's item, the fix changes the supply and sets the filters too. A chest of no one item that two or
 * more inserters reach gets one fix for the chest: which item stays is the user's choice. Each fix, followed, clears the
 * refusal; an inserter whose filters are a blacklist is told to set a whitelist.
 */
const oneItemTexts = (nameOf: (sink: BeltPickupSinkInserter['sink']) => string) => {
    const words = textWords();
    const item = (id: ItemRef) => words.item(id);
    const items = (ids: readonly ItemRef[]) => listed(ids.map(item));
    const oneOf = (ids: readonly ItemRef[]) => ids.length === 1 ? item(ids[0]) : `one of ${items(ids)}`;
    const filtersTo = (it: BeltPickupSinkInserter) => it.blacklist ? 'to a whitelist of' : 'to';
    const appositive = (it: BeltPickupSinkInserter, alone: boolean) => {
        switch (it.chest_kind) {
            case 'holds': return `, which holds ${item(it.chest_item!)}`;
            case 'several': return `, which gets ${items(it.chest_items!)}`;
            case 'unset': return ', which has no item set';
            default:
                if (it.blacklist) return ", which gets no item through this inserter's blacklist";
                return alone ? `, which gets no item: the filters of Inserter ${it.inserter_id} name ${items(it.whitelist ?? [])}, and `
                    + `Belt ${it.belt_id} carries ${it.belt_items!.length === 0 ? 'no item' : items(it.belt_items!)}` : ', which gets no item';
        }
    };
    /**
     * The fix of an inserter whose belt does not carry the item it should move: the item on the belt, with the filters and
     * the chest's item that let only that item through, or the inserter removed. Filters choose among what the belt
     * carries, so an item put beside another, or a move to a belt of two items, keeps the refusal without them.
     */
    const supply = (it: BeltPickupSinkInserter, chest: string): string => {
        // an infinity chest of no item keeps nothing once this inserter is removed: the belt pickups into it that move nothing go
        // with it, and what else drops into it needs removal on
        const removed = [it.inserter_id, ...(it.idle_arms ?? [])].sort((a, b) => a - b);
        const remove_only = `remove ${removed.length === 1 ? 'Inserter' : 'Inserters'} ${listed(removed)}`
            + `${it.chest_fed ? `${removed.length === 1 ? '' : ','} and turn on "Remove unfiltered items" on ${chest}` : ''}.`;
        const remove = `; or ${remove_only}`;
        if (it.chest_kind === 'holds') {
            const put = item(it.chest_item!);
            if (it.no_put) {
                return `Move Inserter ${it.inserter_id} to a belt that carries ${put}, and set the filters of Inserter ${it.inserter_id} `
                    + `${filtersTo(it)} ${put} only${remove}`;
            }
            return `Put ${put} on Belt ${it.belt_id} or move Inserter ${it.inserter_id} to a belt that carries it, `
                + `and set the filters of Inserter ${it.inserter_id} ${filtersTo(it)} ${put} only${remove}`;
        }
        // a belt that carries no item: what the inserter moves is its whitelist
        const moves = it.whitelist ?? [];
        if (moves.length === 1) {
            return it.chest_kind === 'unset' ? `Put ${item(moves[0])} on Belt ${it.belt_id}, and set the item of ${chest} to ${item(moves[0])}${remove}`
                : `Put ${item(moves[0])} on Belt ${it.belt_id}, or ${remove_only}`;
        }
        return `Put ${oneOf(moves)} on Belt ${it.belt_id}, ${it.chest_kind === 'unset' ? `set the item of ${chest} to that item, and ` : 'and '}`
            + `set the filters of Inserter ${it.inserter_id} ${filtersTo(it)} that item only${remove}`;
    };
    /**
     * The fix of one inserter: a sentence, or a filter fix as an object of `filters`, the words after "Set the filters of
     * Inserter N", and `id`, the inserter's id, so that the filter fixes of one item join
     */
    const fixOf = (it: BeltPickupSinkInserter): string | { filters: string; id: number } => {
        const belt = it.belt_items!;
        const moves = it.whitelist ?? belt;
        switch (it.chest_kind) {
            case 'holds':
                return belt.some(entry => sameItem(entry, it.chest_item)) ? { filters: `${filtersTo(it)} ${item(it.chest_item!)} only.`, id: it.inserter_id }
                    : supply(it, nameOf(it.sink));
            case 'several':
                // the item the chest's consumers need, where they need one: another would leave them unfed
                return it.consumer_item !== undefined ? { filters: `${filtersTo(it)} ${item(it.consumer_item)} only.`, id: it.inserter_id }
                    : `Set the filters of Inserter ${it.inserter_id} ${filtersTo(it)} ${oneOf(belt)}.`;
            case 'unset':
                if (belt.length === 0) return supply(it, nameOf(it.sink));
                if (itemsFixKeepsFilters(it)) return `Set the item of ${nameOf(it.sink)} to ${item(moves[0])}.`;
                if (belt.length === 1) return `Set the item of ${nameOf(it.sink)} to ${item(belt[0])}, and the filters of Inserter ${it.inserter_id} ${filtersTo(it)} ${item(belt[0])} only.`;
                return `Set the item of ${nameOf(it.sink)} to ${oneOf(belt)}, and the filters of Inserter ${it.inserter_id} ${filtersTo(it)} that item.`;
            default:
                if (belt.length === 0) return supply(it, nameOf(it.sink));
                return belt.length === 1 ? { filters: `${filtersTo(it)} ${item(belt[0])} only.`, id: it.inserter_id }
                    : `Set the filters of Inserter ${it.inserter_id} ${filtersTo(it)} ${oneOf(belt)}.`;
        }
    };
    /**
     * The fixes of the inserters, in the order they are named, with those of one filter fix joined, and one fix for a chest
     * of no one item that two or more of them reach: every one of them gets a whitelist of the chosen item, so that none
     * moves another item, wherever it takes from
     */
    const fixes = (all: BeltPickupSinkInserter[]): string[] => {
        const out: (string | { filters: string; ids: number[] })[] = [];
        const chests = new Set<number>();
        for (const it of all) {
            const sharing = all.filter(other => other.sink.id === it.sink.id);
            if (it.chest_kind !== 'holds' && sharing.length > 1) {
                if (chests.has(it.sink.id)) continue;
                chests.add(it.sink.id);
                const ids = listed(sharing.map(other => String(other.inserter_id)));
                const to = sharing.some(other => other.blacklist) ? 'to a whitelist of' : 'to';
                // a chest whose consumers need one item gets that item
                const needed = it.consumer_item !== undefined && sharing.every(other => sameItem(other.consumer_item, it.consumer_item)) ? item(it.consumer_item) : null;
                const lead = it.chest_kind === 'unset' ? `Set the item of ${nameOf(it.sink)}, and let only that item reach it`
                    : needed !== null ? `Let only ${needed} reach ${nameOf(it.sink)}` : `Let one item reach ${nameOf(it.sink)}`;
                out.push(`${lead}: set the filters of Inserters ${ids} ${to} ${needed ?? 'that item'} only, and move or remove those whose belts do not carry it.`);
                continue;
            }
            const fix = fixOf(it);
            if (typeof fix === 'string') { out.push(fix); continue; }
            const joined = out.find((other): other is { filters: string; ids: number[] } => typeof other !== 'string' && other.filters === fix.filters);
            if (joined) joined.ids.push(fix.id);
            else out.push({ filters: fix.filters, ids: [fix.id] });
        }
        return out.map(fix => typeof fix === 'string' ? fix
            : `Set the filters of Inserter${fix.ids.length === 1 ? '' : 's'} ${listed(fix.ids)} ${fix.filters}`);
    };
    return { appositive, fixes };
};

/** The words each reason adds to an inserter's route, its rule and the fix of its chests */
const SINK_REASONS = {
    removes: {
        route: ', an infinity chest that removes unfiltered items',
        rule: 'A belt pickup can drop into an infinity chest only when the chest keeps the items, so this build cannot be clocked.',
        mixed: 'A belt pickup can drop into an infinity chest only when the chest keeps the items.',
        fix: (chests: string) => `Turn off "Remove unfiltered items" on ${chests}.`,
    },
    filters: {
        route: ', an infinity chest with filters',
        rule: 'A belt pickup can drop into an infinity chest only when the chest has no filters, so this build cannot be clocked.',
        mixed: 'A belt pickup can drop into an infinity chest only when the chest has no filters.',
        fix: (chests: string) => `Clear the filters of ${chests}.`,
    },
} as const;

const SILO_SINK_REASONS = {
    'silo-recipe': "This inserter feeds the rocket silo's recipe. Only cargo loading from a belt is clocked.",
    'silo-cargo-unproven': "This belt pickup into rocket cargo is not supported.",
} as const;

/**
 * A build has an inserter that takes from a belt and drops where a belt pickup cannot (onto a belt, or into a chest other
 * than a plain chest), which the generator does not clock. Thrown before any simulation (config/inserter-scope.ts) and
 * names every such inserter by its id. Inserters that all drop onto a belt get the belt's text; any other list gets the
 * text of what a belt pickup can drop into. An inserter that would move an item other than its chest's one item into a
 * chest a belt pickup can drop into names that item, or the items that reach the chest, and the fix.
 */
export class BeltPickupSinkError extends Error {
    public readonly inserters: BeltPickupSinkInserter[];
    /** The ids of the inserters, in the config's order */
    public readonly inserter_ids: number[];

    constructor(inserters: BeltPickupSinkInserter[], chests: readonly { id: number; type: ChestType }[] = []) {
        super(BeltPickupSinkError.formatMessage(inserters, chests));
        this.name = 'BeltPickupSinkError';
        this.inserters = inserters;
        this.inserter_ids = inserters.map(it => it.inserter_id);
    }

    private static formatMessage(inserters: BeltPickupSinkInserter[], chests: readonly { id: number; type: ChestType }[]): string {
        const nameOf = (sink: BeltPickupSinkInserter['sink']) => chestName(chests.find(chest => chest.id === sink.id)?.type, sink.id);
        const starved = inserters.filter(it => it.reason === 'blacklist-empty');
        if (starved.length > 0) {
            const texts = starved.map(it => `Inserter ${it.inserter_id} takes from Belt ${it.belt_id} and drops into ${nameOf(it.sink)}. `
                + `Its blacklist excludes every item on Belt ${it.belt_id}. Remove ${textWords().item(it.chest_item!)} from Inserter ${it.inserter_id}'s blacklist.`);
            const others = inserters.filter(it => it.reason !== 'blacklist-empty');
            if (others.length > 0) texts.unshift(BeltPickupSinkError.formatMessage(others, chests));
            return texts.join(' ');
        }
        const idle = inserters.flatMap(it => {
            if (it.idle === undefined) return [];
            const why = it.idle.belt_empty ? `Belt ${it.belt_id} has no item set` : `its filters leave out every item on Belt ${it.belt_id}`;
            const setting = it.idle.setting === 'removes' ? 'removes unfiltered items' : 'has filters set';
            return [`Inserter ${it.inserter_id} picks up nothing: ${why}. ${nameOf(it.sink)} ${setting}, so this build cannot be clocked. `
                + `Remove Inserter ${it.inserter_id}.`];
        });
        if (idle.length > 0) {
            const others = inserters.filter(it => it.idle === undefined);
            if (others.length > 0) idle.unshift(BeltPickupSinkError.formatMessage(others, chests));
            return idle.join(' ');
        }
        const one_item = oneItemTexts(nameOf);
        const route = (it: BeltPickupSinkInserter, alone = false) => {
            const { belt_id, sink, reason } = it;
            const drop = sink.type === 'belt' ? `onto Belt ${sink.id}` : `into ${nameOf(sink)}`;
            const appositive = reason === 'items' ? one_item.appositive(it, alone)
                : reason === 'removes' || reason === 'filters' ? `${SINK_REASONS[reason].route}${it.also_filters ? ' and has filters' : ''}` : '';
            return `takes from Belt ${belt_id} and drops ${drop}${appositive}`;
        };
        const ruleOf = (all: BeltPickupSinkInserter[]) => all.every(it => it.sink.type === 'belt')
            ? 'Taking from a belt onto a belt is not supported, so this build cannot be clocked.'
            : 'A belt pickup can drop into a machine or into a plain chest, and nowhere else, so this build cannot be clocked.';
        // the rules of a list with a reason, each a sentence of its own, and the verdict said once after them
        const mixedRuleOf = (all: BeltPickupSinkInserter[]) => all.every(it => it.sink.type === 'belt')
            ? 'Taking from a belt onto a belt is not supported.' : 'A belt pickup can drop into a machine or into a plain chest.';
        const fix = 'drop into a machine or into a plain chest.';
        const ids = (all: BeltPickupSinkInserter[]) => listed(all.map(it => String(it.inserter_id)));
        // a list with an inserter refused for its items does not all drop where a belt pickup cannot, so it opens neutrally
        const opening = (onto_belts: boolean) => `Inserters ${ids(inserters)} take from a belt`
            + `${inserters.some(it => it.reason === 'items' || it.reason === 'silo-recipe' || it.reason === 'silo-cargo-unproven')
                ? '' : ` and ${onto_belts ? 'drop onto a belt' : 'drop into something a belt pickup cannot drop into'}`}: `
            + `${inserters.map(it => `Inserter ${it.inserter_id} ${route(it)}`).join('; ')}.`;
        if (inserters.every(it => it.reason === 'items')) {
            if (inserters.length === 1) {
                return `Inserter ${inserters[0].inserter_id} ${route(inserters[0], true)}. ${ONE_ITEM.rule} ${one_item.fixes(inserters).join(' ')}`;
            }
            return `${opening(false)} ${ONE_ITEM.rule} ${one_item.fixes(inserters).join(' ')}`;
        }
        if (inserters.every(it => it.reason === undefined)) {
            if (inserters.length === 1) {
                return `Inserter ${inserters[0].inserter_id} ${route(inserters[0])}. ${ruleOf(inserters)} Make that inserter ${fix}`;
            }
            return `${opening(inserters.every(it => it.sink.type === 'belt'))} ${ruleOf(inserters)} Make each of them ${fix}`;
        }
        // with a reason: one inserter keeps its reason's sentence; a list, or one inserter with more than one rule, states each
        // rule once, in the order chest or belt, removes, filters, items, says once that the build cannot be clocked, then gives
        // the fixes in the same order. The refusal for its items that an inserter keeps once its chest is fixed is an items fix.
        const single = inserters.length === 1 && inserters[0].then === undefined && !inserters[0].also_filters ? inserters[0].reason : undefined;
        if (single === 'silo-recipe' || single === 'silo-cargo-unproven') {
            return `Inserter ${inserters[0].inserter_id} ${route(inserters[0])}. ${SILO_SINK_REASONS[single]}`;
        }
        if (single === 'removes' || single === 'filters') {
            const chest = nameOf(inserters[0].sink);
            return `Inserter ${inserters[0].inserter_id} ${route(inserters[0])}. ${SINK_REASONS[single].rule} ${SINK_REASONS[single].fix(chest)}`;
        }
        const rules: string[] = [];
        const fixes: string[] = [];
        const plain = inserters.filter(it => it.reason === undefined);
        if (plain.length > 0) {
            rules.push(mixedRuleOf(plain));
            fixes.push(`Make ${plain.length === 1 ? 'Inserter' : 'Inserters'} ${ids(plain)} ${fix}`);
        }
        for (const reason of ['removes', 'filters'] as const) {
            const named = inserters.filter(it => it.reason === reason || (reason === 'filters' && it.also_filters));
            if (named.length === 0) continue;
            rules.push(SINK_REASONS[reason].mixed);
            fixes.push(SINK_REASONS[reason].fix(listed([...new Set(named.map(it => nameOf(it.sink)))])));
        }
        for (const it of inserters) {
            if (it.reason === 'silo-recipe' || it.reason === 'silo-cargo-unproven') {
                rules.push(`Inserter ${it.inserter_id}: ${SILO_SINK_REASONS[it.reason]}`);
            }
        }
        const items = inserters.flatMap((it): BeltPickupSinkInserter[] => it.reason === 'items' ? [it]
            : it.then ? [{ inserter_id: it.inserter_id, belt_id: it.belt_id, sink: it.sink, ...it.then }] : []);
        if (items.length > 0) {
            rules.push(ONE_ITEM.mixed);
            fixes.push(...one_item.fixes(items));
        }
        const head = inserters.length === 1 ? `Inserter ${inserters[0].inserter_id} ${route(inserters[0])}.` : opening(false);
        return `${head} ${rules.join(' ')} This build cannot be clocked.${fixes.length ? ` ${fixes.join(' ')}` : ''}`;
    }
}

// ============================================================================
// Copies Validation Types
// ============================================================================

/** The machines of one unit of a build, as found by the copies validator */
export interface CopiesUnit {
    machine_ids: number[];
}

// ============================================================================
// Lane Capacity Validation Types
// ============================================================================

/** Whether inserters take items off belt lanes or drop them onto them */
export type LaneFlowKind = 'take' | 'drop';

/** A set of lanes of a belt that inserters ask for more items a second than it carries */
export interface LaneCapacityIssue {
    kind: LaneFlowKind;
    belt_id: number;
    /** The lanes, by place in the belt's `lanes` (1 or 2), ascending; both for a drop onto a belt that lists one */
    lanes: number[];
    /** The inserters of one unit that take from, or drop onto, only these lanes */
    inserter_ids: number[];
    /** Items a second those inserters move at the target, in one unit */
    items_per_second: number;
    /** Items a second the lanes carry: half the belt's speed times each lane's stack size */
    capacity_per_second: number;
    /** `setpoint.copies` of the config */
    copies: number;
}

/** A rate with at most two decimals, more when two decimals would show it equal to what it is compared with */
export function formatRate(value: number, against?: number): string {
    const two = Number(value.toFixed(2));
    return String(against !== undefined && two === Number(against.toFixed(2)) ? Number(value.toFixed(4)) : two);
}

const listed = (values: readonly (string | number)[]): string =>
    values.length <= 1 ? values.join('') : `${values.slice(0, -1).join(', ')} and ${values[values.length - 1]}`;

/** "lane 1 of belt 1" or "both lanes of belt 1" */
export function describeLanes(issue: Pick<LaneCapacityIssue, 'lanes' | 'belt_id'>): string {
    return `${issue.lanes.length === 1 ? `lane ${issue.lanes[0]}` : 'both lanes'} of belt ${issue.belt_id}`;
}

/** "Inserters 1 and 8 take 140 a second from lane 1 of belt 1, which carries 120." */
export function describeLaneOverCapacity(issue: LaneCapacityIssue): string {
    const many = issue.inserter_ids.length > 1;
    const verb = issue.kind === 'take' ? (many ? 'take' : 'takes') : (many ? 'drop' : 'drops');
    return `Inserter${many ? 's' : ''} ${listed(issue.inserter_ids)} ${verb} ${formatRate(issue.items_per_second, issue.capacity_per_second)} `
        + `a second ${issue.kind === 'take' ? 'from' : 'onto'} ${describeLanes(issue)}, which carr${issue.lanes.length === 1 ? 'ies' : 'y'} `
        + `${formatRate(issue.capacity_per_second)}.`;
}

/**
 * One unit's inserters take from, or drop onto, a belt lane more items a second than it carries, so no clock can hold
 * the target.
 */
export class LaneCapacityError extends Error {
    public readonly issues: LaneCapacityIssue[];

    constructor(issues: LaneCapacityIssue[]) {
        super(LaneCapacityError.formatMessage(issues));
        this.name = 'LaneCapacityError';
        this.issues = issues;
    }

    private static formatMessage(issues: LaneCapacityIssue[]): string {
        return `A belt lane is asked for more than it carries at the target: ${issues.map(describeLaneOverCapacity).join(' ')} `
            + "A lane carries half its belt's items a second times its stack size. Lower the target, or move inserters to "
            + 'another lane or belt.';
    }
}

/** A rate a lane of the config states above what the lane can carry */
export interface LaneRateIssue {
    belt_id: number;
    lane: number;
    fact: 'supply rate';
    items_per_second: number;
    /** Items a second the lane can carry: half the belt's speed times the lane's stack size */
    capacity_per_second: number;
}

/** "Lane 1 of belt 2 states a supply rate of 130 a second. The lane can carry 120 a second." */
export function describeLaneRate(issue: LaneRateIssue): string {
    return `Lane ${issue.lane} of belt ${issue.belt_id} states a supply rate of `
        + `${formatRate(issue.items_per_second, issue.capacity_per_second)} a second. The lane can carry ${formatRate(issue.capacity_per_second)} a second.`;
}

/** A lane of the config states a supply rate that the lane cannot carry */
export class LaneRateError extends Error {
    public readonly issues: LaneRateIssue[];

    constructor(issues: LaneRateIssue[]) {
        super(`${issues.map(describeLaneRate).join(' ')} Lower the rate, or remove it to use what the lane can carry.`);
        this.name = 'LaneRateError';
        this.issues = issues;
    }
}

/** A set of lanes of a belt the copies take more from, summed, than the lanes get */
export interface SharedLaneSupplyIssue {
    belt_id: number;
    lanes: number[];
    /** The inserters of one unit that take from only these lanes */
    inserter_ids: number[];
    copies: number;
    /** Whether every lane of the set is per copy: then one copy's takes are held against one copy's lanes */
    per_copy: boolean;
    /** Items a second those inserters take at the target, in one unit */
    items_per_second: number;
    /** Items a second the lanes get: for the copies together, or for one copy where the lanes are per copy */
    supply_per_second: number;
}

/** Whether the takes of the copies add up on the lanes: they share them, and there is more than one copy */
const summedOverCopies = (issue: SharedLaneSupplyIssue): boolean => !issue.per_copy && issue.copies > 1;

/** "The 5 copies share lane 1 of belt 2. Together they take 5 × 60 = 300 a second from it. Its supply rate is 120 a second." */
export function describeSharedLaneSupply(issue: SharedLaneSupplyIssue): string {
    const one = issue.lanes.length === 1;
    const lanes = describeLanes(issue);
    const capitalized_lanes = `${lanes.charAt(0).toUpperCase()}${lanes.slice(1)}`;
    if (!summedOverCopies(issue)) {
        return issue.per_copy && issue.copies > 1
            ? `${capitalized_lanes} ${one ? 'is' : 'are'} per copy. Each copy takes ${formatRate(issue.items_per_second, issue.supply_per_second)} a second from ${one ? 'its lane' : 'its lanes'}, `
                + `and the supply rate of ${one ? 'the lane' : 'the lanes'} is ${formatRate(issue.supply_per_second)} a second.`
            : `The build takes ${formatRate(issue.items_per_second, issue.supply_per_second)} a second from ${lanes}, `
                + `and ${one ? 'its' : 'their'} supply rate is ${formatRate(issue.supply_per_second)} a second.`;
    }
    const summed = issue.items_per_second * issue.copies;
    return `The ${issue.copies} copies share ${lanes}. Together they take ${issue.copies} × `
        + `${formatRate(issue.items_per_second)} = ${formatRate(summed, issue.supply_per_second)} a second from ${one ? 'it' : 'them'}. `
        + `${one ? 'Its' : 'Their'} supply rate is ${formatRate(issue.supply_per_second)} a second.`;
}

/** The copies take more from lanes they share than the lanes get, so no clock can hold the target */
export class SharedLaneSupplyError extends Error {
    public readonly issues: SharedLaneSupplyIssue[];

    constructor(issues: SharedLaneSupplyIssue[]) {
        super(`${issues.map(describeSharedLaneSupply).join(' ')} `
            + (issues.some(summedOverCopies) ? 'Set the lane to per copy if the copies do not share it. If they share it, use a smaller number of copies.'
                : 'Raise the supply rate, or lower the target.'));
        this.name = 'SharedLaneSupplyError';
        this.issues = issues;
    }
}

/** A belt whose stated flow direction is across the copy spacing, with the lanes of it that the copies share */
export interface FlowAcrossCopySpacingIssue {
    belt_id: number;
    /** The belt's `flow_direction` as the config states it */
    flow_direction: 0 | 4 | 8 | 12;
    lanes: (1 | 2)[];
}

const DIRECTION_WORDS = { 0: 'north', 4: 'east', 8: 'south', 12: 'west' } as const;

/**
 * A belt states that its items move across the copy spacing, on a lane the copies share: the copies stand along one axis
 * (`copy_offset`) and the belt runs along the other, so the copies cannot stand one after the other along its lanes.
 */
export class FlowAcrossCopySpacingError extends Error {
    public readonly issues: FlowAcrossCopySpacingIssue[];

    constructor(issues: FlowAcrossCopySpacingIssue[], copy_offset: { x: number; y: number }) {
        super(FlowAcrossCopySpacingError.formatMessage(issues, copy_offset));
        this.name = 'FlowAcrossCopySpacingError';
        this.issues = issues;
    }

    private static formatMessage(issues: FlowAcrossCopySpacingIssue[], offset: { x: number; y: number }): string {
        // across a cardinal flow, the offset has no part along it: it lies on the other axis
        const axis = offset.y === 0 ? 'x' : 'y';
        const along = axis === 'x' ? '4 (east) or 12 (west)' : '0 (north) or 8 (south)';
        const belts = issues.map(issue => `Belt ${issue.belt_id} states flow_direction ${issue.flow_direction} (${DIRECTION_WORDS[issue.flow_direction]}), `
            + `and the copies share ${describeLanes({ belt_id: issue.belt_id, lanes: issue.lanes })}.`);
        return `${belts.join(' ')} That is across the copy spacing: copy_offset (${offset.x}, ${offset.y}) puts the copies along ${axis}. `
            + `State the way the belt flows along the row of copies, ${along}, or remove flow_direction from the belt.`;
    }
}

// ============================================================================
// Feasibility (crafting/feasibility/): a build no clock can carry
// ============================================================================

/**
 * The rules of the feasibility pass (P3 design 3.2, 3.3): C1 a recipe's machines, C2 supply from outside, C3 the target
 * taken out, C4 one inserter's swings, C5 a belt lane, C6 an export belt, C7 the target destroyed; S1 a result with no
 * way out, S2 a shared hand at a placer's target, S3 a loop that uses up all it makes
 */
export type FeasibilityRule = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7' | 'S1' | 'S2' | 'S3';

/** Inserters as a text names them: the most they move of an item a second together, and their hand and swing where alike */
export interface FeasibilityCarriers {
    inserters: number[];
    per_second: number;
    /** The hand of every one of them, where they have the same; else null */
    hand: number | null;
    /** The fewest ticks a swing of every one of them takes, where they take the same; else null */
    ticks: number | null;
}

/** A side of a belt, as the config numbers it */
export interface FeasibilityLane {
    belt: number;
    lane: number;
}

/** A belt that carries less than the inserters dropping onto it can put there: the ceilings of its two sides */
export interface FeasibilityBeltCap {
    belt: number;
    per_second: number;
}

interface SingleItemOutputTerms {
    timed?: boolean;
    output_lanes?: readonly (FeasibilityLane & { stack: number; capacity?: number })[];
    output_elsewhere?: number;
}

/** "machine", "drill": what a producer is called */
export type FeasibilityProducerKind = 'machine' | 'drill';

/** What holds a recipe's machines back (C1): their speed, what their inserters bring in, or what they take out */
export type FeasibilityLimit =
    | { kind: 'crafts'; machines: number[]; crafts_per_second: number }
    | { kind: 'input' | 'output'; machines: number[]; item: ItemRef; carriers: FeasibilityCarriers; per_craft: number; crafts_per_second: number };

/** Where a supply comes from (C2): a lane from outside, or a recipe's machines */
export type FeasibilitySource =
    | { kind: 'lane'; lane: FeasibilityLane; per_second: number }
    | { kind: 'producers'; producer: FeasibilityProducerKind; ids: number[]; recipe: string; per_second: number };

/** Who must take an item (C2, C5): the target, an export belt, or a recipe's machines */
export type FeasibilityTaker =
    | { kind: 'target' }
    | { kind: 'export'; belt: number }
    | { kind: 'producers'; producer: FeasibilityProducerKind; ids: number[] };

/** Every figure and name a refusal shows, by rule; item and recipe names are the game's, in a sentence */
export type FeasibilityTerms =
    | {
        rule: 'C1'; producer: FeasibilityProducerKind; ids: number[]; recipe: string; crafts_per_second: number; limits: FeasibilityLimit[];
        need_crafts_per_second: number;
        /** Why the target needs so many crafts: so much of an item a second at so much a craft */
        need: { item: ItemRef; per_second: number; per_craft: number; how: 'made' | 'loop' | 'destroyed' };
    }
    | { rule: 'C2'; item: ItemRef; sources: FeasibilitySource[]; takers: FeasibilityTaker[]; supply_per_second: number; need_per_second: number }
    | ({ rule: 'C3'; item: ItemRef; carriers: FeasibilityCarriers; capped: FeasibilityBeltCap[]; per_second: number; target_per_second: number; copies: number } & SingleItemOutputTerms)
    | {
        rule: 'C4'; inserter: number;
        /** Every item it carries */
        carries: ItemRef[];
        /** The items that take a share of its swings: those it must carry and whose fewest ticks a swing are known */
        items: { item: ItemRef; at_least_per_second: number; hand: number; ticks: number; share: number }[];
        share: number;
    }
    | {
        rule: 'C5'; belt: number;
        /** The side of the belt, where the cut is one side; null where it is the belt (the build drops the item onto it too) */
        lane: number | null;
        item: ItemRef; fillers: FeasibilityCarriers | null; per_second: number; takers: number[]; need_per_second: number;
    }
    | ({ rule: 'C6'; belt: number; item: ItemRef; carriers: FeasibilityCarriers; capped: FeasibilityBeltCap[]; per_second: number; consumed_per_second: number } & SingleItemOutputTerms)
    | {
        rule: 'C7'; item: ItemRef; target_per_second: number; copies: number; per_second: number;
        /** The machines that destroy it, or the inserters that bring it in from outside */
        by: {
            kind: 'machines'; ids: number[]; recipe: string; crafts_per_second: number;
            /** What a craft uses and gives back, where every machine's craft uses and gives back the same; else null */
            uses: number | null; gives_back: number | null;
        }
            | { kind: 'inserters'; carriers: FeasibilityCarriers };
    }
    | {
        rule: 'S1'; machine: number; item: ItemRef;
        /** Where it is trapped: a container (its input slots or not), or the machine's own output */
        into: { container: number; input_slots: boolean; inserters: number[] } | null;
        /**
         * Where inserters move it on from there: the containers it stops in (their input slots or not), or, where they move
         * it round between containers (`loop`), every container they reach; null where it stops where it is first put
         */
        then: { inserters: number[]; ends: { container: number; input_slots: boolean }[]; loop: boolean } | null;
        /** The rest of the recipe's machines, where it has more: what they craft at most, against the target's need */
        others: { ids: number[]; crafts_per_second: number; need_crafts_per_second: number } | null;
    }
    | { rule: 'S2'; inserter: number; items: ItemRef[]; target: SharedHandTarget }
    | { rule: 'S3'; producer: FeasibilityProducerKind; ids: number[]; rows: { item: ItemRef; gives: number; takes: number }[] };

/** One cut a build cannot carry, or one trap it falls into */
export interface FeasibilityIssue {
    rule: FeasibilityRule;
    /** The graph's nodes and ports it names */
    nodes: string[];
    /** The graph's edges it names */
    edges: string[];
    /** What the cut must carry a second (crafts for C1, swings shared for C4); null for a trap */
    need: number | null;
    /** The most it carries a second; null for a trap */
    capacity: number | null;
    terms: FeasibilityTerms;
}

/** Where a placer places its results: a chest (a rocket silo's too) or a machine */
export interface SharedHandTarget {
    type: 'chest' | 'machine';
    number: number;
}

/**
 * The text of an inserter that takes several of a placer's results out of its target (sharedHandRefusal): `items` are
 * the game's names, as a sentence has them
 */
export function sharedHandText(inserter: number, items: readonly ItemRef[], target: SharedHandTarget, chests: BuildToName["chests"] = []): string {
    const where = target.type === 'chest' ? placedChestInSentence(target.number, chests) : `machine ${target.number}`;
    const { item: describeItem } = textWords();
    return `Inserter ${inserter} takes ${items.slice(0, -1).map(describeItem).join(", ")} and ${describeItem(items[items.length - 1])} out of ${where}. `
        + "An inserter that holds part of a hand of one of them takes only more of that one, so the others pile up in "
        + `${where}, and once it is full the one it waits for cannot come in: the build stops for good. Give each result an `
        + "inserter of its own. An inserter whose filters the clock sets by signal would not wait; such a clock is not planned yet.";
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const named = (noun: string, ids: readonly number[]): string => `${noun}${ids.length === 1 ? '' : 's'} ${listed(ids)}`;
const producersNamed = (kind: FeasibilityProducerKind, ids: readonly number[]): string => named(kind, ids);
const laneNamed = (lane: FeasibilityLane): string => `lane ${lane.lane} of belt ${lane.belt}`;
const verb = (ids: readonly unknown[], one: string, many: string): string => ids.length === 1 ? one : many;

/** "4 hands of 15 every 8 ticks", where the inserters have one hand and one swing */
function handsOf(carriers: FeasibilityCarriers): string | null {
    if (carriers.hand === null || carriers.ticks === null) return null;
    const count = carriers.inserters.length;
    return `${count} hand${count === 1 ? '' : 's'} of ${carriers.hand} every ${carriers.ticks} ticks`;
}

const withHands = (carriers: FeasibilityCarriers): string => {
    const hands = handsOf(carriers);
    return hands === null ? '' : ` (${hands})`;
};

function takerNamed(taker: FeasibilityTaker): string {
    if (taker.kind === 'target') return 'the target';
    if (taker.kind === 'export') return `the consumers of belt ${taker.belt}`;
    return producersNamed(taker.producer, taker.ids);
}

/** Where S1's item is put: a chest, or a rocket silo's input slots (the only container with input slots) */
const portNamed = (port: { container: number; input_slots: boolean }): string =>
    port.input_slots ? `the input slots of rocket silo ${port.container}` : `chest ${port.container}`;

function portsNamed(ports: readonly { container: number; input_slots: boolean }[]): string {
    const chests = ports.filter(port => !port.input_slots).map(port => port.container);
    return listed([...chests.length === 0 ? [] : [named('chest', chests)], ...ports.filter(port => port.input_slots).map(portNamed)]);
}

/** A target's figure: for one copy, as the message's opening says where the build has several */
const targetText = (per_second: number, against: number): string => `${formatRate(per_second, against)} a second`;

function limitText(limit: FeasibilityLimit): string {
    const machines = named('machine', limit.machines);
    if (limit.kind === 'crafts') {
        return `${machines} craft${verb(limit.machines, 's', '')} at most ${formatRate(limit.crafts_per_second)} a second`;
    }
    const inserters = named('inserter', limit.carriers.inserters);
    const move = limit.kind === 'input'
        ? `${verb(limit.carriers.inserters, 'brings', 'bring')} at most ${formatRate(limit.carriers.per_second)} a second of ${textWords().item(limit.item)} into ${machines}`
        : `${verb(limit.carriers.inserters, 'takes', 'take')} at most ${formatRate(limit.carriers.per_second)} a second of ${textWords().item(limit.item)} out of ${machines}`;
    return `${inserters} ${move}${withHands(limit.carriers)}, and a craft ${limit.kind === 'input' ? 'takes' : 'makes'} ${formatRate(limit.per_craft)}`;
}

/** The text of one issue, as a player reads it */
export function describeFeasibilityIssue(issue: FeasibilityIssue): string {
    return describeFeasibilityIssueIn(issue, []);
}

/** The capacity of each terminal lane, in belt and lane order. */
export function terminalLaneLimitsText(lanes: readonly (FeasibilityLane & { capacity: number })[]): string {
    return lanes.map(lane => `${capitalized(laneNamed(lane))} carries at most ${formatRate(lane.capacity)} a second.`).join(" ");
}

function singleItemOutputText(terms: Extract<FeasibilityTerms, { rule: 'C3' | 'C6' }>): string | null {
    if (!terms.timed && terms.output_lanes === undefined) return null;
    const target = terms.rule === 'C3' ? terms.target_per_second : terms.consumed_per_second;
    const rounded_target = formatRate(target, terms.per_second);
    const rounded_capacity = formatRate(terms.per_second, target);
    const same = rounded_target === rounded_capacity;
    const capacity = `${same ? terms.per_second : rounded_capacity} a second`;
    const rate = `${same ? target : rounded_target} a second of ${textWords().item(terms.item)}`;
    const need = terms.rule === 'C3' && terms.copies !== 1 ? 'Each copy needs' : 'The build needs';
    const purpose = terms.rule === 'C3' ? 'the setpoint' : 'the export rate';
    const lanes = terms.output_lanes;
    if (lanes !== undefined) {
        const terminals = lanes.filter((lane): lane is typeof lane & { capacity: number } => lane.capacity !== undefined);
        if (terminals.length > 0) {
            return `${need} ${rate}. The output can carry ${capacity}. ${terminalLaneLimitsText(terminals)}`;
        }
        const belt = lanes[0].belt;
        const both = lanes.length === 2 && lanes.every(lane => lane.belt === belt) && lanes[0].lane !== lanes[1].lane;
        const where = both ? `Belt ${belt}` : capitalized(listed(lanes.map(laneNamed)));
        const subject = both ? 'its two lanes' : lanes.length === 1 ? 'that lane' : 'those lanes';
        const singles = lanes.every(lane => lane.stack === 1) ? ' with one item per drop' : '';
        if (terms.output_elsewhere) {
            return `${where} cannot carry ${purpose}. ${need} ${rate} and the output can carry ${capacity}, of which ${formatRate(terms.output_elsewhere)} a second comes from other routes.`;
        }
        return `${where} cannot carry ${purpose}. ${need} ${rate} and ${subject} can carry ${capacity}${singles}.`;
    }
    const ids = terms.carriers.inserters;
    return `${capitalized(named('inserter', ids))} cannot carry ${purpose}. ${need} ${rate} and ${ids.length === 1 ? 'that inserter' : 'those inserters'} can place ${capacity}.`;
}

function describeFeasibilityIssueIn(issue: FeasibilityIssue, shared_hand_chests: BuildToName["chests"]): string {
    const terms = issue.terms;
    switch (terms.rule) {
        case 'C1': {
            const who = capitalized(producersNamed(terms.producer, terms.ids));
            const how = terms.need.how === 'destroyed' ? `destroying ${formatRate(terms.need.per_second)} a second of ${textWords().item(terms.need.item)} at ${formatRate(terms.need.per_craft)} a craft`
                : `${formatRate(terms.need.per_second)} a second of ${textWords().item(terms.need.item)} at ${formatRate(terms.need.per_craft)} a craft`
                    + (terms.need.how === 'loop' ? ', some of which goes back into the loop' : '');
            const advice = terms.limits.some(limit => limit.kind !== 'crafts') ? 'give them more inserters or bigger hands' : `add ${terms.producer}s or make them faster`;
            const most = formatRate(terms.crafts_per_second, terms.need_crafts_per_second);
            const can = terms.limits.length === 1 && terms.limits[0].kind === 'crafts'
                ? `${who} (${terms.recipe}) craft${verb(terms.ids, 's', '')} at most ${most} a second${terms.ids.length === 1 ? '' : ' together'}`
                : `${who} (${terms.recipe}) can make at most ${most} crafts a second: ${terms.limits.map(limitText).join('; ')}`;
            return `${can}. The target needs ${formatRate(terms.need_crafts_per_second, terms.crafts_per_second)} crafts a second of `
                + `${terms.ids.length === 1 ? 'it' : 'them'} (${how}). Lower the target, or ${advice}.`;
        }
        case 'C2': {
            const sources = terms.sources.map(source => source.kind === 'lane'
                ? `${laneNamed(source.lane)} brings at most ${formatRate(source.per_second)} a second from outside the build`
                : `${producersNamed(source.producer, source.ids)} (${source.recipe}) make${verb(source.ids, 's', '')} at most ${formatRate(source.per_second)} a second`);
            return `At most ${formatRate(terms.supply_per_second, terms.need_per_second)} a second of ${textWords().item(terms.item)} reaches the machines that need it `
                + `(${sources.join('; ')}), and ${listed(terms.takers.map(takerNamed))} must take ${formatRate(terms.need_per_second, terms.supply_per_second)} `
                + `a second of it. Lower the target, or bring in more ${textWords().item(terms.item)}.`;
        }
        case 'C3': {
            const single = singleItemOutputText(terms);
            if (single !== null) return single;
            const capped = terms.capped.map(cap => `belt ${cap.belt} carries at most ${formatRate(cap.per_second)} a second`);
            return `${capitalized(named('inserter', terms.carriers.inserters))} can take at most ${formatRate(terms.per_second, terms.target_per_second)} `
                + `a second of ${textWords().item(terms.item)} out of the build${withHands(terms.carriers)}${capped.length === 0 ? '' : `, and ${capped.join(' and ')}`}, `
                + `and the target is ${targetText(terms.target_per_second, terms.per_second)}. Lower the target, or give the output `
                + 'more inserters or bigger hands.';
        }
        case 'C4': {
            const parts = terms.items.map(item => `at least ${formatRate(item.at_least_per_second)} a second of ${textWords().item(item.item)}, in hands of `
                + `${item.hand} at ${item.ticks} ticks a swing, takes ${formatRate(item.share)} of its swings`);
            return `Inserter ${terms.inserter} carries ${listed(terms.carries.map(textWords().item))}, one item a swing: ${parts.join(', and ')}; `
                + `${formatRate(terms.share, 1)} of its swings in all, more than it has. Lower the target, or give each item an inserter of its own.`;
        }
        case 'C5': {
            const fill = terms.fillers === null ? '' : `, as ${named('inserter', terms.fillers.inserters)} put${verb(terms.fillers.inserters, 's', '')} `
                + `at most ${formatRate(terms.fillers.per_second)} a second onto it${withHands(terms.fillers)}`;
            const where = terms.lane === null ? `belt ${terms.belt}` : laneNamed({ belt: terms.belt, lane: terms.lane });
            return `${capitalized(where)} carries at most ${formatRate(terms.per_second, terms.need_per_second)} a second of ${textWords().item(terms.item)}${fill}, `
                + `and ${named('inserter', terms.takers)} must take ${formatRate(terms.need_per_second, terms.per_second)} a second off it. `
                + 'Lower the target, or take the item from more lanes.';
        }
        case 'C6': {
            const single = singleItemOutputText(terms);
            if (single !== null) return single;
            const capped = terms.capped.map(cap => `belt ${cap.belt} carries at most ${formatRate(cap.per_second)} a second`);
            return `${capitalized(named('inserter', terms.carriers.inserters))} can put at most ${formatRate(terms.per_second, terms.consumed_per_second)} `
                + `a second of ${textWords().item(terms.item)} onto belt ${terms.belt}${withHands(terms.carriers)}${capped.length === 0 ? '' : `, and ${capped.join(' and ')}`}, `
                + `and the consumers outside the build take ${formatRate(terms.consumed_per_second, terms.per_second)} a second off it. `
                + "Lower the belt's consumption, or give it more inserters.";
        }
        case 'C7': {
            const target = targetText(terms.target_per_second, terms.per_second);
            if (terms.by.kind === 'inserters') {
                return `${capitalized(named('inserter', terms.by.carriers.inserters))} can bring at most ${formatRate(terms.per_second, terms.target_per_second)} `
                    + `a second of ${textWords().item(terms.item)} into the build${withHands(terms.by.carriers)}, and the target is ${target}. Lower the target, or give `
                    + 'the machines more inserters or bigger hands.';
            }
            const by = terms.by;
            const back = by.gives_back === null || by.gives_back === 0 ? '' : ` and gives back ${formatRate(by.gives_back)}`;
            const none = by.uses !== null && by.gives_back !== null && by.gives_back >= by.uses ? ', so it destroys none' : '';
            const craft = by.uses === null ? '' : `, and a craft uses ${formatRate(by.uses)}${back}${none}`;
            return `${capitalized(named('machine', by.ids))} (${by.recipe}) can destroy at most ${formatRate(terms.per_second, terms.target_per_second)} `
                + `a second of ${textWords().item(terms.item)}: ${verb(by.ids, 'it crafts', 'they craft')} at most ${formatRate(by.crafts_per_second)} a second`
                + `${craft}. The target is ${target}. Lower the target, or add machines or make them faster.`;
        }
        case 'S1': {
            const others = terms.others === null ? '' : ` The other ${named('machine', terms.others.ids)} of the recipe craft${verb(terms.others.ids, 's', '')} `
                + `at most ${formatRate(terms.others.crafts_per_second, terms.others.need_crafts_per_second)} a second, and the target needs `
                + `${formatRate(terms.others.need_crafts_per_second, terms.others.crafts_per_second)}.`;
            if (terms.into === null) {
                return `Machine ${terms.machine} makes ${textWords().item(terms.item)}, and nothing takes it out: once its output is full, the machine stops for good.${others}`;
            }
            const how = terms.into.inserters.length === 0 ? `Machine ${terms.machine} places ${textWords().item(terms.item)} into ${portNamed(terms.into)}`
                : `${capitalized(named('inserter', terms.into.inserters))} put${verb(terms.into.inserters, 's', '')} ${textWords().item(terms.item)} from machine ${terms.machine} `
                    + `into ${portNamed(terms.into)}`;
            const then = terms.then;
            if (then === null) {
                return `${how}, and nothing takes it out: once ${terms.into.input_slots ? 'they are' : 'the chest is'} full, the machine stops for good.${others}`;
            }
            const movers = `${named('inserter', then.inserters)} move${verb(then.inserters, 's', '')} it`;
            if (then.loop) {
                return `${how}, ${movers} round between ${portsNamed(then.ends)}, and nothing else takes it out: once they are full, the machine stops `
                    + `for good.${others}`;
            }
            const one = then.ends.length === 1 && !then.ends[0].input_slots;
            return `${how}, ${movers} on into ${portsNamed(then.ends)}, and nothing takes it out of ${one ? 'there' : 'them'}: once `
                + `${one ? `chest ${then.ends[0].container} is` : 'they are'} full, the machine stops for good.${others}`;
        }
        case 'S2':
            return sharedHandText(terms.inserter, terms.items, terms.target, shared_hand_chests);
        case 'S3': {
            const all = terms.rows.every(row => row.gives === row.takes);
            const rows = terms.rows.map(row => `${terms.rows.length === 1 ? '' : `${textWords().item(row.item)}: `}a craft gives ${formatRate(row.gives)} and takes ${formatRate(row.takes)}`);
            const what = terms.rows.length === 1
                ? (all ? `all the ${textWords().item(terms.rows[0].item)} they make` : `more ${textWords().item(terms.rows[0].item)} than they make`)
                : `${all ? 'all' : 'more than'} they make of ${listed(terms.rows.map(row => textWords().item(row.item)))} in a loop`;
            const who = capitalized(producersNamed(terms.producer, terms.ids));
            return `${who} use${verb(terms.ids, 's', '')} up ${what} (${rows.join('; ')}): no amount of crafting meets the target.`;
        }
    }
}

/**
 * No clock can carry the build's target: a cut of it carries less than the target asks of it, or it falls into a trap
 * that stops it for good. Thrown before any simulation (crafting/feasibility/assert-feasible.ts).
 */
export class FeasibilityError extends Error {
    public readonly issues: FeasibilityIssue[];
    /** The sentence the message opens with, up to its colon: where the build has copies it says every figure is for one copy */
    public readonly opening: string;
    /** The text of each issue, in order: the message is `opening`, then these, each as the player reads it */
    public readonly problems: string[];

    /** `target` is the config's, in all: where it is shared by copies, the message says its figures are for one copy */
    constructor(issues: FeasibilityIssue[], target: { items_per_second: SetpointRate; copies: number } | null = null,
        shared_hand_chests: BuildToName["chests"] = []) {
        const opening = FeasibilityError.openingOf(target);
        const problems = issues.map(issue => describeFeasibilityIssueIn(issue, shared_hand_chests));
        super(`${opening} ${problems.join(' ')}`);
        this.name = 'FeasibilityError';
        this.issues = issues;
        this.opening = opening;
        this.problems = problems;
    }

    private static openingOf(target: { items_per_second: SetpointRate; copies: number } | null): string {
        // copies as configured: a short decimal (copies-value.ts), never rounded the way a rate is
        if (target !== null && target.copies === 1 && typeof target.items_per_second !== 'number') {
            return `No clock can hold this build's setpoint of ${rateText(target.items_per_second)} a second:`;
        }
        const copies = target === null || target.copies === 1 ? ''
            : ` of ${typeof target.items_per_second === "number" ? formatRate(target.items_per_second) : rateText(target.items_per_second)} a second over ${target.copies} copies (every figure here is for one copy)`;
        return `No clock can hold this build's setpoint${copies}:`;
    }
}
