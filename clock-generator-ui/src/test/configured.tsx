import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { build } from './fixtures';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { ConfigurationProvider, type ConfigurationActions, type ConfigurationState } from '@/features/configuration';

/** The changes the entity edit dialog makes, each a mock to check: the plain edits, the undoable ones and the routes out */
export const configurationActions = () => ({
    patchMachine: vi.fn(), updateInserter: vi.fn(), updateBelt: vi.fn(), updateChest: vi.fn(), updateDrill: vi.fn(),
    fixOutputRoute: vi.fn(), editOutputInserter: vi.fn(),
    undoable: { switchChestType: vi.fn(), removeMachine: vi.fn(), removeInserter: vi.fn(), removeBelt: vi.fn(), removeChest: vi.fn(), removeDrill: vi.fn() },
});
export type ConfigurationMocks = ReturnType<typeof configurationActions>;

interface Configured {
    /** The build; default `build()` */
    config?: ConfigFormData;
    /** Any other value of the page the test is about: names offered, lookups, output routes */
    state?: Partial<ConfigurationState>;
    /** Default `configurationActions()`; another change is called only where the test gives it */
    actions?: Partial<Omit<ConfigurationActions, 'undoable'>> & { undoable?: Partial<ConfigurationActions['undoable']> };
}

/**
 * `ui` inside the Configuration provider, as the page puts what edits its build: `show(configured(<EntityEditDialog … />,
 * { config, actions }))`. Render it again with another build to refresh it, as a change on the page does
 */
export function configured(ui: ReactElement, { config = build(), state = {}, actions = configurationActions() }: Configured = {}) {
    const page = {
        config, drill_configs: config.drills?.configs ?? [], recipe_names: [], item_names_composite: [], mined_item_names: [],
        getRecipeInfo: () => null, laneFactsOf: () => null, output_transfers: null, output_generation_issues: [], output_transfers_loading: false,
        ...state,
    } as ConfigurationState;
    return <ConfigurationProvider state={page} actions={actions as ConfigurationActions}>{ui}</ConfigurationProvider>;
}
