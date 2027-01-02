import { OVERLAY } from '@/theme/tokens';
import { Box } from '@mui/material';
import type { ItemRef } from 'clock-generator/browser';
import { useGameNames } from '../hooks/useGameNames';
import { ItemIcon } from '@/controls/FactorioIcon';

const FRAMES: Record<string, number> = { 'transport-belt': 16, 'fast-transport-belt': 32, 'express-transport-belt': 32, 'turbo-transport-belt': 64 };

interface BeltLanePreviewData {
    type: string;
    lanes: readonly { ingredient: ItemRef | null; stack_size: number }[];
}

/** A static eastbound tile: the two item rows are placed on the actual game belt surface. */
export function BeltLanePreview({ belt }: { belt: BeltLanePreviewData }) {
    const { itemLabel } = useGameNames();
    const description = belt.lanes.map((lane, index) => `Lane ${index + 1}: ${lane.ingredient ? itemLabel(lane.ingredient) : 'empty'}, stack ${lane.stack_size}`).join('; ');
    return <Box component="span" role="img" aria-label={description} sx={{ position: 'relative', display: 'inline-block', width: 44, height: 39.6, overflow: 'hidden' }}>
        <Box sx={{ width: 160, height: 144, position: 'relative', transform: 'scale(0.275)', transformOrigin: 'top left' }}>
            <Box aria-hidden sx={{ position: 'absolute', width: 256, height: 256, left: -48, top: -56,
                backgroundImage: `url(/images/belt-preview/${belt.type}.png)`, backgroundSize: `${(FRAMES[belt.type] ?? 16) * 256}px 5120px`, backgroundPosition: '0 0', imageRendering: 'pixelated' }} />
            {[0, 1].map(lane_index => {
                const lane = belt.lanes[lane_index];
                if (!lane?.ingredient) return null;
                return [0, 1, 2, 3].map(position => <Box key={`${lane_index}-${position}`} sx={{ position: 'absolute', left: 17 + position * 30, top: lane_index === 0 ? 33 : 76, width: 36, height: 36, zIndex: lane_index + 1 }}>
                    {Array.from({ length: Math.min(4, Math.max(1, lane.stack_size)) }, (_, stack_index) => <Box key={stack_index} aria-hidden sx={{ position: 'absolute', left: 0, bottom: stack_index * 4, display: 'flex', filter: OVERLAY.stackShadow }}>
                        <ItemIcon item={lane.ingredient!} size={36} alt="" />
                    </Box>)}
                </Box>);
            })}
        </Box>
    </Box>;
}
