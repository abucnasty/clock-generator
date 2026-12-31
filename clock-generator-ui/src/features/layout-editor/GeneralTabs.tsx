import { Box, Typography } from '@mui/material';
import { MachineRecipeField } from '@/components/fields/MachineFields';
import { CraftingSpeedField, ProductivityField } from '@/controls/CraftingNumberFields';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { QualityField } from '@/controls/QualityBadge';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import type { MachineFormData } from '@/utils/configForm/formData';
import { machineRecipeElementId } from '@/utils/firstProblem';
import { formatNumberText } from '@/utils/numberText';
import { useEditor } from './editorPart';
import { EntityIcon } from './EntityIcon';
import { chestRequestRowsOf, editRequestRow } from './model/chestFilters';
import type { EditorEntity, EntityOf } from './model/entities';
import { overridesOf } from './model/overrides';
import { recipeEdit, stateEdit } from './model/statements';
import { calculatedValueOf, resolvedFieldOf } from './model/resolved';
import { OverrideField, UsedForTheClock } from './OverrideField';

type Quality = MachineFormData['quality'];

/** What the entity is, with its quality */
function KindAndQuality({ entity, label = 'Quality' }: { entity: EditorEntity; label?: string }) {
    const { edit } = useEditor();
    const { iconLabel } = useGameNames();
    return <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600, fontSize: 14 }}><EntityIcon entity={entity} size={30} itself />{iconLabel(entity.prototype)}</Box>
        <QualityField label={label} value={entity.quality as Quality} input_aria_label={label}
            onChange={quality => edit(stateEdit([entity.entity_number], { quality }))} />
    </Box>;
}

function MachineGeneral({ entity }: { entity: EntityOf<'machine'> }) {
    const { edit, facts } = useEditor();
    const { recipe_names, getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const { machines } = crafting_machines;
    const calc_productivity = calculatedValueOf(resolvedFieldOf(entity, facts, 'productivity'));
    const calc_speed = calculatedValueOf(resolvedFieldOf(entity, facts, 'crafting_speed'));
    const { prototype, quality } = entity;
    const recipe = entity.row?.recipe ?? entity.stated.recipe ?? null;
    const is_furnace = machines.find(machine => machine.name === prototype)?.type === 'furnace';
    const chooseRecipe = (next: MachineFormData['recipe']) => {
        const output = next === null ? undefined : getRecipeInfo(next)?.output;
        edit(recipeEdit(entity.entity_number, next, output?.kind === 'output' ? output.item : null));
    };
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {is_furnace ? <Typography variant="body2">A furnace makes what its inserters bring. Give one of them a filter, or take from a chest or a belt whose items are known.</Typography>
            : <MachineRecipeField machine={{ id: entity.id ?? 0, _uuid: entity.key, prototype, quality: quality as Quality, recipe, productivity: 0, crafting_speed: 1 }} recipe_names={recipe_names}
                input_id={entity.id === null ? undefined : machineRecipeElementId(entity.id)} input_aria_label="Recipe" onPatch={patch => { if (patch.recipe !== undefined) chooseRecipe(patch.recipe); }} />}
        <KindAndQuality entity={entity} label="Machine quality" />
        {(entity.row !== null || overridesOf(entity, crafting_machines, facts).length > 0) && <UsedForTheClock>
            <OverrideField entity={entity} name="productivity" calculated={calc_productivity} textOf={value => `${formatNumberText(value)}%`} accepts={value => value >= 0}>
                {input => <ProductivityField {...input} />}
            </OverrideField>
            <OverrideField entity={entity} name="crafting_speed" calculated={calc_speed} textOf={value => `${formatNumberText(value)}×`} accepts={value => value > 0}>
                {input => <CraftingSpeedField label="Crafting speed" imported {...input} />}
            </OverrideField>
        </UsedForTheClock>}
    </Box>;
}

/** A requester chest with the one item that it asks for. More requests, as a paste can have, are left as they are. */
function RequesterGeneral({ entity }: { entity: EntityOf<'chest'> }) {
    const { build, edit } = useEditor();
    const { item_names_composite } = useConfigurationState();
    const { counted } = chestRequestRowsOf(build, entity.entity_number);
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {counted.length <= 1 ? <ItemPickerField label="Requested item" input_aria_label="Requested item" options={item_names_composite} value={counted[0]?.item ?? null}
            no_quality="Requester chests only supply normal-quality items in this clock."
            onChange={item => {
                if (item === null) {
                    if (counted[0] !== undefined) edit(editRequestRow(entity.entity_number, { kind: 'remove', place: counted[0].place }));
                } else if (counted[0] !== undefined) {
                    edit(editRequestRow(entity.entity_number, { kind: 'replace', place: counted[0].place, item }));
                } else {
                    edit(editRequestRow(entity.entity_number, { kind: 'add', item }));
                }
            }} />
            : <Typography variant="body2">Requests {counted.length} items</Typography>}
        <KindAndQuality entity={entity} />
    </Box>;
}

/** The first tab of every kind of entity, until its own settings take the place */
export function General({ entity }: { entity: EditorEntity }) {
    if (entity.kind === 'chest' && entity.prototype === 'requester-chest') return <RequesterGeneral entity={entity} />;
    return entity.kind === 'machine' ? <MachineGeneral entity={entity} /> : <KindAndQuality entity={entity} />;
}
