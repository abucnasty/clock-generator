// Where the next copy of a build stands, as the form shows it (tiles and a side) and the config keeps it (a step)

export interface CopyOffset { x: number; y: number }

export const SIDES = ['east', 'west', 'north', 'south'] as const;
type Side = typeof SIDES[number];

/** The fewest tiles a gap can be: with none, the next copy stands where this one does, and the offset is left out */
export const COPY_OFFSET_MIN_TILES = 1;

/** The tiles and side a straight offset shows as; null when the offset runs off the four sides */
export function copyOffsetShown(offset: CopyOffset | undefined): { tiles: number | null; side: Side } | 'diagonal' {
    if (offset === undefined) return { tiles: null, side: 'east' };
    if (offset.y === 0) return { tiles: Math.abs(offset.x), side: offset.x < 0 ? 'west' : 'east' };
    if (offset.x === 0) return { tiles: Math.abs(offset.y), side: offset.y < 0 ? 'north' : 'south' };
    return 'diagonal';
}

/** An offset in the form's words: "3 tiles south", "2 tiles west and 5 tiles south" off the four sides */
export function copyOffsetText(offset: CopyOffset): string {
    const shown = copyOffsetShown(offset);
    return shown === 'diagonal'
        ? `${Math.abs(offset.x)} tiles ${offset.x < 0 ? 'west' : 'east'} and ${Math.abs(offset.y)} tiles ${offset.y < 0 ? 'north' : 'south'}`
        : `${shown.tiles} ${shown.tiles === 1 ? 'tile' : 'tiles'} ${shown.side}`;
}

/** The offset that tiles and a side make; undefined when there are no tiles */
export function copyOffsetOf(tiles: number | null, side: Side): CopyOffset | undefined {
    if (tiles === null || !(tiles > 0)) return undefined;
    return side === 'east' ? { x: tiles, y: 0 } : side === 'west' ? { x: -tiles, y: 0 } : side === 'north' ? { x: 0, y: -tiles } : { x: 0, y: tiles };
}

/**
 * Whether the form asks where the next copy stands: wherever the build has more than one copy, whether it states the gap
 * or not, as the check of the copies' lanes and drops reads it
 */
export function asksCopyOffset(setpoint: { copies: number }): boolean {
    return setpoint.copies > 1;
}
