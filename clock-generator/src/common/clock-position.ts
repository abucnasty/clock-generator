/** Position of a tick in a (possibly fractional) window cycle; float error is snapped as the game's integer clock would be */
export function clockPosition(tick: number, window_cycle_ticks: number): number {
    const position = tick % window_cycle_ticks;
    const nearest = Math.round(position);
    const snapped = Math.abs(position - nearest) < 1e-6 ? nearest : position;
    return snapped >= window_cycle_ticks ? 0 : snapped;
}
