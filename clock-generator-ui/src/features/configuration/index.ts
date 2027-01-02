export { hasAutomaticFuel, useMachineRowFuels } from './machineDetails';
export { ConfigurationProvider } from './ConfigurationProvider';
export { useConfigurationActions, useConfigurationState } from './useConfiguration';
export type { ConfigurationActions, ConfigurationState, LayoutEditorHandle } from './configurationTypes';
export { useBuildLibrary, type BuildLibraryControls } from './library/useBuildLibrary';
export { BuildSwitcher } from './library/BuildSwitcher';
export { BuildLibraryDialogs } from './library/BuildLibraryDialogs';
// The open build, its library and edits; the shell injects browser storage. The saved-build text format
// and BuildStorage port live in the pure ./build/savedBuild module, which hosts and tests import directly.
export { useConfigForm } from './build/useConfigForm';
