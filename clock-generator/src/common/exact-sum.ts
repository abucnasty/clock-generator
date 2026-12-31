/**
 * Exact IEEE-754 correctly-rounded sum of finite numbers (Shewchuk's adaptive expansion).
 * Produces the same float64 value for every permutation of inputs without a tolerance band.
 */
export function exactSum(values: readonly number[]): number {
    const partials: number[] = [];
    for (let x of values) {
        if (x === 0) continue;
        let i = 0;
        for (let j = 0; j < partials.length; j++) {
            let y = partials[j];
            if (Math.abs(x) < Math.abs(y)) {
                const swap = x;
                x = y;
                y = swap;
            }
            const hi = x + y;
            const lo = y - (hi - x);
            if (lo !== 0) partials[i++] = lo;
            x = hi;
        }
        partials.length = i;
        if (x !== 0) partials.push(x);
    }
    let n = partials.length;
    if (n === 0) return 0;
    let hi = partials[--n];
    while (n > 0) {
        const x = hi;
        const y = partials[--n];
        hi = x + y;
        const lo = y - (hi - x);
        if (lo !== 0) {
            if (n > 0 && ((lo < 0 && partials[n - 1] < 0) || (lo > 0 && partials[n - 1] > 0))) {
                const y2 = lo * 2;
                const x2 = hi + y2;
                if (y2 === x2 - hi) hi = x2;
            }
            break;
        }
    }
    return hi;
}
