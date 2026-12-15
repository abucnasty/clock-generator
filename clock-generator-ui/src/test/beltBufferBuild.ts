import type { Config } from 'clock-generator/browser';
import type { ConfigFormData } from '../utils/configForm/formData';
import { belt, bufferChest, build, infinityChest, inserter, machine } from './fixtures';

/**
 * Belt 1 carries iron plate on one lane; belt arm 1 drops it into chest 1, an empty infinity chest that removes nothing, and
 * taker 2 takes from chest 1 into machine 1, which makes gear wheels
 */
export const beltBufferForm = (fields: Partial<ConfigFormData> = {}): ConfigFormData => build({
    machines: [machine(1)],
    belts: [belt(1, { lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] as ConfigFormData['belts'][number]['lanes'] })],
    inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 } }), inserter(2, { source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } })],
    chests: [infinityChest(1, { remove_unfiltered_items: false })],
    ...fields,
});

/** The same build with a belt of iron plate and copper plate: two items reach chest 1 */
export const mixedBeltForm = () => beltBufferForm({
    belts: [belt(1, { lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4 }] as ConfigFormData['belts'][number]['lanes'] })],
});

/** The same build with chest 1 a buffer chest of iron plate */
export const plainBufferForm = () => beltBufferForm({ chests: [bufferChest(1, { item_filter: { name: "iron-plate", quality: "normal" } })] });

/** The belt-fed build as a config */
export const beltBufferConfig = (): Config => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, crafting_speed: 1, productivity: 0 }],
    belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
    inserters: [{ id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 } }, { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } }],
    chests: [{ type: 'infinity-chest', id: 1, item_filter: [] }],
} as unknown as Config);
