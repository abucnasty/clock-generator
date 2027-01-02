import type { ConfigFormData } from '../utils/configForm/formData';
import { belt, build, infinityChest, inserter, machine } from './fixtures';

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
