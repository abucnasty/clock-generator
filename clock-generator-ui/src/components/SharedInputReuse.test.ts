import { expect, it } from 'vitest';

const components = import.meta.glob(['./**/*.tsx', '../features/**/*.tsx'], { eager: false, query: '?raw', import: 'default' });

async function source(file: string) {
    const matches = Object.keys(components).filter(path => path.endsWith(`/${file}.tsx`));
    expect(matches, file).toHaveLength(1);
    return await components[matches[0]]() as string;
}

it.each(['ImportPairedEditor'])('%s uses the shared immediate item suggestions', async file => {
    expect(await source(file)).toMatch(/<ItemPickerSuggestions\b/);
});

it('chooses the research profile in the import dialog with the shared profile select', async () => {
    expect(await source('BlueprintImportPanel')).toMatch(/<ResearchProfileSelect\b/);
});

it.each(['BlueprintImportPanel', 'ImportPairedEditor', 'ImportPanelParts', 'ImportReviewPanel', 'ImportSettingsPanel', 'PartPicker'])(
    '%s builds no field of its own: its inputs are the shared components', async file => {
        expect(await source(file)).not.toMatch(/<(?:TextField|Select|NativeSelect|Autocomplete|input|MenuItem)\b/);
    });

it('uses the shared quality control for the inserter Automatic choice', async () => {
    expect(await source('InserterKindFields')).toMatch(/<QualityField\b[^>]*\bautomatic\b/);
});

it.each(['FilterSlotSelector', 'ChestFilterSlotSelector', 'ContainerFilterGrid'])('%s uses the shared slot trigger', async file => {
    expect(await source(file)).toMatch(/<FilterSlotTrigger\b/);
});

it.each(['LaneFactFields', 'ConditionRow', 'StatusConditionRow', 'PickupTypeSelect', 'NearLaneSelect', 'SetpointForm',
    'timing/TimingResults', 'FlowReplay'])('%s uses the shared dropdown for its compact choices', async file => {
    const code = await source(file);
    expect(code).toMatch(/<SelectField\b/);
    expect(code).not.toMatch(/<(?:Select(?=[<\s])|TextField\s+select\b|MenuItem\b)/);
});
