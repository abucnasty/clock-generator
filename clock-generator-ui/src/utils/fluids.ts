// The game's Fluids group, as the item picker lists it
import itemPickerGroups from '../data/itemPickerGroups.json';

/** The fluids: a setpoint that counts an item made can count one, and a fluid has no quality */
export const FLUIDS: ReadonlySet<string> = new Set(itemPickerGroups.find(group => group.id === 'fluids')?.items ?? []);

/** The product kind for an item ID when only the game's picker catalog is available. */
export const productKindOf = (item: string): 'fluid' | undefined => FLUIDS.has(item) ? 'fluid' : undefined;
