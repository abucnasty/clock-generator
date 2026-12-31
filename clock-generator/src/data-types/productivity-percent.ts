import Fraction, { fraction } from "./fraction";

/** Bonus crafts a craft: 0.5 for 50 percent. The division comes first: another order can change the last bit of a product */
export function productivityRatioOf(percent: number): number {
    return percent / 100.0;
}

/** What productivity multiplies an amount by, exact: 3/2 for 50 percent. The ratio is a rounded double, so it cannot give this */
export function productivityFactorOf(percent: number): Fraction {
    return fraction(1).add(fraction(percent).divide(100));
}
