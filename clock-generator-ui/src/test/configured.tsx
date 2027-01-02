import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { build } from './fixtures';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { countsOf } from '@/utils/targetCounts';
import { ConfigurationProvider, type ConfigurationActions, type ConfigurationState } from '@/features/configuration';

type GivenActions = Partial<ConfigurationActions>;

const configurationActions = (): Partial<ConfigurationActions> => ({
    updateSetpoint: vi.fn(),
    updateOverrides: vi.fn(),
    dismissLoadNotice: vi.fn(),
    handleBuildByHand: vi.fn(),
    dismissIntro: vi.fn(),
    setConfigView: vi.fn(),
    setAdvancedOpen: vi.fn(),
    goToTarget: vi.fn(),
    openDiagramFullscreen: vi.fn(),
    selectEntity: vi.fn(),
    setDiagramDetailed: vi.fn(),
    handleCheckOnly: vi.fn(),
});

interface Configured {
    /** The build; default `build()` */
    config?: ConfigFormData;
    /** Any other value of the page the test is about: names offered, lookups, output routes */
    state?: Partial<ConfigurationState>;
    /** Default `configurationActions()`; override any callback a test checks */
    actions?: GivenActions;
}

/**
 * `ui` inside the Configuration provider, as the page provides it to configure views and dialogs.
 * Render it again with another build to refresh it, as a change on the page does.
 */
export function configured(ui: ReactElement, { config = build(), state = {}, actions = configurationActions() }: Configured = {}) {
    const page = {
        config, engine_config: formDataToConfig(config), target_counts: countsOf(config.setpoint),
        machines_max: null, eligible_outputs: [], destroyed_item_names: [], checked_coverage: null,
        drill_configs: config.drills?.configs ?? [], recipe_names: [], item_names_composite: [], mined_item_names: [],
        getRecipeInfo: () => null, output_transfers: null, output_generation_issues: [], output_transfers_loading: false,
        refused_inserter_ids: new Set<number>(),
        library: { current_id: 'open-build' }, replaced_count: 0,
        ...state,
    } as ConfigurationState;
    return <ConfigurationProvider state={page} actions={actions as ConfigurationActions}>{ui}</ConfigurationProvider>;
}
