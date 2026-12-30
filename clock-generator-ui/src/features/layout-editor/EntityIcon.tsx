import { FactorioIcon } from '@/controls/FactorioIcon';
import { WithQuality } from '@/controls/QualityBadge';
import type { EditorEntity } from './model/entities';

/** What a machine makes, else the entity itself with its quality; the name is written beside it */
export function EntityIcon({ entity, size = 24, itself = false }: { entity: EditorEntity; size?: number; itself?: boolean }) {
    if (!itself && entity.kind === 'machine' && entity.row?.recipe) return <FactorioIcon name={entity.row.recipe.name} recipe size={size} alt="" />;
    return <WithQuality quality={entity.entity.quality} size={size}><FactorioIcon name={entity.entity.name} size={size} alt="" /></WithQuality>;
}
