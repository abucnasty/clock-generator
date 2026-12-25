/**
 * Main entry point for clock-generator library.
 * Re-exports everything from the browser module for convenience, and in Node reads the game data from resources/.
 */

import './data/factorio-data-file';

export * from './browser';

export type { SetpointRate } from "./config/setpoint-rate";

// Node only: the staged generation, for tests, blasts and scripts (the browser export is not part of it)
export { generateStaged, resumeStaged, STAGED_POLICY_VERSION } from './crafting/alternatives/staged';
export type { StagedCoverage, StagedOptions, StagedPolicy, StagedPoolEntry, StagedProvenance, StagedResult, StagedStageResult, StagedTickLedger } from './crafting/alternatives/staged';
export type { StagedSlotRow } from './crafting/alternatives/staged-capture';
