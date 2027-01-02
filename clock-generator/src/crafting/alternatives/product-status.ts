// How a listed clock stands to each product of a build that states several, and how that follows a loss. Small and without the
// engine's registry, so that the texts of a clock (why-not-stable.ts, refused-clock.ts) can read it; the rates are measured in
// product-rates.ts.
import { sameItem, type ItemRef } from "../../data/item-ref";
import type { ExportShortfall } from "../trial/export-delivery";

/** How the rate a clock makes of a product stands to the stated one */
export type ProductStatus = "holds" | "underproduces" | "overproduces";

/** One product of a build that states several (`setpointsOf`), and what a listed clock makes of it, for all copies together */
export interface ProductRate {
    item: ItemRef;
    /** The stated rate */
    items_per_second: number;
    /** The rate the clock makes */
    made_per_second: number;
    /** `underproduces` exactly where the check found the product short; `overproduces` where it makes more than the stated rate by more than the page shows */
    status: ProductStatus;
    /** Where the copies share an output belt of the product: its rate was measured on one copy and is not checked there */
    not_checked?: "shared_output_belt";
}

/**
 * The smallest difference from the stated rate that is told as another rate: a rate this near prints as the stated one at two
 * decimals, so it is told as at the stated rate. The page has the same (`MIN_OFF_TARGET` in shownRate.ts).
 */
export const MIN_OFF_TARGET = 0.005;

export const statusOf = (made: number, stated: number, short: boolean): ProductStatus =>
    short ? "underproduces" : made - stated > MIN_OFF_TARGET ? "overproduces" : "holds";

/**
 * The products of a clock after the last check of the selected clock refused it: the rate and status of the first product, and of
 * those it found short, beside it (`products_short`) or alone, follow that loss
 */
export function productsAfterLoss(products: readonly ProductRate[], loss: { items_per_second: number; export_shortfalls?: readonly ExportShortfall[]; products_short?: readonly ExportShortfall[] }): ProductRate[] {
    return products.map((product, index) => {
        const short = [...loss.export_shortfalls ?? [], ...loss.products_short ?? []].find(it => sameItem(it.item, product.item));
        // a shortfall is of one copy: its rate over the stated rate of one copy is the share made of the stated rate of all
        if (short !== undefined) return { ...product, made_per_second: product.items_per_second * short.delivered_per_second / short.expected_per_second, status: "underproduces" };
        if (index > 0) return product;
        // the clock runs at the rate it fell to; a loss of the output alone is a loss of the first product
        const made = loss.items_per_second;
        return { ...product, made_per_second: made, status: statusOf(made, product.items_per_second, loss.export_shortfalls === undefined && made < product.items_per_second) };
    });
}
