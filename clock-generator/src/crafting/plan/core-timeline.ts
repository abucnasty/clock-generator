// The timeline recording of a run the core made (clock-generator-core/crates/core/src/recording/timeline.rs): the frame of each
// entity (what timeline-recording.ts `addEntity` names: type, items, ends, notes, each signal's label, group, unit, item and
// limit) from the config's entities, and the values the core recorded, by entity id and signal id. The shapes, key
// orders and words are those of `TimelineRecorder`, so a recording made here equals TypeScript's by value.
import { z } from "zod";
import { ItemMap, isItemRef, type ItemRef } from "../../data/item-ref";
import { Chest, Entity, handSizeFor, type EntityRegistry } from "../../entities";
import type { TimelineEntity, TimelineEvent, TimelineRecording, TimelineRecordingOptions, TimelineSeries } from "../timeline-recording";

type Details = Omit<TimelineSeries, "ticks" | "values">;

/** Each entity's frame in the registry's order, with its signals' details (`addEntity`'s, timeline-recording.ts 102-161) */
function framesOf(registry: EntityRegistry, idOf: (item: ItemRef) => number): { entity: TimelineEntity; details: Details[] }[] {
    return registry.getAll().map(model => {
        const id = model.entity_id.id;
        const type = Entity.isMachine(model) ? "machine" : Entity.isInserter(model) ? "inserter"
            : Entity.isDrill(model) ? "drill" : Entity.isBelt(model) ? "belt" : "chest";
        const entity: TimelineEntity = { id, type, items: [], signals: [] };
        const details: Details[] = [];
        const add = (signal: Details) => details.push(signal);
        if (Entity.isMachine(model)) {
            entity.recipe = model.metadata.recipe.name;
            entity.items = model.outputs.map(output => output.item_name);
            for (const input of model.inputs.values()) add({ id: `input:${idOf(input.item_name)}`, label: "Ingredient", group: "inventory", unit: "items", item: input.item_name, limit: input.automated_insertion_limit.quantity });
            for (const output of model.outputs) add({ id: `output:${idOf(output.item_name)}`, label: "Output", group: "inventory", unit: "items", item: output.item_name, limit: output.outputBlock.ingredients_blocked_at });
            add({ id: "state", label: "Machine state", group: "state", unit: "state" });
            add({ id: "craft", label: "Craft progress", group: "progress", unit: "%", limit: 100 });
            add({ id: "bonus", label: "Productivity progress", group: "progress", unit: "%", limit: 100 });
            add({ id: "produced", label: "Main product made since tick 0", group: "production", unit: "items", item: model.output.item_name });
            add({ id: "pending", label: "Products awaiting output room", group: "production", unit: "items", item: model.output.item_name });
            const fuel = model.fuel_slot;
            if (fuel !== undefined) {
                add({ id: "fuel", label: "Fuel slot", group: "fuel", unit: "items", item: fuel.fuel.item_name, limit: fuel.automated_insertion_limit });
                add({ id: "burning", label: "Burning fuel remaining", group: "fuel", unit: "MJ" });
            }
        } else if (Entity.isInserter(model)) {
            entity.source = model.source.entity_id.id;
            entity.sink = model.sink.entity_id.id;
            entity.items = [...model.filtered_items];
            add({ id: "state", label: "Inserter state", group: "state", unit: "state" });
            add({ id: "enabled", label: "Circuit enabled", group: "state", unit: "enabled" });
            add({ id: "hand", label: "Items in hand", group: "hand", unit: "items", limit: Math.max(model.metadata.stack_size, ...entity.items.map(item => handSizeFor(model, item))) });
            add({ id: "hand-item", label: "Item in hand", group: "hand", unit: "state" });
        } else if (Entity.isDrill(model)) {
            entity.items = [model.item.name];
            entity.sink = model.sink_id.id;
            add({ id: "state", label: "Drill state", group: "state", unit: "state" });
            add({ id: "buffer", label: "Mined items in buffer", group: "inventory", unit: "items", item: model.item.name });
            entity.note = "The drill model does not simulate a mining-progress bar. Inspect its target inventory and enable windows.";
        } else if (Entity.isChest(model)) {
            entity.items = model.getItemFilters();
            const constant = Chest.isInfinityChest(model);
            for (const item of entity.items) add({ id: `stock:${idOf(item)}`, label: constant ? "Configured supply" : "Contents", group: "inventory", unit: "items", item, ...(constant ? {} : { limit: model.getCapacity(item) }) });
            if (Chest.isInfinityChest(model)) entity.note = model.remove_unfiltered_items
                ? (entity.items.length ? "Configured items are a constant supply. Unfiltered incoming items are removed." : "All incoming items are removed. This chest supplies no items.")
                : "Infinity chest contents are a configured supply, not a finite inventory.";
        } else if (Entity.isBelt(model)) {
            entity.items = model.lanes.flatMap(lane => lane.ingredient_name === null ? [] : [lane.ingredient_name]);
            entity.note = "Input belts model a constant supply. Physical belt occupancy is not recorded; inspect connected pickups and deliveries.";
        }
        return { entity, details };
    });
}

/** The core's values (`Timeline::value`), its codec markers read */
const TimelineNumber = z.custom<number>(value => typeof value === "number");
const TimelineItemIndex = z.number().int().nonnegative().nullable();
const TimelineEventKind = z.enum(["pickup", "drop", "craft-start", "craft-complete", "productivity-payout", "produce"]);
const CoreTimelineSchema = z.object({
    end_tick: TimelineNumber,
    truncated: z.boolean(),
    requested_ticks: TimelineNumber,
    ticks_before_recording: TimelineNumber,
    items: z.array(z.custom<ItemRef>(isItemRef)),
    entities: z.array(z.tuple([z.string(), z.array(z.tuple([
        z.string(), z.array(TimelineNumber), z.array(z.union([TimelineNumber, z.string(), z.null()])),
    ]))])),
    events: z.array(z.tuple([z.string(), TimelineEventKind, TimelineNumber, TimelineNumber, TimelineItemIndex])),
});

export type CoreTimeline = z.infer<typeof CoreTimelineSchema>;

/**
 * The run's `timeline_recording` (`TimelineRecorder.recording("clock", ...)`) from the core's values; throws where the core's
 * entities or signals are not the frame's (each signal recorded once, every one the core gave read)
 */
export function timelineOf(registry: EntityRegistry, options: TimelineRecordingOptions, copies: number, answer: unknown): TimelineRecording {
    const core = CoreTimelineSchema.parse(answer);
    const index = new ItemMap(core.items.map((item, index) => [item, index] as const));
    const idOf = (item: ItemRef): number => {
        const id = index.get(item);
        if (id === undefined) throw new Error(`timeline_recording: missing item ${JSON.stringify(item)}`);
        return id;
    };
    const itemOf = (id: number | string | null): ItemRef | null => {
        if (id === null) return null;
        const item = typeof id === "number" ? core.items[id] : undefined;
        if (item === undefined) throw new Error(`timeline_recording: invalid item index ${id}`);
        return item;
    };
    const recorded = new Map(core.entities.map(([id, signals]) => [id, new Map(signals.map(([signal, ticks, values]) => [signal, { ticks, values }]))]));
    let used = 0;
    const frames = framesOf(registry, idOf);
    for (const { entity, details } of frames) {
        const values = recorded.get(entity.id);
        if (details.length === 0 && values === undefined) continue;
        if (values === undefined || values.size !== details.length) throw new Error(`timeline_recording: the core's signals of ${entity.id} are not the frame's`);
        used += 1;
        for (const signal of details) {
            const series = values.get(signal.id);
            if (series === undefined) throw new Error(`timeline_recording: no signal ${signal.id} of ${entity.id} from the core`);
            const samples = signal.id === "hand-item" ? series.values.map(itemOf) : series.values;
            entity.signals.push({ ...signal, ticks: series.ticks, values: samples });
        }
    }
    if (used !== recorded.size) throw new Error("timeline_recording: the core recorded an entity the config has not");
    const by_id = new Map(frames.map(({ entity }) => [entity.id, entity]));
    const events: TimelineEvent[] = core.events.map(([entity_id, kind, tick, amount, item]) => {
        if (kind === "pickup" || kind === "drop") {
            const inserter = by_id.get(entity_id)!;
            return { entity_id, kind, source: inserter.source, sink: inserter.sink, tick, amount, item: itemOf(item) ?? undefined };
        }
        return kind === "produce" ? { entity_id, kind, item: itemOf(item) ?? undefined, tick, amount } : { entity_id, kind, tick, amount };
    });
    return { version: 1, mode: "clock", start_tick: 0, end_tick: core.end_tick, window_cycle_ticks: options.window_cycle_ticks,
        requested_ticks: core.requested_ticks, ticks_before_recording: core.ticks_before_recording, ticks_per_second: 60, copies,
        truncated: core.truncated, entities: frames.map(({ entity }) => entity), events };
}
