import { expect, it } from 'vitest';

const components = import.meta.glob('./**/*.tsx', { eager: false, query: '?raw', import: 'default' });

async function source(file: string) {
    return await components[`./${file}.tsx`]() as string;
}

it.each(['BlueprintImportPanel', 'LayoutLanePopover'])('%s uses the shared immediate item suggestions', async file => {
    expect(await source(file)).toMatch(/<ItemPickerSuggestions\b/);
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
