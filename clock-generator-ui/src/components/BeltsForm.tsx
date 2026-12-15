import { BeltLanePreview } from './BeltLanePreview';
import { EntitySettings } from './EntitySettings';
import { memo } from 'react';
import { InfoOutlined } from '@mui/icons-material';
import { Box, Typography } from '@mui/material';
import { BELT_STRATEGIES, type BeltFormData, type BeltLaneFormData } from '../hooks/useConfigForm';
import { useEntityRows } from '../hooks/useEntityRows';
import { PanelSection } from './Panel';
import { ItemPickerField } from './ItemPickerField';
import { keyOfRef, refOfKey } from '../utils/itemBridge';
import { BeltLaneFields, BeltStrategyField, EntityTypeField } from './EntityFields';
import { SortableList } from './SortableList';
import { AddButton } from './AddRow';
import { EntityRow, EntityRowActions, EntityRowTop } from './EntityRow';
import { entityLabel, settingsSlotId } from '../utils/entityLabel';
import { SELECT_NAMES } from '../utils/a11yLabels';
import { useGameNames } from '../hooks/useGameNames';
import { BELT_TYPES, entityTypeLabel } from './entityTypes';
import { DROP_BELT_READ_ONLY } from '../utils/inserterMetadata';
import type { Config } from 'clock-generator/browser';
import { LANE_FACT_COPY, beltRoleLine, inputLaneEnds, inputLanesText, outputBeltSummary, type FormLaneFacts } from '../utils/laneFacts';
import { HelpButton } from './HelpButton';

interface BeltsFormProps {
    geometryBeltIds?: number[];
    belts: BeltFormData[];
    itemNames: string[];
    onAdd: () => void;
    onUpdate: (index: number, updates: Partial<BeltFormData>) => void;
    onRemove: (index: number) => void;
    onReorder: (fromIndex: number, toIndex: number) => void;
    onDuplicate: (index: number) => void;
    /** The lanes as the engine reads them; null while it cannot tell */
    laneFacts?: FormLaneFacts | null;
    /** The copies of the build */
    copies?: number;
    /** The output belt as the config states it, which the page keeps and does not edit */
    outputBelt?: Config['output_belt'];
}

function BeltsFormComponent({
    geometryBeltIds = [],
    belts,
    itemNames,
    onAdd,
    onUpdate,
    onRemove,
    onReorder,
    onDuplicate,
    laneFacts = null,
    copies = 1,
    outputBelt,
}: BeltsFormProps) {
    const inputEnds = inputLaneEnds(laneFacts);
    const roleLine = (belt: BeltFormData) => beltRoleLine(belt.lanes.map((_, index) => laneFacts?.of(belt.id, index + 1 as 1 | 2)), copies);
    const { itemLabel } = useGameNames();
    const lanes = belts.flatMap(belt => belt.lanes);
    const common = belts.length === 0 ? [] : [
        belts.every(belt => belt.type === belts[0].type) ? entityTypeLabel(belts[0].type, itemLabel) : null,
        belts.every(belt => (belt.strategy ?? 'normal') === (belts[0].strategy ?? 'normal')) ? `${BELT_STRATEGIES.find(strategy => strategy.value === (belts[0].strategy ?? 'normal'))?.label} strategy` : null,
    ].filter(Boolean);

    const handleLaneUpdate = (
        beltIndex: number,
        laneIndex: number,
        field: keyof BeltLaneFormData,
        value: string | number | undefined
    ) => {
        const belt = belts[beltIndex];
        const newLanes = [...belt.lanes] as [BeltLaneFormData, BeltLaneFormData];
        newLanes[laneIndex] = { ...newLanes[laneIndex], [field]: value };
        onUpdate(beltIndex, { lanes: newLanes });
    };

    // the row's delete button goes with it: the keyboard moves on to a neighbour's
    const { cardRef, add: addRow, duplicate, remove } = useEntityRows(belts, { labelOf: belt => entityLabel('belt', belt.id), onRemove, onDuplicate });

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
                        <Typography variant="body2" color="text.secondary">
                            Inserters putting items onto a belt are clocked for what the inserters in this build take off
                            it. Use an export belt when machines outside this build take items off it too.
                        </Typography>
                    </>
                ),
            }}
            actions={<>
                {inputEnds !== null && inputEnds.dead_end + inputEnds.infinite + inputEnds.unknown > 0 && (
                    <Box data-input-lanes="" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
                        <Typography variant="body2" color="text.secondary">{LANE_FACT_COPY.countLabel}</Typography>
                        <Typography variant="body2">{inputLanesText(inputEnds)}</Typography>
                        <HelpButton label="About lane ends">
                            <Typography variant="body2" sx={{ mb: 1 }}><strong>{LANE_FACT_COPY.ends.dead_end}:</strong> The lane stops. The items stay on it until a hand takes them.</Typography>
                            <Typography variant="body2"><strong>{LANE_FACT_COPY.ends.infinite}:</strong> The lane continues. Every item that no hand takes moves on, as into an infinity chest.</Typography>
                        </HelpButton>
                    </Box>
                )}
                <AddButton label="Add Belt" onClick={() => addRow(onAdd)} />
            </>}
        >
            <SortableList itemKeys={belts.map((b) => b._uuid)} onReorder={onReorder}>
            {belts.map((belt, beltIndex) => {
                const label = entityLabel('belt', belt.id);
                const readOnly = geometryBeltIds.includes(belt.id);
                return <EntityRow key={belt._uuid} kind="belt" row={belt} label={label} icon={<BeltLanePreview belt={belt} />}>
                    {dragHandle => <>
                        <EntityRowTop dragHandle={dragHandle} stackBelow={700} actions={<EntityRowActions kind="belt" id={belt.id} label={label}
                            index={beltIndex} count={belts.length} onReorder={onReorder} onDuplicate={duplicate} onDelete={remove} />}>
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 142px), 1fr))', gap: 1,
                                '@container belt-row (min-width: 800px)': {
                                    gridTemplateColumns: 'minmax(114px, 0.65fr) repeat(2, minmax(0, 1fr))',
                                },
                                '& .MuiOutlinedInput-root': { px: 1, fontSize: 14 },
                                '& .MuiInputAdornment-positionEnd': { ml: 0.25 } }}>
                                <EntityTypeField label="Belt Type" value={belt.type} options={BELT_TYPES} first
                                    readOnly={readOnly} nameOf={value => entityTypeLabel(value, itemLabel)}
                                    inputAriaLabel={`${SELECT_NAMES.beltType}, ${label}`}
                                    onChange={type => onUpdate(beltIndex, { type: type as BeltFormData['type'] })} sx={{ minWidth: 0, width: '100%' }} />
                                {belt.lanes.map((lane, laneIndex) => <ItemPickerField key={laneIndex} value={refOfKey(lane.ingredient)} options={itemNames}
                                    onChange={value => handleLaneUpdate(beltIndex, laneIndex, 'ingredient', keyOfRef(value))}
                                    label={`Lane ${laneIndex + 1}`} inputAriaLabel={`Ingredient, ${label}, lane ${laneIndex + 1}`}
                                    readOnly={readOnly} placeholder={readOnly ? 'No item' : undefined} />)}
                            </Box>
                        </EntityRowTop>
                        <EntitySettings actionContainerId={settingsSlotId('belt', belt.id)} label={label} tabs={[{ label: 'Lanes', content:
                            <BeltLaneFields belt={belt} itemNames={itemNames} readOnly={readOnly} facts={laneFacts} copies={copies}
                                onChange={updates => onUpdate(beltIndex, updates)} /> }]}
                            summary={<Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, fontSize: 12.5,
                                '& span': { px: 0.75, bgcolor: 'var(--studio-inset)', borderRadius: '3px' } }}>
                                {roleLine(belt) !== null && <span data-belt-role="">{roleLine(belt)}</span>}
                                {(belt.strategy ?? 'normal') !== 'normal' && <span>{BELT_STRATEGIES.find(strategy => strategy.value === belt.strategy)?.label}</span>}
                                {belt.lanes.map((lane, laneIndex) => <span key={laneIndex}>L{laneIndex + 1} stack {lane.stack_size}
                                    {belt.strategy === 'export' && ` · Consumed ${lane.consumption_per_second ?? 'Automatic'}/s`}</span>)}
                            </Box>}>
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))', gap: 1, mb: 1.5 }}>
                                <BeltStrategyField belt={belt} onChange={updates => onUpdate(beltIndex, updates)} />
                            </Box>
                            {readOnly && <Typography variant="body2" sx={{ mb: 1 }}>{DROP_BELT_READ_ONLY}</Typography>}
                        </EntitySettings>
                    </>}
                </EntityRow>;
            })}
            </SortableList>

            {outputBelt !== undefined && (
                <Box data-output-belt="" role="note" sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', p: 1.5, mt: 1, border: 1, borderColor: 'divider', borderRadius: 1 }}>
                    <InfoOutlined fontSize="small" sx={{ color: 'text.secondary', mt: 0.25 }} aria-hidden />
                    <Box>
                        <Typography variant="body2"><strong>{LANE_FACT_COPY.outputBeltLabel}</strong> {LANE_FACT_COPY.outputBeltStated}</Typography>
                        <Typography variant="body2" color="text.secondary">{outputBeltSummary(outputBelt)} {LANE_FACT_COPY.outputBeltKept}</Typography>
                    </Box>
                </Box>
            )}

            {belts.length === 0 && (
                <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', py: 2 }}>
                    No belts configured.
                </Typography>
            )}
        </PanelSection>
    );
}

export const BeltsForm = memo(BeltsFormComponent);
