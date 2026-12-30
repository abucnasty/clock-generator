import { useId } from 'react';
import { Box, Tooltip, Typography } from '@mui/material';
import {
    BELT_FORM_DEFAULT_STACK_SIZE,
    BELT_STRATEGIES,
    LANE_CONSUMPTION_TOOLTIP,
    beltStrategyUpdate,
    laneFieldUpdate,
    type BeltFormData,
    type BeltLaneFormData,
    type BeltStrategyFormValue,
} from '@/utils/configForm/formData';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { StackSizeField } from '@/components/StackSizeField';
import { GameName } from '@/controls/GameName';
import { FlowDirectionField, LaneEndField, LaneRateField, LaneSharingField } from '@/components/LaneFactFields';
import { OptionWithNote, SelectField } from '@/controls/SelectField';
import { entityLabel } from 'clock-generator/light';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import { useGameNames } from '@/hooks/useGameNames';
import { LANE_FACT_COPY, isTakenLane, type FormLaneFacts } from '@/utils/laneFacts';

export function BeltStrategyField({ belt, onChange, dialog = false }: {
    belt: BeltFormData; onChange: (update: Partial<BeltFormData>) => void; dialog?: boolean;
}) {
    // the field shows the chosen strategy as the list does: with what it does under it in the dialog, on hover in a row
    const shown = (value: BeltStrategyFormValue) => {
        const strategy = BELT_STRATEGIES.find(strategy => strategy.value === value) ?? { label: value, description: '' };
        return dialog ? <OptionWithNote label={strategy.label} note={strategy.description} />
            : <Tooltip title={strategy.description} placement="right" describeChild><span>{strategy.label}</span></Tooltip>;
    };
    return <SelectField label="Strategy" fullWidth value={belt.strategy ?? 'normal'} options={BELT_STRATEGIES.map(strategy => strategy.value)}
        render={shown} onChange={value => onChange(beltStrategyUpdate(belt, value))}
        input_aria_label={dialog ? SELECT_NAMES.beltStrategy : `${SELECT_NAMES.beltStrategy}, ${entityLabel('belt', belt.id)}`}
        sx={dialog ? { '& .MuiSelect-select': { whiteSpace: 'normal', overflowWrap: 'anywhere' } } : undefined} />;
}

export function BeltLaneFields({ belt, item_names, read_only, onChange, dialog = false, facts = null, copies = 1 }: {
    belt: BeltFormData; item_names: string[]; read_only: boolean; onChange: (update: Partial<BeltFormData>) => void; dialog?: boolean;
    /** The lanes as the engine reads them: a lane's role says which facts it has, and a fact it does not state shows the engine's in grey */
    facts?: FormLaneFacts | null;
    /** The copies of the build: the sharing of a lane is asked where there is more than one */
    copies?: number;
}) {
    const updateLane = <K extends keyof BeltLaneFormData>(index: number, field: K, value: BeltLaneFormData[K] | undefined) => {
        const lanes = [...belt.lanes] as BeltFormData['lanes'];
        lanes[index] = laneFieldUpdate(lanes[index], field, value);
        onChange({ lanes });
    };
    const { itemLabel } = useGameNames();
    const note_id = useId();
    const fact_sx = { flex: '1 1 140px', minWidth: 'min(140px, 100%)' };
    return <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mb: dialog ? 2 : 1.5 }}>
            <FlowDirectionField value={belt.flow_direction} owner_name={entityLabel('belt', belt.id)} sx={{ flex: '1 1 240px', minWidth: 'min(240px, 100%)' }}
                onChange={flow_direction => onChange({ flow_direction })} />
        </Box>
        {belt.lanes.map((lane, index) => {
            const fact = facts?.of(belt.id, index + 1 as 1 | 2);
            // the engine's values in grey only where it gave the roles; a stated value is shown whatever the engine can tell
            const engine = fact?.role !== undefined ? fact : undefined;
            const owner = `${entityLabel('belt', belt.id)}, lane ${index + 1}`;
            // an inserter takes from it, or it states an end; never beside a consumption rate, which makes the end infinite
            const end_shown = lane.consumption_per_second === undefined && (isTakenLane(fact) || lane.lane_end !== undefined);
            const supply_shown = isTakenLane(fact) || lane.supply_rate !== undefined;
            // an empty lane is nobody's, except where the build drops onto its belt or the drop spacing reads the sharing of both lanes
            const sharing_asked = lane.ingredient !== null || engine?.role === 'output' || engine?.role === 'buffer' || engine?.drop_spacing === true;
            // never an empty field: where the engine cannot give the lane's facts, only a stated sharing shows
            const sharing_shown = (copies > 1 && engine !== undefined && sharing_asked) || lane.sharing !== undefined;
            const by_product = belt.strategy === 'export' && fact?.by_product ? lane.ingredient : null;
            const rate = belt.strategy === 'export' && <Box sx={{ flexShrink: 0 }}>
                <LaneRateField label="Consumed /s" value={lane.consumption_per_second} described_by={by_product === null ? undefined : `${note_id}-${index}`}
                    onChange={value => updateLane(index, 'consumption_per_second', value)} sx={{ width: 120 }} />
            </Box>;
            return <Box key={index} sx={dialog
                ? { display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center', mb: 2 }
                : { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 1, alignItems: 'start', mb: 1, minWidth: 0 }}>
                <Box sx={dialog ? { display: 'contents' } : { display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'flex-start', minWidth: 0 }}>
                <Typography variant="body2" sx={{ width: dialog ? 56 : 60, flexShrink: 0, pt: dialog ? 0 : 1 }}>Lane {index + 1}:</Typography>
                {read_only ? <Typography variant="body2" sx={{ overflowWrap: 'anywhere', pt: dialog ? 0 : 1, flex: '1 1 100%' }}>{lane.ingredient ? <>Ingredient: <GameName id={lane.ingredient} icon_size={16} /></> : 'No item'}. Stack size: {lane.stack_size} (read-only).</Typography> : <>
                    {dialog && <ItemPickerField value={lane.ingredient} options={item_names} label="Ingredient" input_aria_label={`Ingredient, ${owner}`}
                        onChange={value => updateLane(index, 'ingredient', value)} sx={{ flex: '1 1 200px', minWidth: 'min(200px, 100%)' }} />}
                    <StackSizeField value={lane.stack_size} min={1}
                        onValueChange={value => updateLane(index, 'stack_size', value ?? BELT_FORM_DEFAULT_STACK_SIZE)}
                        sx={{ width: dialog ? 110 : 100, maxWidth: '100%', flexShrink: 0 }} />
                </>}
                {end_shown && <LaneEndField value={lane.lane_end?.kind} engine_end={lane.lane_end === undefined ? engine?.end : undefined} owner_name={owner}
                    onChange={kind => updateLane(index, 'lane_end', kind === undefined ? undefined : { kind })} sx={fact_sx} />}
                {supply_shown && <LaneRateField value={lane.supply_rate} capacity={engine?.capacity} input_aria_label={`${LANE_FACT_COPY.supplyRate}, ${owner}`}
                    onChange={rate => updateLane(index, 'supply_rate', rate)} sx={fact_sx} />}
                {sharing_shown && <LaneSharingField value={lane.sharing} engine_sharing={lane.sharing === undefined ? engine?.sharing : undefined} owner_name={owner}
                    onChange={sharing => updateLane(index, 'sharing', sharing)} sx={fact_sx} />}
                {rate && (by_product === null ? <Tooltip title={LANE_CONSUMPTION_TOOLTIP} describeChild>{rate}</Tooltip> : rate)}
                </Box>
                {by_product !== null && <Typography id={`${note_id}-${index}`} variant="body2" color="textSecondary" sx={{ flex: '1 1 100%' }}>
                    {LANE_FACT_COPY.byProductRate(itemLabel(by_product))}
                </Typography>}
            </Box>;
        })}
    </Box>;
}
