import Fraction, { fraction } from "./fraction";

/** A productivity bonus in percent: finite and not negative; over 100 is allowed */
export class ProductivityPercent {
    private constructor(private readonly percent: number) {}

    /** Throws on a value the config schema refuses too: only a config that was not checked can hold one */
    static of(percent: number): ProductivityPercent {
        if (!Number.isFinite(percent) || percent < 0) throw new Error(`Invalid productivity percent: ${percent}`);
        return new ProductivityPercent(percent);
    }

    /** Bonus crafts a craft: 0.5 for 50 percent. Divide before you multiply: another order can change the last bit of a product */
    get ratio(): number {
        return this.percent / 100.0;
    }

    /** What productivity multiplies an amount by: 3/2 for 50 percent. Made from the percent, since the ratio is already rounded */
    get factor(): Fraction {
        return fraction(1).add(fraction(this.percent).divide(100));
    }
}
