import { Box } from '@mui/material';
import { rateText } from '@/utils/layoutPainter';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity } from '../model/entities';

/** Items per second of a machine, as the picture prints them */
export function RateMark({ entity }: { entity: EditorEntity }) {
    const { rates } = useBuildEditor();
    if (entity.kind !== 'machine' || entity.row === null) return null;
    const rate = rates.get(entity.entity_number);
    return <Box component="span" data-machine-rate="" sx={{ flexShrink: 0, fontSize: 13, fontWeight: 600, color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{rate === undefined ? '—' : rateText(rate)}</Box>;
}
