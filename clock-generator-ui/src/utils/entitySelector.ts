import { isItemRef, type ItemRef } from "clock-generator/light";
import type { BeltFormData } from './configForm/formData';

export type SelectorEntityType = 'machine' | 'inserter' | 'drill' | 'belt' | 'chest';

export interface EntitySelection { kind: SelectorEntityType; id: number }

export interface EntitySelectorOption {
    type: SelectorEntityType;
    id: number;
    label: string;
    icon: string;
    /** The quality pip drawn on the icon */
    quality?: string;
    sublabel?: string;
    item_suffix?: string;
    ingredient_icons?: (ItemRef | string)[];
    belt?: BeltFormData;
}
export const ENTITY_TYPE_LABELS: Record<SelectorEntityType, string> = { machine: 'Machines', inserter: 'Inserters', drill: 'Mining drills', belt: 'Belts', chest: 'Chests' };
const ENTITY_TYPE_ORDER: SelectorEntityType[] = ['machine', 'inserter', 'drill', 'belt', 'chest'];
export const entitySelectorKey = (option: Pick<EntitySelectorOption, 'type' | 'id'>) => `${option.type}:${option.id}`;
export function entitySelectorDetail(option: EntitySelectorOption, label: (item: ItemRef | string) => string): string | undefined {
    if (option.sublabel !== undefined) return option.sublabel;
    const items = option.ingredient_icons?.map(label).join(option.type === 'belt' ? ' · ' : ', ');
    return items ? [items, option.item_suffix].filter(Boolean).join(' · ') : undefined;
}
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Search only the popup choices: the current value keeps its identity until the user chooses another entity. */
export function searchEntityOptions<T extends EntitySelectorOption>(options: readonly T[], query: string, itemLabel: (id: string | ItemRef) => string): T[] {
    const search = normalize(query.trim());
    return options.filter(option => normalize([
        option.label, entitySelectorDetail(option, itemLabel), option.icon, ...(option.ingredient_icons ?? []).map(item => isItemRef(item) ? item.name : item), ...(option.ingredient_icons ?? []).map(itemLabel),
    ].filter(Boolean).join(' ')).includes(search)).sort((a, b) => ENTITY_TYPE_ORDER.indexOf(a.type) - ENTITY_TYPE_ORDER.indexOf(b.type) || a.id - b.id);
}
