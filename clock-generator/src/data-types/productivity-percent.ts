import Fraction, { fraction } from "./fraction";

/**
 * A productivity bonus in percent: a finite number, and nothing more. That it is not negative is a rule of the schema for
 * a checked config (`productivity` in config/schema-entities.ts): a draft on the page can still hold a negative one.
 */
export class ProductivityPercent {
    private constructor(private readonly percent: number) {}

    /** Throws on NaN and the infinities */
    static of(percent: number): ProductivityPercent {
        if (!Number.isFinite(percent)) throw new Error(`Invalid productivity percent: ${percent}`);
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
