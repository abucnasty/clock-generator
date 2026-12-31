import type { EditData } from 'clock-generator/light';

/**
 * True when `from` and `to` have the same tile width and height parity (odd vs even) in `edit_data`,
 * so changing prototype keeps the entity aligned to the tile grid in clear space.
 */
export function hasSameFootprintParity(from: string, to: string, edit_data: EditData | null): boolean {
    if (from === to) return true;
    const current = edit_data?.[from];
    const target = edit_data?.[to];
    if (
        current?.tile_width === undefined
        || current.tile_height === undefined
        || target?.tile_width === undefined
        || target.tile_height === undefined
    ) return false;
    return current.tile_width % 2 === target.tile_width % 2 && current.tile_height % 2 === target.tile_height % 2;
}
