// The game's Fluids group, as the item picker lists it
import itemPickerGroups from '../data/itemPickerGroups.json';

/** The fluids: a setpoint that counts an item made can count one, and a fluid has no quality */
export const FLUIDS: ReadonlySet<string> = new Set(itemPickerGroups.find(group => group.id === 'fluids')?.items ?? []);
