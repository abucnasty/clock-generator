import { featureContext } from '@/hooks/featureContext';
import type { ConfigurationState, ConfigurationActions } from './configurationTypes';

export const [ConfigurationStateContext, useConfigurationState] = featureContext<ConfigurationState>('Configuration');
export const [ConfigurationActionsContext, useConfigurationActions] = featureContext<ConfigurationActions>('Configuration');
