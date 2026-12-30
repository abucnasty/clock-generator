/**
 * Pairs the rows of a sample, for each of its copies, with the rows of a build by what they are and what joins them, since many
 * samples state no positions. Nothing is imported at runtime: a script can load this file as it is, since Node strips the types and
 * takes it for a module by its ending.
 *
 * Inserters, drills and recyclers join the machines, drills and chests of a copy (its stands) into parts. Belts join nothing: they
 * can be split or shared, so what else reaches one need not belong to it. One search lays each part on the build at the least cost.
 */
type RowEnd = { type: string; id: number };
type RowList = "machines" | "drills" | "chests" | "inserters";
interface PairRow {
    id?: number;
    /** What a drill or a chest is */
    type?: unknown;
    prototype?: string;
    recipe?: { name: string; quality?: string };
    source?: RowEnd;
    sink?: RowEnd;
    target?: RowEnd;
    result_target?: RowEnd;
}
interface SampleRows<Row> {
    setpoint: { copies: number };
    machines: Row[];
    inserters: Row[];
    chests?: Row[];
    drills?: { configs?: Row[] };
}
/** By list, then copy, then the sample's row: the row of the build, or nothing */
export type RowPairs<Row> = Record<RowList, (Row | undefined)[][]>;

/** The list that holds what an end names */
export const LIST_OF: Record<string, Exclude<RowList, "inserters">> = { machine: "machines", drill: "drills", chest: "chests" };
const TARGETS = ["target", "result_target"] as const;
const ENDS = ["source", "sink", ...TARGETS] as const;

/** What a row without a partner costs: more than all its fields together, so that only a row with no place is left out */
const LOST: Record<RowList, number> = { machines: 1000, drills: 300, chests: 300, inserters: 100 };
/**
 * What it costs that a row is on another belt of the build than most rows of the same sample belt: less than a field. Powers of
 * two, so that equal sums are equal.
 */
const OTHER_BELT = { in_copy: 1 / 8, in_build: 1 / 256 };
/** How many places one search tries, shared between the rows that it can start from */
const TRIES = 4000;

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
const nameOf = (value: unknown) => typeof value === "object" && value !== null ? (value as { name: string }).name : value;
/** An end as text; one belt is as good as another, since belts are not paired */
const keyOf = ({ type, id }: RowEnd) => type === "belt" ? type : `${type} ${id}`;
const wayOf = ({ source, sink }: PairRow, key: (end: RowEnd) => string = keyOf) => `${key(source!)} > ${key(sink!)}`;

interface Stand<Row> { key: string; list: RowList; row: Row; /** The rows of the build that it can be */ like: Row[] }
/** A stand, and the rows whose last end it is: once it has a partner, theirs can be found */
interface Step<Row> {
    stand?: Stand<Row>;
    /** The stands of earlier steps that this one is joined to, one entry for each inserter or target */
    before: Row[];
    /** Alike in each group: from the same end to the same end */
    inserters: Row[][];
    targets: { row: Row; field: (typeof TARGETS)[number] }[];
}
/** `least`: by step, what it and all after it cost at least */
interface Part<Row> { steps: Step<Row>[]; least: number[] }
type Pair<Row> = [row: Row, given: Row | undefined];
/** `cost` holds what the belts add to what was paired before, and `without_belts` leaves that out */
interface Placement<Row> { part: Part<Row>; copy: number; cost: number; without_belts: number; pairs: Pair<Row>[] }

function standsOf<Row extends PairRow>(mine: Record<RowList, Row[]>, theirs: Record<RowList, Row[]>): Map<string, Stand<Row>> {
    const agree = (a: string | undefined, b: string | undefined) => a === undefined || b === undefined || a === b;
    const recipeOf = ({ recipe }: Row) => recipe && `${recipe.name} ${recipe.quality ?? "normal"}`;
    return new Map(Object.entries(LIST_OF).flatMap(([type, list]) => mine[list].map(row => {
        const like = list === "machines" ? theirs[list].filter(it => agree(recipeOf(row), recipeOf(it)) && agree(row.prototype, it.prototype)) : theirs[list];
        const key = keyOf({ type, id: row.id! });
        return [key, { key, list, row, like }] as const;
    })));
}

/** The parts of a copy. Each starts with its rarest stand and goes on with what most joins to it, so that each step has few choices. */
function partsOf<Row extends PairRow>(stands: Map<string, Stand<Row>>, inserters: Row[], leastOf: (list: RowList, row: Row, like?: Row[]) => number): Part<Row>[] {
    const targets = [...stands.values()].flatMap(({ key, row }) => TARGETS.flatMap(field => row[field] ? [{ row, field, keys: [key, keyOf(row[field])] }] : []));
    const joins = [...inserters.map(row => [keyOf(row.source!), keyOf(row.sink!)]), ...targets.map(({ keys }) => keys)];
    const parts: Stand<Row>[][] = [];
    const step_of = new Map<string, number>();
    const open = new Set(stands.values());
    while (open.size > 0) {
        const part: Stand<Row>[] = [], inside = new Set<string>();
        for (;;) {
            const near = [...open].map(stand => {
                const own = joins.filter(keys => keys.includes(stand.key)), to = own.flatMap(keys => keys.filter(key => inside.has(key)));
                return { stand, ends: own.length, joined: to.length, latest: Math.max(-1, ...to.map(key => step_of.get(key)!)), choices: stand.like.length || 1e9 };
            }).filter(({ joined }) => part.length === 0 || joined > 0);
            if (near.length === 0) break;
            const { stand } = near.sort((a, b) => b.joined - a.joined || b.latest - a.latest || a.choices - b.choices || b.ends - a.ends)[0];
            open.delete(stand);
            inside.add(stand.key);
            step_of.set(stand.key, step_of.size);
            part.push(stand);
        }
        parts.push(part);
    }
    const lastOf = (keys: string[]) => Math.max(-1, ...keys.map(key => step_of.get(key) ?? -1));
    const stepOf = (at: number, stand?: Stand<Row>): Step<Row> => {
        const groups = new Map<string, Row[]>();
        for (const row of inserters) if (lastOf([keyOf(row.source!), keyOf(row.sink!)]) === at) groups.set(wayOf(row), [...(groups.get(wayOf(row)) ?? []), row]);
        const before = joins.filter(keys => stand !== undefined && keys.includes(stand.key)).flat().flatMap(key => (step_of.get(key) ?? at) < at ? [stands.get(key)!.row] : []);
        return { stand, before, inserters: [...groups.values()], targets: targets.filter(({ keys }) => lastOf(keys) === at) };
    };
    // an inserter from belt to belt joins no stand, so these are a part of their own
    const steps = [...parts.map(part => part.map(stand => stepOf(step_of.get(stand.key)!, stand))), [stepOf(-1)]];
    return steps.map(part => {
        const least = part.map(({ stand, inserters: groups }) => (stand ? leastOf(stand.list, stand.row, stand.like) : 0) + sum(groups.flat().map(row => leastOf("inserters", row))));
        return { steps: part, least: [...least.map((_, at) => sum(least.slice(at))), 0] };
    });
}

/** `cost` is how much two rows that are paired differ, 0 or more. Without it, only what a drill or a chest is counts. */
export function pairRows<S extends PairRow, B extends PairRow>(
    sample: SampleRows<S>, build: Record<RowList, B[]>,
    cost: (row: S, given: B) => number = (row, given) => nameOf(row.type) === nameOf(given.type) ? 0 : 1,
): RowPairs<B> {
    type Row = S & B;
    const mine = { machines: sample.machines, drills: sample.drills?.configs ?? [], chests: sample.chests ?? [], inserters: sample.inserters } as Record<RowList, Row[]>;
    const theirs = build as Record<RowList, Row[]>;
    const costs = new Map<Row, Map<Row, number>>();
    const costOf = (row: Row, given: Row) => {
        const known = costs.get(row) ?? new Map<Row, number>();
        costs.set(row, known);
        const value = known.get(given) ?? cost(row, given);
        known.set(given, value);
        return value;
    };
    const kindsOf = (row: Row) => `${row.source!.type} ${row.sink!.type}`;
    const leastOf = (list: RowList, row: Row, like = theirs.inserters.filter(it => kindsOf(it) === kindsOf(row))) => Math.min(LOST[list], ...like.map(given => costOf(row, given)));
    const stands = standsOf(mine, theirs);
    const parts = partsOf(stands, mine.inserters, leastOf);
    const by_way = new Map<string, Row[]>();
    for (const given of theirs.inserters) by_way.set(wayOf(given), [...(by_way.get(wayOf(given)) ?? []), given]);

    /** The stands of the build that an inserter or a target joins to a stand of it, one entry for each */
    const joined_to = new Map<Row, Row[]>();
    const built = new Map(Object.entries(LIST_OF).flatMap(([type, list]) => theirs[list].map(it => [keyOf({ type, id: it.id! }), it] as const)));
    const join = (a: Row | undefined, b: Row | undefined) => {
        if (a !== undefined && b !== undefined) for (const [one, other] of [[a, b], [b, a]]) joined_to.set(one, [...(joined_to.get(one) ?? []), other]);
    };
    for (const { source, sink } of theirs.inserters) join(built.get(keyOf(source!)), built.get(keyOf(sink!)));
    for (const it of built.values()) for (const field of TARGETS) if (it[field]) join(it, built.get(keyOf(it[field])));

    // ---- what is paired now
    // the last of 3.5 copies is a part of a copy: what it lacks finds no partner
    const partners = Array.from({ length: Math.ceil(sample.setpoint.copies) }, () => new Map<Row, Row>());
    const used = new Set<Row>();
    const on_belts = new Map<string, Map<number, number>>();
    /** Puts a row on a belt of the build, or takes it off, and gives by how much that changes the number of rows not on the belt of most */
    const count = (sample_belt: string, belt: number, by: 1 | -1) => {
        const counts = on_belts.get(sample_belt) ?? new Map<number, number>();
        on_belts.set(sample_belt, counts);
        const apart = () => sum([...counts.values()]) - Math.max(0, ...counts.values());
        const before = apart();
        counts.set(belt, (counts.get(belt) ?? 0) + by);
        return apart() - before;
    };
    const countBelts = (copy: number, row: Row, given: Row, by: 1 | -1) => sum(ENDS.map(field => {
        const end = row[field], other = given[field];
        if (end?.type !== "belt" || other?.type !== "belt") return 0;
        return OTHER_BELT.in_copy * count(`${copy} ${end.id}`, other.id, by) + OTHER_BELT.in_build * count(`${end.id}`, other.id, by);
    }));
    /** Makes the pairs, and gives what the belts they reach add to the cost. `giveBack` undoes them, and gives the same below 0. */
    const take = (copy: number, pairs: Pair<Row>[]) => sum(pairs.map(([row, given]) => {
        if (given === undefined) return 0;
        used.add(given);
        partners[copy].set(row, given);
        return countBelts(copy, row, given, 1);
    }));
    const giveBack = (copy: number, pairs: Pair<Row>[]) => sum(pairs.map(([row, given]) => {
        if (given === undefined) return 0;
        used.delete(given);
        partners[copy].delete(row);
        return countBelts(copy, row, given, -1);
    }));
    /** The end of the build that stands for an end of the sample */
    const partnerKey = (copy: number, end: RowEnd) => {
        if (end.type === "belt") return keyOf(end);
        const stand = stands.get(keyOf(end)), given = stand && partners[copy].get(stand.row);
        return given === undefined ? "nothing" : keyOf({ type: end.type, id: given.id! });
    };

    // ---- the search
    /** Pairs inserters that are alike in structure at the least cost, and leaves them paired */
    const pairAlike = (copy: number, rows: Row[], candidates: Row[]) => {
        const free = candidates.filter(given => !used.has(given));
        const least = rows.map((_, at) => sum(rows.slice(at).map(row => leastOf("inserters", row, free))));
        let best = { cost: Infinity, pairs: [] as Pair<Row>[] };
        const next = (at: number, so_far: number, pairs: Pair<Row>[]) => {
            if (at === rows.length) { if (so_far < best.cost) best = { cost: so_far, pairs }; return; }
            const left = free.filter(given => !used.has(given));
            if (so_far + Math.max(least[at], LOST.inserters * (rows.length - at - left.length)) >= best.cost) return;
            for (const given of [...left, undefined]) {
                const pair: Pair<Row> = [rows[at], given];
                const more = take(copy, [pair]) + (given === undefined ? LOST.inserters : costOf(rows[at], given));
                next(at + 1, so_far + more, [...pairs, pair]);
                giveBack(copy, [pair]);
            }
        };
        next(0, 0, []);
        take(copy, best.pairs);
        return best;
    };
    /** Gives the stand of a step a partner, or none, and pairs all that this settles */
    const settle = (copy: number, { stand, inserters, targets }: Step<Row>, given: Row | undefined) => {
        const pairs: Pair<Row>[] = stand === undefined ? [] : [[stand.row, given]];
        let more = take(copy, pairs);
        if (stand !== undefined) more += given === undefined ? LOST[stand.list] : costOf(stand.row, given);
        for (const { row, field } of targets) {
            const end = partners[copy].get(row)?.[field];
            if (end === undefined || keyOf(end) !== partnerKey(copy, row[field]!)) more += LOST.inserters;
        }
        for (const rows of inserters) {
            const got = pairAlike(copy, rows, by_way.get(wayOf(rows[0], end => partnerKey(copy, end))) ?? []);
            more += got.cost;
            pairs.push(...got.pairs);
        }
        // of equal places, one that leaves nothing behind that it is joined to: that would be a row of another copy
        const left_behind = given === undefined ? 0 : (joined_to.get(given) ?? []).filter(other => !used.has(other)).length;
        return { given, more, left_behind, pairs };
    };
    /** Where a part costs least among the rows that are free; of equal places the first in the order of the build. It pairs nothing yet. */
    const search = (part: Part<Row>, copy: number): Placement<Row> => {
        let best = { cost: Infinity, pairs: [] as Pair<Row>[] };
        let tries = 0;
        const next = (at: number, so_far: number, pairs: Pair<Row>[]) => {
            if (at === part.steps.length) { if (so_far < best.cost) best = { cost: so_far, pairs }; return; }
            const step = part.steps[at];
            const free = step.stand?.like.filter(given => !used.has(given)) ?? [];
            const isJoined = (given: Row) => step.before.some(row => joined_to.get(given)?.includes(partners[copy].get(row)!));
            // the build can lack the inserter to the stands before, so a row that nothing joins to them counts too, where that can pay
            for (const [some, at_least] of [[free.filter(isJoined), 0], [[...free.filter(given => !isJoined(given)), undefined], LOST.inserters * step.before.length]] as const) {
                if (so_far + Math.max(at_least, part.least[at]) >= best.cost) return;
                const options = some.map(given => {
                    const option = settle(copy, step, given);
                    giveBack(copy, option.pairs);
                    return option;
                }).sort((a, b) => a.more - b.more || a.left_behind - b.left_behind);
                tries -= options.length;
                for (const option of options) {
                    if (at === 0) tries = TRIES / options.length;
                    if (so_far + option.more + part.least[at + 1] >= best.cost || (tries < 0 && best.cost < Infinity)) break;
                    take(copy, option.pairs);
                    next(at + 1, so_far + option.more, [...pairs, ...option.pairs]);
                    giveBack(copy, option.pairs);
                }
            }
        };
        next(0, 0, []);
        const belts = take(copy, best.pairs);
        giveBack(copy, best.pairs);
        return { part, copy, ...best, without_belts: best.cost - belts };
    };

    // ---- all parts of all copies
    // what fits best goes first, so that a copy which the build has only in part takes no row of a whole one
    const placements: Placement<Row>[] = [];
    const open = partners.length === 0 ? [] : parts.map(part => ({ part, copy: 0 }));
    while (open.length > 0) {
        const found = open.map(it => ({ it, placement: search(it.part, it.copy) }));
        const over = ({ part, cost: all }: Placement<Row>) => all - part.least[0];
        const { it, placement } = found.reduce((a, b) => over(b.placement) < over(a.placement) || (over(b.placement) === over(a.placement) && b.placement.copy < a.placement.copy) ? b : a);
        take(placement.copy, placement.pairs);
        placements.push(placement);
        it.copy += 1;
        if (it.copy === partners.length) open.splice(open.indexOf(it), 1);
    }
    // one part can have taken what another needs more
    const wants = ({ part }: Placement<Row>, { pairs }: Placement<Row>) => part.steps.some(({ stand }) => pairs.some(([, given]) => given !== undefined && stand?.like.includes(given)));
    for (let better = true; better;) {
        better = false;
        for (let a = 0; a < placements.length; a++) for (let b = a + 1; b < placements.length; b++) {
            const were = [placements[a], placements[b]];
            if (were[0].part === were[1].part || !wants(were[0], were[1]) && !wants(were[1], were[0])) continue;
            const cost_before = sum(were.map(it => it.without_belts)) - sum(were.map(({ copy, pairs }) => giveBack(copy, pairs)));
            const second = search(were[1].part, were[1].copy);
            take(second.copy, second.pairs);
            const first = search(were[0].part, were[0].copy);
            giveBack(second.copy, second.pairs);
            const trade = first.cost + second.cost < cost_before;
            [placements[a], placements[b]] = trade ? [first, second] : were;
            [placements[a], placements[b]].forEach(({ copy, pairs }) => take(copy, pairs));
            better ||= trade;
        }
    }

    // an inserter whose other end is another than the sample states: what is left over at the same end of the same machine
    partners.forEach((given_of, copy) => {
        for (const [end, other] of [["source", "sink"], ["sink", "source"]] as const) for (const row of mine.inserters) {
            if (given_of.has(row) || row[end]!.type !== "machine") continue;
            const machine = partnerKey(copy, row[end]!), kind = row[other]!.type;
            const left = theirs.inserters.filter(it => !used.has(it) && keyOf(it[end]!) === machine && (kind === "chest" || it[other]!.type !== kind));
            if (left.length > 0) take(copy, [[row, left.reduce((a, b) => costOf(row, b) < costOf(row, a) ? b : a)]]);
        }
    });
    const pairsOf = (list: RowList) => partners.map(given_of => mine[list].map(row => given_of.get(row)));
    return { machines: pairsOf("machines"), drills: pairsOf("drills"), chests: pairsOf("chests"), inserters: pairsOf("inserters") };
}
