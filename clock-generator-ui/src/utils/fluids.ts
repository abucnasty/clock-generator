// The game's Fluids group, as the item picker lists it
import type { ItemRef } from 'clock-generator/light';
import itemPickerGroups from '../data/itemPickerGroups.json';

/** The fluids: a setpoint that counts an item made can count one, and a fluid has no quality */
export const FLUIDS: ReadonlySet<string> = new Set(itemPickerGroups.find(group => group.id === 'fluids')?.items ?? []);

/** The product kind for an item when only the game's picker catalog is available. */
export const productKindOf = (item: ItemRef | null): 'fluid' | undefined => item && FLUIDS.has(item.name) ? 'fluid' : undefined;

/** Whether a setpoint counts a fluid: only a made setpoint can, even before a machine making it is added. */
export const isFluidSetpoint = (setpoint: { item: ItemRef | null; counts?: 'made' | 'destroyed' }): boolean =>
    setpoint.counts !== 'destroyed' && setpoint.item !== null && FLUIDS.has(setpoint.item.name);
