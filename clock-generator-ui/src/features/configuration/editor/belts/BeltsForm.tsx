import { BeltLanePreview } from '@/components/BeltLanePreview';
import { EntitySettings } from '../../list/EntitySettings';
import { memo, useContext, useId } from 'react';
import { ConfigurationFocusContext } from '../../useConfigurationFocus';
import { useConfigurationActions } from '../../useConfiguration';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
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
    type InserterFormData,
} from '@/utils/configForm/formData';
import { useEntityRows } from '@/hooks/useEntityRows';
import { PanelSection } from '@/components/Panel';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { StackSizeField } from '@/components/StackSizeField';
import { GameName } from '@/controls/GameName';
import { FlowDirectionField, LaneEndField, LaneRateField, LaneSharingField } from '@/components/LaneFactFields';
import { OptionWithNote, SelectField } from '@/controls/SelectField';
import { EntityTypeField } from '../../EntityFields';
import { SortableList } from '@/components/SortableList';
import { AddButton } from '../../list/AddRow';
import { EntityRow, EntityRowActions, EntityRowTop } from '../../list/EntityRow';
import { settingsSlotId } from '@/utils/entityLabel';
import { entityLabel } from 'clock-generator/light';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import { useGameNames } from '@/hooks/useGameNames';
import { BELT_TYPES, entityTypeLabel } from '@/components/entityTypes';
import { DROP_BELT_READ_ONLY, hasImportedBeltDrops } from '@/utils/inserterMetadata';
import type { Config } from 'clock-generator/browser';
import { LANE_FACT_COPY, beltRoleLine, inputLaneEnds, inputLanesText, isTakenLane, outputBeltSummary, type FormLaneFacts } from '@/utils/laneFacts';
import { HelpButton } from '@/controls/HelpButton';

interface BeltsFormProps {
    belts: BeltFormData[];
    /** The build's inserters: a belt with imported drop positions keeps its type and lanes read-only, as in the dialog */
    inserters: readonly InserterFormData[];
    item_names: string[];
    /** The lanes as the engine reads them; null while it cannot tell */
    lane_facts?: FormLaneFacts | null;
    /** The copies of the build */
    copies?: number;
    /** The output belt as the config states it, which the page keeps and does not edit */
    output_belt?: Config['output_belt'];
}

/** The build's belts; their edits come from the nearest Configuration provider, as the entity dialog's do */
function BeltsFormComponent({
    belts,
    inserters,
    item_names,
    lane_facts = null,
    copies = 1,
    output_belt,
}: BeltsFormProps) {
    const { addBelt, updateBelt: onUpdate, undoable: { removeBelt, reorderBelts: onReorder }, duplicate: { belts: duplicateBelt } } = useConfigurationActions();
    const context = useContext(ConfigurationFocusContext);
    const focus = context?.target;
    const input_ends = inputLaneEnds(lane_facts);
    // an empty lane has the role of the other lane and is nobody's, so it says who shares the belt only where the drop spacing reads it
    const roleLine = (belt: BeltFormData) => beltRoleLine(belt.lanes.flatMap((lane, index) => {
        const fact = lane_facts?.of(belt.id, index + 1 as 1 | 2);
        return lane.ingredient === null && !fact?.drop_spacing ? [] : [fact];
    }), copies);
    const { itemLabel } = useGameNames();
    const lanes = belts.flatMap(belt => belt.lanes);
    const common = belts.length === 0 ? [] : [
        belts.every(belt => belt.type === belts[0].type) ? entityTypeLabel(belts[0].type, itemLabel) : null,
        belts.every(belt => (belt.strategy ?? 'normal') === (belts[0].strategy ?? 'normal')) ? `${BELT_STRATEGIES.find(strategy => strategy.value === (belts[0].strategy ?? 'normal'))?.label} strategy` : null,
    ].filter(Boolean);

    // the row's delete button goes with it: the keyboard moves on to a neighbour's
    const { cardRef, add: addRow, duplicate, remove } = useEntityRows(belts, {
        labelOf: belt => entityLabel('belt', belt.id), onRemove: removeBelt, onDuplicate: duplicateBelt,
        focusAdded: context ? () => context.requestFocus(belts.at(-1)?._uuid, 'belt') : undefined,
    });

    return (
        <PanelSection
            ref={cardRef}
            level={3} compact
            title={`Belts (${belts.length})`}
            help={{
                label: 'About belt strategies',
                content: (
                    <>
                        {(common.length > 0 || lanes.length > 0 && lanes.every(lane => lane.stack_size === lanes[0].stack_size)) && <Typography variant="body2" sx={{ mb: 1 }}>
                            {common.length > 0 && `All ${belts.length} belts: ${common.join(' · ')}. `}
                            {lanes.length > 0 && lanes.every(lane => lane.stack_size === lanes[0].stack_size) && `All ${lanes.length} lanes: stack size ${lanes[0].stack_size}.`}
                        </Typography>}
                        {BELT_STRATEGIES.map((strategy) => (
                            <Typography key={strategy.value} variant="body2" sx={{ mb: 1 }}>
                                <strong>{strategy.label}:</strong> {strategy.description}
                            </Typography>
                        ))}
                        <Typography variant="body2" color="textSecondary">
                            Inserters putting items onto a belt are clocked for what the inserters in this build take off
                            it. Use an export belt when machines outside this build take items off it too.
                        </Typography>
                    </>
                ),
            }}
            actions={<>
                {input_ends !== null && input_ends.dead_end + input_ends.infinite + input_ends.unknown > 0 && (
                    <Box data-input-lanes="" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
                        <Typography variant="body2" color="textSecondary">{LANE_FACT_COPY.countLabel}</Typography>
                        <Typography variant="body2">{inputLanesText(input_ends)}</Typography>
                        <HelpButton label="About lane ends">
                            <Typography variant="body2" sx={{ mb: 1 }}><strong>{LANE_FACT_COPY.ends.dead_end}:</strong> The lane stops. The items stay on it until a hand takes them.</Typography>
                            <Typography variant="body2"><strong>{LANE_FACT_COPY.ends.infinite}:</strong> The lane continues. Every item that no hand takes moves on, as into an infinity chest.</Typography>
                        </HelpButton>
                    </Box>
                )}
                <AddButton label="Add Belt" onClick={() => addRow(addBelt)} />
            </>}
        >
            <SortableList item_keys={belts.map((b) => b._uuid)} onReorder={onReorder}>
            {belts.map((belt, belt_index) => {
                const label = entityLabel('belt', belt.id);
                const read_only = hasImportedBeltDrops(inserters, belt.id);
                return <EntityRow key={belt._uuid} kind="belt" row={belt} label={label} icon={<BeltLanePreview belt={belt} />}>
                    {drag_handle => <>
                        <EntityRowTop drag_handle={drag_handle} stack_below={700} actions={<EntityRowActions kind="belt" id={belt.id} label={label}
                            index={belt_index} count={belts.length} onReorder={onReorder} onDuplicate={duplicate} onDelete={remove} />}>
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 142px), 1fr))', gap: 1,
                                '@container belt-row (min-width: 800px)': {
                                    gridTemplateColumns: 'minmax(114px, 0.65fr) repeat(2, minmax(0, 1fr))',
                                },
                                '& .MuiOutlinedInput-root': { px: 1, fontSize: 14 },
                                '& .MuiInputAdornment-positionEnd': { ml: 0.25 } }}>
                                <EntityTypeField label="Belt Type" value={belt.type} options={BELT_TYPES} first
                                    input_ref={focus?.action === 'belt' && focus.uuid === belt._uuid ? focus.field : undefined}
                                    read_only={read_only} nameOf={value => entityTypeLabel(value, itemLabel)}
                                    input_aria_label={`${SELECT_NAMES.beltType}, ${label}`}
                                    onChange={type => onUpdate(belt_index, { type: type as BeltFormData['type'] })} sx={{ minWidth: 0, width: '100%' }} />
                                {belt.lanes.map((lane, lane_index) => <ItemPickerField key={lane_index} value={lane.ingredient} options={item_names}
                                    onChange={value => onUpdate(belt_index, { lanes: belt.lanes.map((it, i) => i === lane_index ? laneFieldUpdate(it, 'ingredient', value) : it) as BeltFormData['lanes'] })}
                                    label={`Lane ${lane_index + 1}`} input_aria_label={`Ingredient, ${label}, lane ${lane_index + 1}`}
                                    read_only={read_only} placeholder={read_only ? 'No item' : undefined} />)}
                            </Box>
                        </EntityRowTop>
                        <EntitySettings action_container_id={settingsSlotId('belt', belt.id)} label={label} tabs={[{ label: 'Lanes', content:
                            <BeltLaneFields belt={belt} item_names={item_names} read_only={read_only} facts={lane_facts} copies={copies}
                                onChange={updates => onUpdate(belt_index, updates)} /> }]}
                            summary={<Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, fontSize: 12.5,
                                '& span': { px: 0.75, bgcolor: 'var(--studio-inset)', borderRadius: '3px' } }}>
                                {roleLine(belt) !== null && <span data-belt-role="">{roleLine(belt)}</span>}
                                {(belt.strategy ?? 'normal') !== 'normal' && <span>{BELT_STRATEGIES.find(strategy => strategy.value === belt.strategy)?.label}</span>}
                                {belt.lanes.map((lane, lane_index) => <span key={lane_index}>L{lane_index + 1} stack {lane.stack_size}
                                    {belt.strategy === 'export' && (lane.consumption_per_second === undefined ? ' · Consumption automatic' : ` · Consumed ${lane.consumption_per_second}/s`)}</span>)}
                            </Box>}>
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))', gap: 1, mb: 1.5 }}>
                                <BeltStrategyField belt={belt} onChange={updates => onUpdate(belt_index, updates)} />
                            </Box>
                            {read_only && <Typography variant="body2" sx={{ mb: 1 }}>{DROP_BELT_READ_ONLY}</Typography>}
                        </EntitySettings>
                    </>}
                </EntityRow>;
            })}
            </SortableList>

            {output_belt !== undefined && (
                <Box data-output-belt="" role="note" sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', p: 1.5, mt: 1, border: 1, borderColor: 'divider', borderRadius: 1 }}>
                    <InfoOutlined fontSize="small" sx={{ color: 'text.secondary', mt: 0.25 }} aria-hidden />
                    <Box>
                        <Typography variant="body2"><strong>{LANE_FACT_COPY.outputBeltLabel}</strong> {LANE_FACT_COPY.outputBeltStated}</Typography>
                        <Typography variant="body2" color="textSecondary">{outputBeltSummary(output_belt)} {LANE_FACT_COPY.outputBeltKept}</Typography>
                    </Box>
                </Box>
            )}

            {belts.length === 0 && (
                <Typography variant="body2" color="textSecondary" sx={{ textAlign: 'center', py: 2 }}>
                    No belts configured.
                </Typography>
            )}
        </PanelSection>
    );
}

export const BeltsForm = memo(BeltsFormComponent);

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

/** The dialog's belt fields: imported drop positions keep the type and lanes read-only */
export function BeltEditSection({ belt, inserters, item_names, facts, copies, onChange }: {
    belt: BeltFormData; inserters: readonly InserterFormData[]; item_names: string[]; facts: FormLaneFacts | null; copies: number;
    onChange: (update: Partial<BeltFormData>) => void;
}) {
    const { itemLabel } = useGameNames();
    const help_id = useId();
    const read_only = hasImportedBeltDrops(inserters, belt.id);
    return <Box sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {read_only && <Typography id={help_id} variant="body2">{DROP_BELT_READ_ONLY}</Typography>}
        <EntityTypeField label="Belt Type" value={belt.type} options={BELT_TYPES} read_only={read_only} described_by={read_only ? help_id : undefined}
            input_aria_label={SELECT_NAMES.beltType} nameOf={value => entityTypeLabel(value, itemLabel)}
            onChange={type => onChange({ type: type as BeltFormData['type'] })} sx={{ width: '100%' }} />
        <BeltStrategyField belt={belt} dialog onChange={onChange} />
        <BeltLaneFields belt={belt} item_names={item_names} read_only={read_only} dialog facts={facts} copies={copies} onChange={onChange} />
    </Box>;
}
