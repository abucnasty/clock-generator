import { Box, Typography } from '@mui/material';
import { setValues, type ItemRef, type LayoutEdit } from 'clock-generator/light';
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
import { requestsOf, type EditorEntity, type EntityOf } from './model/entities';
import { overridesOf } from './model/overrides';
import { OverrideField, UsedForTheClock } from './OverrideField';
import { useCalculatedRow } from './useCalculatedRow';

type Quality = MachineFormData['quality'];

/** What the entity is, with its quality */
function KindAndQuality({ entity, label = 'Quality' }: { entity: EditorEntity; label?: string }) {
    const { edit } = useEditor();
    const { iconLabel } = useGameNames();
    return <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600, fontSize: 14 }}><EntityIcon entity={entity} size={30} itself />{iconLabel(entity.entity.name)}</Box>
        <QualityField label={label} value={entity.entity.quality as Quality} input_aria_label={label}
            onChange={quality => edit(setValues([entity.entity_number], { quality: quality === 'normal' ? undefined : quality }))} />
    </Box>;
}

/** Sets the recipe, and in the same step the item of a setpoint that has none yet */
function recipeEdit(entity_number: number, recipe: MachineFormData['recipe'], made: ItemRef | null): LayoutEdit {
    const set = setValues([entity_number], { recipe: recipe?.name, recipe_quality: recipe === null || recipe.quality === 'normal' ? undefined : recipe.quality });
    return (build, data) => {
        const outcome = set(build, data);
        if (outcome.kind !== 'edited' || outcome.build.setpoint.item !== null || made === null) return outcome;
        return { ...outcome, build: { ...outcome.build, setpoint: { ...outcome.build.setpoint, item: made } } };
    };
}

function MachineGeneral({ entity }: { entity: EntityOf<'machine'> }) {
    const { build, edit } = useEditor();
    const { recipe_names, getRecipeInfo } = useConfigurationState();
    const { machines } = useCraftingMachines();
    const calculated = useCalculatedRow(entity);
    const { name, recipe: set_recipe, quality } = entity.entity;
    const recipe_quality = (entity.entity as { recipe_quality?: NonNullable<Quality> }).recipe_quality ?? 'normal';
    const recipe = entity.row?.recipe ?? (set_recipe === undefined ? null : { name: set_recipe, quality: recipe_quality } as NonNullable<MachineFormData['recipe']>);
    const is_furnace = machines.find(machine => machine.name === name)?.type === 'furnace';
    const chooseRecipe = (next: MachineFormData['recipe']) => {
        const output = next === null ? undefined : getRecipeInfo(next)?.output;
        edit(recipeEdit(entity.entity_number, next, output?.kind === 'output' ? output.item : null));
    };
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {is_furnace ? <Typography variant="body2">A furnace makes what its inserters bring. Give one of them a filter, or take from a chest or a belt whose items are known.</Typography>
            : <MachineRecipeField machine={{ id: entity.id ?? 0, _uuid: entity.key, prototype: name, quality: quality as Quality, recipe, productivity: 0, crafting_speed: 1 }} recipe_names={recipe_names}
                input_id={entity.id === null ? undefined : machineRecipeElementId(entity.id)} input_aria_label="Recipe" onPatch={patch => { if (patch.recipe !== undefined) chooseRecipe(patch.recipe); }} />}
        <KindAndQuality entity={entity} label="Machine quality" />
        {(entity.row !== null || overridesOf(build, entity).length > 0) && <UsedForTheClock>
            <OverrideField entity={entity} name="productivity" calculated={calculated?.productivity ?? null} textOf={value => `${formatNumberText(value)}%`} accepts={value => value >= 0}>
                {input => <ProductivityField {...input} />}
            </OverrideField>
            <OverrideField entity={entity} name="crafting_speed" calculated={calculated?.crafting_speed ?? null} textOf={value => `${formatNumberText(value)}×`} accepts={value => value > 0}>
                {input => <CraftingSpeedField label="Crafting speed" imported {...input} />}
            </OverrideField>
        </UsedForTheClock>}
    </Box>;
}

/** Enough for any hand; the clock takes a requester chest as always filled */
const REQUEST_COUNT = 100;

/** A requester chest with the one item that it asks for. More requests, as a paste can have, are left as they are. */
function RequesterGeneral({ entity }: { entity: EditorEntity }) {
    const { edit } = useEditor();
    const { item_names_composite } = useConfigurationState();
    const requests = requestsOf(entity.entity);
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {requests.length <= 1 ? <ItemPickerField label="Requested item" input_aria_label="Requested item" options={item_names_composite} value={requests[0] ?? null}
            onChange={item => edit(setValues([entity.entity_number], { request_filters: item === null ? undefined : { sections: [{ index: 1, filters: [{ index: 1, name: item.name, quality: item.quality, comparator: '=', count: REQUEST_COUNT }] }] } }))} />
            : <Typography variant="body2">Requests {requests.length} items</Typography>}
        <KindAndQuality entity={entity} />
    </Box>;
}

/** The first tab of every kind of entity, until its own settings take the place */
export function General({ entity }: { entity: EditorEntity }) {
    if (entity.entity.name === 'requester-chest') return <RequesterGeneral entity={entity} />;
    return entity.kind === 'machine' ? <MachineGeneral entity={entity} /> : <KindAndQuality entity={entity} />;
}
