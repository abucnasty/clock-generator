import { DrillSpeedField } from '../fields/DrillSpeedField';
import { ProductivityField } from '@/controls/CraftingNumberFields';
import { Box, Button, Typography } from '@mui/material';
import { formatNumberText } from '@/utils/numberText';
import { TargetType, entityLabel } from 'clock-generator/light';
import { useState, memo, useMemo } from 'react';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import type { RecipeLookup } from '@/worker/types';
import type { DrillTargetBuild } from '@/utils/drillTarget';
import { DrillTargetField } from '../fields/DrillTargetField';
import { useEntityRows } from '@/hooks/useEntityRows';
import { AddButton, AddRow } from './AddRow';
import { EnableControlFormContent } from '../editor/EnableControlModal';
import { EntityRow, EntityRowActions, EntityRowTop } from './EntityRow';
import { EntitySettings } from './EntitySettings';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { enableControlOverrideChanged } from '@/utils/enableControlDraft';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { HelpCommand } from '@/components/HelpButton';
import { PanelSection } from '@/components/Panel';
import { ItemPickerField } from '@/components/ItemPickerField';
import { MINED_NO_QUALITY } from '@/utils/minedItems';
import { SortableList } from '@/components/SortableList';
import { settingsSlotId } from '@/utils/entityLabel';
import { BUTTON_NAMES, SELECT_NAMES } from '@/utils/a11yLabels';
import { GameName } from '@/components/GameName';
import { useGameNames } from '@/hooks/useGameNames';
import { DRILL_TYPES, entityTypeLabel } from '@/components/entityTypes';
import { EntityTypeField } from '../EntityFields';
import { drillsListed, focusLeaves, speedBonusPercent } from '@/utils/drillsSection';
import type { OutputTransferSummary } from 'clock-generator/browser';
import { OutputTransferPanel } from '@/components/OutputTransferPanel';
import { useConfigurationActions } from '../useConfiguration';

const SPEED_BONUS_COMMAND = '/c game.print(game.player.selected.speed_bonus * 100)';
const PRODUCTIVITY_COMMAND = '/c game.print(game.player.selected.productivity_bonus * 100)';

interface DrillsFormProps {
    drills: DrillFormData[];
    /** The resources a drill can mine: those that are items */
    mined_item_names: string[];
    /** The build's other entities: a drill drops into one of its machines or containers */
    machines: MachineFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    inserters: InserterFormData[];
    getRecipeInfo?: RecipeLookup;
    output_transfers?: readonly OutputTransferSummary[] | null;
    output_transfers_loading?: boolean;
}


function DrillRow({ drill, index, count, mined_item_names, build, getRecipeInfo, output_transfer, output_transfers_loading, onUpdate, onRemove, onDuplicate, onReorder }: Pick<DrillsFormProps, 'mined_item_names' | 'getRecipeInfo'> & {
    drill: DrillFormData;
    output_transfer: OutputTransferSummary | null;
    output_transfers_loading: boolean;
    build: DrillTargetBuild;
    index: number;
    count: number;
    onUpdate: (index: number, updates: Partial<DrillFormData>) => void;
    onReorder: (fromIndex: number, toIndex: number) => void;
    onRemove: (index: number) => void;
    onDuplicate: (index: number) => void;
}) {
    const { itemLabel } = useGameNames();
    const [rule_revision, setRuleRevision] = useState(0);
    const label = entityLabel('drill', drill.id);
    return <EntityRow kind="drill" row={drill} label={label} icon={<FactorioIcon name={drill.type} size={28} alt="" />}>
        {drag_handle => <>
            <EntityRowTop drag_handle={drag_handle} stack_below={600} actions={<EntityRowActions kind="drill" id={drill.id} label={label}
                index={index} count={count} onReorder={onReorder} onDuplicate={onDuplicate} onDelete={onRemove} />}>
                <Box data-row-first="">
                    <ItemPickerField sx={{ minWidth: 0, width: '100%' }} value={drill.mined_item_name}
                        onChange={value => { if (value) onUpdate(index, { mined_item_name: value }); }} clearable={false} no_quality={MINED_NO_QUALITY}
                        options={mined_item_names} label="Mined Resource" input_aria_label={`Mined Resource, ${label}`} />
                </Box>
            </EntityRowTop>
            <DrillTargetField drill={drill} build={build} getRecipeInfo={getRecipeInfo} sx={{ minWidth: 0, width: '100%' }}
                onChange={target => onUpdate(index, { target })} />
            <EntitySettings label={label} action_container_id={settingsSlotId('drill', drill.id)} summary={openTab => <Box>
                <Typography variant="body2">
                    Mining speed bonus {formatNumberText(speedBonusPercent(drill.speed_bonus))}% · Productivity {formatNumberText(drill.productivity)}% · {describeEnableRule(drill.overrides?.enable_control).chip}
                </Typography>
                {output_transfer?.results.some(result => result.coverage === 'missing') && <Button color="warning" size="small" onClick={() => openTab('Output Routes')}>Output needs a route</Button>}
                {!output_transfers_loading && (!output_transfer || output_transfer.status === 'unavailable') && <Button color="inherit" size="small" onClick={() => openTab('Output Routes')}>Output routes unavailable</Button>}
            </Box>} tabs={[
                { label: 'Input Routes', content: <Typography variant="body2">This drill mines {drill.mined_item_name ? <GameName id={drill.mined_item_name} icon_size={16} in_sentence /> : 'its selected resource'} from the resource patch. No item input connections are configured.</Typography> },
                { label: 'Output Routes', content: <OutputTransferPanel summary={output_transfer} chests={build.chests} inserters={build.inserters} belts={build.belts}
                    fallback_items={drill.mined_item_name ? [drill.mined_item_name] : []} loading={output_transfers_loading} /> },
                { label: 'Machine Facts', content: <Box>
                    <Typography variant="body2">Drill type: {itemLabel(drill.type)}</Typography>
                    <Typography variant="body2">Mined resource: {drill.mined_item_name === null ? 'Not selected' : <GameName id={drill.mined_item_name} icon_size={16} />}</Typography>
                    <Typography variant="body2">Mining speed bonus: {formatNumberText(speedBonusPercent(drill.speed_bonus))}%</Typography>
                    <Typography variant="body2">Productivity: {formatNumberText(drill.productivity)}%</Typography>
                </Box> },
            ]}>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, minWidth: 0 }}>
                    <EntityTypeField label="Drill Type" value={drill.type} options={DRILL_TYPES}
                        input_aria_label={SELECT_NAMES.drillType} nameOf={value => entityTypeLabel(value, itemLabel)}
                        onChange={type => onUpdate(index, { type: type as DrillFormData['type'] })} sx={{ minWidth: 0, flex: '1 1 200px' }} />
                    <DrillSpeedField value={drill.speed_bonus} onChange={speed_bonus => onUpdate(index, { speed_bonus })} sx={{ minWidth: 0, flex: '1 1 140px' }} />
                    <ProductivityField value={drill.productivity} step={10}
                        onValueChange={value => onUpdate(index, { productivity: value ?? 0 })} sx={{ minWidth: 0, flex: '1 1 140px' }} />
                </Box>
                <PanelSection level={4} title="Enable control override" sx={{ mt: 2 }}><EnableControlFormContent
                    key={rule_revision + JSON.stringify(drill.overrides?.enable_control)} entity_type="drill" entity_id={drill.id}
                    current_override={drill.overrides?.enable_control} sink_type={drill.target.type === 'chest' ? TargetType.CHEST : TargetType.MACHINE} available_items={drill.mined_item_name ? [drill.mined_item_name] : []}
                    onCancel={() => setRuleRevision(previous => previous + 1)}
                    onSave={override => {
                        if (enableControlOverrideChanged(override, drill.overrides?.enable_control)) onUpdate(index, { overrides: { ...drill.overrides, enable_control: override } });
                        setRuleRevision(previous => previous + 1);
                    }} /></PanelSection>
            </EntitySettings>
        </>}
    </EntityRow>;
}

/**
 * The build's mining drills. With none, the section is one "Add mining drill" row: a build without drills and one with
 * drills turned off are the same to the generator. Its edits come from the nearest Configuration provider.
 */
function DrillsFormComponent({
    drills,
    mined_item_names,
    machines,
    belts,
    chests,
    inserters,
    getRecipeInfo,
    output_transfers = null,
    output_transfers_loading = false,
}: DrillsFormProps) {
    // addDrill also turns drills on in the build if they were not
    const { addDrill, updateDrill, undoable: { removeDrill, reorderDrills }, duplicate: { drills: duplicateDrill } } = useConfigurationActions();

    const build = useMemo(() => ({ machines, belts, chests, inserters, drills }), [machines, belts, chests, inserters, drills]);
    // the row's delete button goes with it: the keyboard moves on to a neighbour's, or to the Add row
    const { cardRef, add: addRow, duplicate, remove } = useEntityRows(drills, { labelOf: drill => entityLabel('drill', drill.id), onRemove: removeDrill, onDuplicate: duplicateDrill });
    // the section does not fold while the focus is in it: not under a click on its Add button (which a fold before the
    // click would swallow)
    const [focus_in_section, setFocusInSection] = useState(false);
    // but deleting the last drill folds it, as before: the focus then goes to the Add row
    const [drill_count_before, setDrillCountBefore] = useState(drills.length);
    if (drills.length !== drill_count_before) {
        setDrillCountBefore(drills.length);
        if (drills.length < drill_count_before) setFocusInSection(false);
    }
    const listed = drillsListed({ drill_count: drills.length, focus_in_section });

    const add = () => addRow(addDrill);

    return (
        // the same section in both shapes, so that the focus finds the Add row in it once the last drill goes
        <PanelSection
            ref={cardRef}
            // held open only once listed: focusing the Add row of a folded section does not open it
            onFocus={() => { if (listed) setFocusInSection(true); }}
            onBlur={(event) => { if (focusLeaves(event.currentTarget, event.relatedTarget)) setFocusInSection(false); }}
            level={3}
            title={listed ? `Mining drills (${drills.length})` : 'Mining drills'}
            help={{
                label: BUTTON_NAMES.aboutDrills,
                content: (
                    <>
                        <Typography variant="body2" sx={{ mb: 1 }}>
                            To get the mining speed bonus of a drill in Factorio, in percent, hover over the drill and run this command:
                        </Typography>
                        <HelpCommand command={SPEED_BONUS_COMMAND} />
                        <Typography variant="body2" sx={{ my: 1 }}>
                            Its productivity, in percent, is its mining productivity research and its productivity modules together:
                        </Typography>
                        <HelpCommand command={PRODUCTIVITY_COMMAND} />
                    </>
                ),
            }}
            actions={listed ? <AddButton label="Add mining drill" onClick={add} />
                : <AddRow label="Add mining drill" data-row-add="" onClick={add} />}
        >
            {listed && (
                <SortableList item_keys={drills.map((d) => d._uuid)} onReorder={reorderDrills}>
                    {drills.map((drill, index) => <DrillRow key={drill._uuid} drill={drill} index={index} count={drills.length} mined_item_names={mined_item_names}
                        build={build} getRecipeInfo={getRecipeInfo} output_transfers_loading={output_transfers_loading}
                        output_transfer={output_transfers?.find(transfer => transfer.source.type === 'drill' && transfer.source.id === drill.id) ?? null}
                        onUpdate={updateDrill} onRemove={remove} onDuplicate={duplicate} onReorder={reorderDrills} />)}
                </SortableList>
            )}

        </PanelSection>
    );
}

export const DrillsForm = memo(DrillsFormComponent);
