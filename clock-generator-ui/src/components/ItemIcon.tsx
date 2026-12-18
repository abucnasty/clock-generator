import type { ReactNode } from 'react';
import type { ItemRef } from 'clock-generator/light';
import { FactorioIcon } from './FactorioIcon';

/** The item's icon with a pip for its quality, and the full item name as its alt text. */
export function ItemIcon({ item, size, alt, titled, fallback, recipe }: {
    item: ItemRef; size: number; alt?: string; titled?: boolean; fallback?: ReactNode; recipe?: boolean;
}) {
    return <FactorioIcon name={item} size={size} alt={alt} titled={titled} fallback={fallback} recipe={recipe} with_quality />;
}
