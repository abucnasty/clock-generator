import { FactorioIcon } from '@/controls/FactorioIcon';
import { Box, Typography } from '@mui/material';
import { memo } from 'react';
import { ChestType } from 'clock-generator/light';
import { CHEST_TYPE_LABELS, CONTAINER_CHEST_TYPES, chestTypeIcon, isContainerChest, type ChestFormData } from '@/utils/configForm/formData';
import { useEntityRows } from '@/hooks/useEntityRows';
import { themeTokens } from '@/theme/runtimeTokens';
import type { Theme } from '@mui/material/styles';
import { AddButton, AddMenuButton, AddRow } from './AddRow';
import { EntityRow, EntityRowActions, EntityRowTop } from './EntityRow';
import { ChestFields } from '@/components/fields/EntityFields';
import { ContainerChestFields, ContainerChestSummary } from '@/components/fields/ContainerChestFields';
import { EntitySettings } from './EntitySettings';
import { PanelSection } from '@/components/Panel';
import { SortableList } from '@/components/SortableList';
import { chestLabel, settingsSlotId } from '@/utils/entityLabel';
import { useConfigurationActions } from '../useConfiguration';

interface ChestsFormProps {
    chests: ChestFormData[];
    item_names: string[];
}

/** The build's chests; their edits come from the nearest Configuration provider, as the entity dialog's do */
function ChestsFormComponent({ chests, item_names }: ChestsFormProps) {
    const {
        addChest, updateChest: onUpdate, undoable: { switchChestType: onSwitchType, removeChest, reorderChests: onReorder },
        duplicate: { chests: duplicateChest },
    } = useConfigurationActions();
    // the row's delete button goes with it: the keyboard moves on to a neighbour's
    const { cardRef, add: addRow, duplicate, remove } = useEntityRows(chests, { labelOf: chestLabel, onRemove: removeChest, onDuplicate: duplicateChest });
    const add = (type: ChestType) => addRow(() => addChest(type), { type } as ChestFormData);

    return (
        // the same element in both shapes, so that the focus finds the Add row in it once the last chest goes
        <Box ref={cardRef}>
            {chests.length === 0 ? (
                <AddRow
                    label="Add chest"
                    data-row-add=""
                    menu={[ChestType.BUFFER_CHEST, ChestType.INFINITY_CHEST, ...CONTAINER_CHEST_TYPES].map(type =>
                        ({ label: CHEST_TYPE_LABELS[type], onSelect: () => { add(type); } }))}
                />
            ) : (
                <PanelSection
                    level={3} compact
                    title={`Chests (${chests.length})`}
                    help={{
                        label: 'About chests',
                        content: <>
                            <Typography variant="body2" sx={{ mb: 1 }}>
                                <strong>Buffer chests</strong> store items in a finite inventory and can fill up.
                            </Typography>
                            <Typography variant="body2" sx={{ mb: 1 }}>
                                <strong>Infinity chest filters</strong> set the stock to maintain. Pickups are replenished,
                                and deliveries above that stock are removed, even with unfiltered removal off.
                                A stock of 0 removes that item and supplies none.
                            </Typography>
                            <Typography variant="body2" sx={{ mb: 1 }}>
                                <strong>Also remove unfiltered items</strong> removes incoming items without a filter.
                                With no filters, it removes all incoming items and supplies none. This matches the
                                “Remove unfiltered items” checkbox in Factorio. A belt pickup can feed an infinity chest
                                with removal off and no filters. The simulator treats that chest as a 48-slot buffer for
                                the one item the pickup brings. Other infinity chests with removal off accept only
                                filtered items.
                            </Typography>
                            <Typography variant="body2" sx={{ mb: 1 }}>
                                <strong>Cars, tanks and cargo wagons</strong> hold mixed items, a stack a slot, and can fill
                                up or run dry. A filtered slot takes only its item. A wagon's slots depend on its quality.
                                No item and Deconstruction planner block slots so inserters cannot fill them.
                                A wagon is taken as standing still: moving trains are not simulated.
                            </Typography>
                            <Typography variant="body2">
                                <strong>A rocket silo</strong> takes items into its rocket, up to the weight the rocket
                                lifts. The silo must start empty, and it cannot take the rocket part's ingredients at the
                                quality of the recipe. No rocket is built or launched.
                            </Typography>
                        </>,
                    }}
                    actions={(
                        <>
                            <AddButton label="Buffer chest" onClick={() => add(ChestType.BUFFER_CHEST)} />
                            <AddButton label="Infinity chest" focus_target={false} onClick={() => add(ChestType.INFINITY_CHEST)} />
                            <AddMenuButton label="Vehicle or silo" focus_target={false} items={CONTAINER_CHEST_TYPES.map(type => ({
                                label: CHEST_TYPE_LABELS[type], icon: <FactorioIcon name={chestTypeIcon(type)} size={20} alt="" />, onSelect: () => add(type),
                            }))} />
                        </>
                    )}
                >
                    <SortableList item_keys={chests.map((c) => c._uuid)} onReorder={onReorder}>
                    {chests.map((chest, index) => {
                        const label = chestLabel(chest);
                        return <EntityRow key={chest._uuid} kind="chest" row={chest} label={label} icon={<FactorioIcon name={chestTypeIcon(chest.type)} size={28} alt="" />}>
                            {drag_handle => <>
                                <EntityRowTop drag_handle={drag_handle} stack_below={600} actions={<EntityRowActions kind="chest" id={chest.id} label={label}
                                    details={isContainerChest(chest)} index={index} count={chests.length} onReorder={onReorder} onDuplicate={duplicate} onDelete={remove} />}>
                                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                                        <ChestFields chest={chest} item_names={item_names} storage_help={STORAGE_SIZE_HELP} container_details={false}
                                            onChange={updates => onUpdate(index, updates)} onSwitchType={type => onSwitchType(index, type)} />
                                    </Box>
                                </EntityRowTop>
                                {isContainerChest(chest) && <EntitySettings action_container_id={settingsSlotId('chest', chest.id)} label={label}
                                    summary={<ContainerChestSummary chest={chest} />}>
                                    <ContainerChestFields chest={chest} item_names={item_names} dialog onChange={updates => onUpdate(index, updates)} />
                                </EntitySettings>}
                            </>}
                        </EntityRow>;
                    })}
                    </SortableList>
                </PanelSection>
            )}
        </Box>
    );
}

/** What Storage Size is, and where to find it in the game */
const STORAGE_SIZE_HELP = (
    <>
        <Typography variant="body2" sx={{ mb: 1 }}>
            <strong>Storage Size</strong> is the number of slots of the chest that the simulator uses to buffer items.
        </Typography>
        <Typography variant="body2" sx={{ mb: 1 }}>
            In Factorio, you can limit a chest's storage by clicking on the red X in the chest's inventory. This limits
            how many slots are available for items.
        </Typography>
        <Box
            component="img"
            src="/images/chest_slot_count_example.png"
            alt="Example of chest slot limit in Factorio showing 8 slots available out of 48"
            sx={{ width: '100%', display: 'block', my: 1, border: (theme: Theme) => `1px solid ${themeTokens(theme).control.edge}` }}
        />
        <Typography variant="body2" color="textSecondary">
            <strong>Example:</strong> if your chest has 8 slots available (as shown above), enter "8" as the storage
            size. This tells the simulator how much buffer the inserters have to work with.
        </Typography>
    </>
);

export const ChestsForm = memo(ChestsFormComponent);
