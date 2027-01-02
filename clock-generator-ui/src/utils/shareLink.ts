import type { ItemRef } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import { itemTitle } from './buildLibrary';
import { copiesText, formatRateText } from './numberText';
import { productKindOf } from './fluids';
import { countOf } from './undoSnapshot';

/**
 * Whether a page's hash is a share link, `#build=…`. The page no longer makes or opens them: each holds a build from
 * before the Layout view.
 */
export const isShareHash = (hash: string): boolean => hash.startsWith('#build=');

/**
 * "Logistic science pack at 240/s · 11 copies · 1 machine, 3 inserters, 2 belts", leaving out what there is none of.
 */
export function sharedBuildSummary(config: Config, itemLabel: (item: ItemRef) => string): string {
    const { item, items_per_second, copies, counts: target_counts } = config.setpoint;
    const counts = [
        [config.machines.length, 'machine', 'machines'],
        [config.drills?.configs.length ?? 0, 'drill', 'drills'],
        [config.inserters.length, 'inserter', 'inserters'],
        [config.belts.length, 'belt', 'belts'],
        [config.chests?.length ?? 0, 'chest', 'chests'],
    ] as const;
    const rate = `${formatRateText(items_per_second, { product_kind: productKindOf(item) })}${target_counts === 'destroyed' ? ' destroyed' : ''}`;
    const parts = [
        `${item === null ? 'No setpoint item' : itemTitle(item, itemLabel)} at ${rate}`,
        copiesText(copies),
    ];
    const entities = counts.filter(([n]) => n > 0).map(([n, one, many]) => countOf(n, one, many));
    if (entities.length > 0) parts.push(entities.join(', '));
    return parts.join(' · ');
}
