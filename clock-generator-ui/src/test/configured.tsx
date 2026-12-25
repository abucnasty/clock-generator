import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { build } from './fixtures';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { countsOf } from '@/utils/targetCounts';
import { ConfigurationProvider, type ConfigurationActions, type ConfigurationState } from '@/features/configuration';

type GivenActions = Partial<Omit<ConfigurationActions, 'undoable' | 'duplicate'>> & {
    undoable?: Partial<ConfigurationActions['undoable']>; duplicate?: Partial<ConfigurationActions['duplicate']>;
};

export const configurationActions = () => ({
    updateSetpoint: vi.fn(), addMachine: vi.fn(), updateMachine: vi.fn(), patchMachine: vi.fn(), addInserter: vi.fn(), updateInserter: vi.fn(),
    updateInsertersUndoable: vi.fn(), addBelt: vi.fn(), updateBelt: vi.fn(), addChest: vi.fn(), updateChest: vi.fn(),
    addDrill: vi.fn(), updateDrill: vi.fn(), fixOutputRoute: vi.fn(), editOutputInserter: vi.fn(),
    undoable: {
        switchChestType: vi.fn(), setRate: vi.fn(), enableChestRemoval: vi.fn(),
        removeMachine: vi.fn(), removeInserter: vi.fn(), removeBelt: vi.fn(), removeChest: vi.fn(), removeDrill: vi.fn(),
        reorderMachines: vi.fn(), reorderInserters: vi.fn(), reorderBelts: vi.fn(), reorderChests: vi.fn(), reorderDrills: vi.fn(),
    },
    duplicate: { machines: vi.fn(), inserters: vi.fn(), belts: vi.fn(), chests: vi.fn(), drills: vi.fn() },
});

export type ConfigurationMocks = ReturnType<typeof configurationActions>;

interface Configured {
    /** The build; default `build()` */
    config?: ConfigFormData;
    /** Any other value of the page the test is about: names offered, lookups, output routes */
    state?: Partial<ConfigurationState>;
    /** Default `configurationActions()`; `{ ...configurationActions(), updateBelt }` gives the mocks a test checks */
    actions?: GivenActions;
}

/**
 * `ui` inside the Configuration provider, as the page puts what edits its build: `show(configured(<EntityEditDialog … />,
 * { config, actions }))` or `show(configured(<BeltsForm … />, { actions: { ...configurationActions(), updateBelt } }))`. Render it again with another
 * build to refresh it, as a change on the page does
 */
export function configured(ui: ReactElement, { config = build(), state = {}, actions = configurationActions() }: Configured = {}) {
    const page = {
        config, engine_config: formDataToConfig(config), target_counts: countsOf(config.setpoint),
        machines_max: null, eligible_outputs: [], destroyed_item_names: [], setpoint_reason: null, checked_coverage: null,
        drill_configs: config.drills?.configs ?? [], recipe_names: [], item_names_composite: [], mined_item_names: [],
        getRecipeInfo: () => null, laneFactsOf: () => null, output_transfers: null, output_generation_issues: [], output_transfers_loading: false,
        library: { current_id: 'open-build' }, replaced_count: 0,
        ...state,
    } as ConfigurationState;
    return <ConfigurationProvider state={page} actions={actions as ConfigurationActions}>{ui}</ConfigurationProvider>;
}
