import { itemRef } from 'clock-generator/light';
import type { ConfigFormData } from '../utils/configForm/formData';
import { belt, build, inserter, machine } from './fixtures';

const JELLY = itemRef('jelly'), SEED = itemRef('jellynut-seed');

/** Jellynut processing that makes jelly onto belt 3 and drops its seeds on lane 1 of belt 4, an export belt with a rate, as a build of `setpoint` */
export function byProductForm(setpoint = JELLY): ConfigFormData {
    const lanes = (item: ReturnType<typeof itemRef>, end: object = {}) => [{ ingredient: item, stack_size: 4, ...end }, { ingredient: null, stack_size: 4 }] as ConfigFormData['belts'][number]['lanes'];
    const at = { type: 'machine' as const, id: 1 }, on = (id: number) => ({ type: 'belt' as const, id });
    return build({
        setpoint: { item: setpoint, items_per_second: 1, copies: 1 },
        machines: [machine(1, { recipe: { name: 'jellynut-processing', quality: 'normal' }, prototype: 'biochamber', crafting_speed: 2 })],
        belts: [belt(1, { lanes: lanes(itemRef('jellynut')) }), belt(2, { lanes: lanes(itemRef('nutrients')) }), belt(3, { lanes: lanes(JELLY) }),
            belt(4, { strategy: 'export', lanes: lanes(SEED, { consumption_per_second: 7.5 }) })],
        inserters: [inserter(1, { source: on(1), sink: at }), inserter(2, { source: on(2), sink: at }),
            inserter(3, { source: at, sink: on(3), filters: [JELLY] }), inserter(4, { source: at, sink: on(4), filters: [SEED] })],
    });
}
