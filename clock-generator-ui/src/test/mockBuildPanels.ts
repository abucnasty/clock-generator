import { vi } from 'vitest';

// Keep the App's state and editing callbacks, without painting the forms for unrelated entity types.
vi.mock('../components/SetpointForm', () => ({ SetpointForm: () => null }));
vi.mock('../components/MachinesForm', () => ({ MachinesForm: () => null }));
vi.mock('../components/BeltsForm', () => ({ BeltsForm: () => null }));
vi.mock('../components/ChestsForm', () => ({ ChestsForm: () => null }));
vi.mock('../components/DrillsForm', () => ({ DrillsForm: () => null }));
vi.mock('../components/OverridesForm', () => ({ OverridesForm: () => null }));
vi.mock('../components/BuildResearchLine', () => ({ BuildResearchLine: () => null }));
vi.mock('../components/BuildSwitcher', () => ({ BuildSwitcher: () => null }));
