import assert from '../common/assert';
import type { BeltConfig, InserterConfig } from '../config';
import { byProductRuleOf } from '../config/by-product-lanes';
import { isItemRef, type ItemRef } from '../data/item-ref';
import { own } from './assemble-data';
import { knownLaneItem, type BuildFlows } from './flows-helpers';
import type { BeltId, InserterId } from './ids';
import type { ImportInputs, ImportQuestion } from './outcome';
import type { QuestionLayout } from './question-layout';

type Listed = Parameters<typeof byProductRuleOf>[0];

/**
 * Whether the item on the line that starts at a piece is a by-product of the build with this setpoint item (by-product-lanes.ts);
 * never without one. A belt with an open lane has no id yet: every belt stands here by its place too, as a negative id, with
 * the inserters held back for it.
 */
export function byProductLanesOf(listed: Listed, layout: QuestionLayout, flows: BuildFlows, heldRow: (held: InserterId) => InserterConfig,
    setpoint_item: ItemRef | null): (first: number, item: ItemRef) => boolean {
    if (setpoint_item === null) return () => false;
    const byPlace = (end: InserterId["source"]) => end.type === "belt" ? { ...end, id: -end.id } : end;
    const isByProduct = byProductRuleOf({
        ...listed,
        belts: [...listed.belts, ...layout.lines.map(({ first, place }) => ({
            id: -place, lanes: ([1, 2] as const).map(lane => ({ ingredient: knownLaneItem(flows, first, lane), stack_size: 1 })),
        }) as BeltConfig)],
        inserters: [...listed.inserters, ...layout.held.inserters.map(held => heldRow({ ...held, source: byPlace(held.source), sink: byPlace(held.sink) }))],
    }, setpoint_item);
    const belt_of = new Map(layout.lines.map(line => [line.first, line.belt ?? -line.place]));
    return (first, item) => isByProduct(belt_of.get(first)!, item);
}

/**
 * The question of each lane that asks how many items a second leave it. An answer above 0 goes into `rates` and a by-product's
 * lane into `by_products`, both by `<line>:<lane>`; neither is asked.
 */
export function askExportRates(lanes: readonly (readonly [number, 1 | 2])[], build: {
    flows: BuildFlows; answers: ImportInputs["answers"]; belt_places: ReadonlyMap<number, number>; isByProduct: ReturnType<typeof byProductLanesOf>;
}, rates: Map<string, number>, by_products: Set<string>): ImportQuestion[] {
    return lanes.flatMap(([first, lane]): ImportQuestion[] => {
        const item = knownLaneItem(build.flows, first, lane);
        assert(item !== null, "An export rate requires an item");
        if (build.isByProduct(first, item)) {
            by_products.add(`${first}:${lane}`);
            return [];
        }
        const key = `lane-export:${first}:${lane}`;
        const text = own(build.answers, key);
        const answer = !isItemRef(text) && typeof text === "string" ? Number(text) : NaN;
        if (Number.isFinite(answer) && answer > 0) {
            rates.set(`${first}:${lane}`, answer);
            return [];
        }
        return [{ key, kind: "lane-export", subject: { label: `Belt ${build.belt_places.get(first)}`, entity_number: first, lane, item }, candidates: [] }];
    });
}

/** A belt row with the answered rates of its lanes, as an export, and the infinite end of its by-products' lanes; both by `<line>:<lane>` */
export function withExports(belt: BeltConfig, { lines, lane_lines }: BeltId, rates: ReadonlyMap<string, number>, by_products: ReadonlySet<string>): BeltConfig {
    const lanes = belt.lanes.map((lane, index) => {
        const keys = lines.map(first => `${first}:${lane_lines?.[index]}`);
        const rate = keys.map(key => rates.get(key)).find(it => it !== undefined);
        if (rate !== undefined && lane.ingredient !== null) return { ...lane, consumption_per_second: rate };
        return keys.some(key => by_products.has(key)) ? { ...lane, lane_end: { kind: "infinite" } } : lane;
    });
    return { ...belt, lanes, ...(lanes.some(lane => "consumption_per_second" in lane) && { strategy: "export" }) } as BeltConfig;
}
