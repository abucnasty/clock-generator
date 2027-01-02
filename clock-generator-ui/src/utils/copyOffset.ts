// Where the next copy of a build stands, as the form shows it (tiles and a side) and the config keeps it (a step)

export interface CopyOffset { x: number; y: number }

type Side = 'east' | 'west' | 'north' | 'south';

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

/**
 * Whether the page asks where the next copy stands: wherever the build has more than one copy, whether it states the gap
 * or not, as the check of the copies' lanes and drops reads it
 */
export function asksCopyOffset(setpoint: { copies: number }): boolean {
    return setpoint.copies > 1;
}
