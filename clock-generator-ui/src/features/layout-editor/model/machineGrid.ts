import type { RecipeRef } from 'clock-generator/light';
import { listedOf, type EditorEntity, type EntityOf } from './entities';

/** One line of machines that stand side by side, as the register names it */
export interface MachineLine { label: string; machines: readonly EntityOf<'machine'>[] }

/** All machines of a build where they make the same and stand in a complete grid */
export interface MachineGrid { recipe: RecipeRef; lines: readonly MachineLine[] }

const NAMES = {
    rows: { one: 'Row', two: ['Top row', 'Bottom row'] },
    columns: { one: 'Column', two: ['Left column', 'Right column'] },
} as const;

/** Half a tile is the finest step of a place in the game */
const placeOf = (value: number) => Math.round(value * 2) / 2;
const inOrder = (values: Iterable<number>) => [...new Set(values)].sort((a, b) => a - b);

/**
 * The machines in lines, for a register that shows each as its number alone. A number says enough only where it also tells
 * the place: null where the recipes differ, one has none, or a place of the grid is empty. The lines run along the longer
 * side of the grid, and along its rows where both are the same.
 */
export function machineGridOf(entities: readonly EditorEntity[]): MachineGrid | null {
    const machines = listedOf(entities, ['machine']).filter((entity): entity is EntityOf<'machine'> => entity.kind === 'machine');
    const recipe = machines[0]?.row?.recipe;
    if (!recipe || machines.some(({ row }) => row?.recipe?.name !== recipe.name || row.recipe.quality !== recipe.quality)) return null;
    const at = new Map(machines.map(machine => [`${placeOf(machine.entity.position.x)}:${placeOf(machine.entity.position.y)}`, machine]));
    const columns = inOrder(machines.map(({ entity }) => placeOf(entity.position.x)));
    const rows = inOrder(machines.map(({ entity }) => placeOf(entity.position.y)));
    if (at.size !== machines.length || at.size !== columns.length * rows.length) return null;
    const along_rows = columns.length >= rows.length;
    const names = along_rows ? NAMES.rows : NAMES.columns;
    const lines = along_rows ? rows.map(y => columns.map(x => at.get(`${x}:${y}`)!)) : columns.map(x => rows.map(y => at.get(`${x}:${y}`)!));
    const labelOf = (index: number) => lines.length === 1 ? 'Machines' : lines.length === 2 ? names.two[index] : `${names.one} ${index + 1}`;
    return { recipe, lines: lines.map((line, index) => ({ label: labelOf(index), machines: line })) };
}
