import type { ITEM_QUALITIES } from 'clock-generator/browser';
import { parseItemKey } from 'clock-generator/light';

/** A quality of the game, as the engine lists them */
export type ItemQuality = typeof ITEM_QUALITIES[number];

/** An item as the pickers hold it: its prototype name and its quality */
export interface ItemRef { name: string; quality: ItemQuality }

/**
 * The one seam between the form's item keys (`iron-ore`, `iron-ore/uncommon`; `""` for no item) and the pickers' items,
 * until the config holds items as `{ name, quality }` itself.
 */
export function refOfKey(key: string): ItemRef | null {
    if (key === '') return null;
    return parseItemKey(key) ?? { name: key, quality: 'normal' };
}

/** The form's key of an item: the bare name for normal quality, `""` for no item */
export function keyOfRef(ref: ItemRef | null): string {
    if (ref === null) return '';
    return ref.quality === 'normal' ? ref.name : `${ref.name}/${ref.quality}`;
}
