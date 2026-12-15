import type { ReactNode } from 'react';
import { useGameNames } from '../hooks/useGameNames';
import { keyOfRef, type ItemRef } from '../utils/itemBridge';
import { FactorioIcon } from './FactorioIcon';
import { WithQuality } from './QualityBadge';

/**
 * An item's icon with the game's pip of its quality at the bottom left; no pip for normal quality. The picture says the
 * item with its quality ("Uncommon iron ore") unless `alt` is given.
 */
export function ItemIcon({ item, size, alt, fallback }: { item: ItemRef; size: number; alt?: string; fallback?: ReactNode }) {
    const { itemLabel } = useGameNames();
    return <WithQuality quality={item.quality === 'normal' ? undefined : item.quality} size={size}>
        <FactorioIcon name={item.name} size={size} alt={alt ?? itemLabel(keyOfRef(item))} fallback={fallback} />
    </WithQuality>;
}
