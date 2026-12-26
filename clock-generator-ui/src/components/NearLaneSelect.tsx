import { Box, Tooltip } from '@mui/material';
import type { ItemRef } from 'clock-generator/light';
import { useId, useState } from 'react';
import { useGameNames } from '../hooks/useGameNames';
import type { BeltFormData, InserterFormData } from '@/utils/configForm/formData';
import { nearLaneItems, withNearLane } from '../utils/nearLane';
import { isFrontPickup } from '../utils/pickupGeometry';
import { GameName } from '@/controls/GameName';
import { ItemIcon } from '@/controls/FactorioIcon';
import { SelectField } from '@/controls/SelectField';

const LABEL = 'Nearest lane of the belt';
const HELP = 'An inserter takes from the lane nearest to it first when its machine takes both items. Not set, the inserter tries lane 1 first. '
    + 'A legendary stack inserter follows the order of the items that its filters allow; into a rocket silo it follows the order on the belt.';
const NOT_SET = 'Not set';
const BEND_HELP = 'This bend pickup takes from lane 1 first. Its supported layout fixes the lane.';
const MAPPED_BEND_HELP = 'The bend layout sets which physical line each lane uses.';

interface NearLaneSelectProps {
    source: InserterFormData['source'];
    belts: BeltFormData[];
    onChange: (source: InserterFormData['source']) => void;
    /** "Inserter 3": added to the accessible name where several rows have the same select */
    entity_label?: string;
    /** For a List row: no helper text under the field, the same sentence in a tooltip instead */
    compact?: boolean;
}

/**
 * Which lane of its belt an inserter is nearest to, which it takes from first. Shown for a front pickup, and for any
 * other when the source is a belt whose two lanes carry different items. The List row and the diagram's inserter dialog both use it.
 */
/** A lane's icon and "Lane 1: bioflux"; the text ends in an ellipsis where the field is narrow, with the whole in its title */
function LaneText({ lane, item }: { lane: number; item: ItemRef | null }) {
    const { itemLabel } = useGameNames();
    const text = `Lane ${lane}: ${item ? itemLabel(item) : 'empty'}`;
    return (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
            {/* the text names the item: the icon's alt would say it twice ("Bioflux Lane 1: Bioflux") */}
            {item && <Box component="span" aria-hidden sx={{ display: 'flex', flexShrink: 0 }}>
                <ItemIcon item={item} size={18} alt="" />
            </Box>}
            <Box component="span" title={text} sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Lane {lane}: {item ? <GameName id={item} with_quality_pip /> : 'empty'}</Box>
        </Box>
    );
}

export function NearLaneSelect({ source, belts, onChange, entity_label, compact }: NearLaneSelectProps) {
    const help_id = useId();
    const [tip_open, setTipOpen] = useState(false);
    const [menu_open, setMenuOpen] = useState(false);
    const fixed_lane = source.pickup_layout?.startsWith('bend-');
    const front = isFrontPickup(source);
    const lanes = nearLaneItems(source, belts);
    if (!lanes) return null;
    // the help is about a machine that takes both items and a lane not set: neither is so at a front pickup
    const help = front ? undefined : source.pickup_lane_lines ? MAPPED_BEND_HELP : fixed_lane ? BEND_HELP : HELP;

    const field = (
        <SelectField
            fullWidth={!compact}
            label={LABEL}
            helper_text={compact ? undefined : help}
            value={source.near_lane ?? 0}
            options={[0, 1, 2] as const}
            onChange={lane => onChange(withNearLane(source, lane))}
            // narrow in a row, so the row keeps to one line at 1440; a long lane name ends in an ellipsis
            sx={compact ? { width: 160 } : undefined}
            // the help tooltip would cover the open list
            onOpen={() => { setMenuOpen(true); setTipOpen(false); }}
            onClose={() => setMenuOpen(false)}
            render={lane => lane === 0 ? NOT_SET : <LaneText lane={lane} item={lanes[lane - 1]} />}
            disabled={lane => front ? lane === 0 : Boolean(fixed_lane) && (lane === 0 || lane !== source.near_lane)}
            input_aria_label={entity_label ? `${LABEL}, ${entity_label}` : undefined}
            described_by={compact && help ? help_id : undefined}
        />
    );

    if (!compact || !help) return field;
    return (
        <>
            <Tooltip
                title={help}
                describeChild
                open={tip_open && !menu_open}
                onOpen={() => setTipOpen(true)}
                onClose={() => setTipOpen(false)}
            >
                {field}
            </Tooltip>
            {/* hidden, but aria-describedby still reads it */}
            <span id={help_id} hidden>{help}</span>
        </>
    );
}
