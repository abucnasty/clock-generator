// The clock generator, by boundary. This file re-exports the public surface, unchanged, from the modules it was
// split into: the planning run (plan/), the clock (clock.ts), the trial of a clock (trial.ts), the ways a clock is
// made from another (candidates/, each a transform of the windows searched with search.ts), the ranking (rank.ts), the alternatives (alternatives.ts) and the export.
export { FuelConsumptionView, ClockOnlyRun, SimulationStabilityCheck, SwingAttemptResult, SwingBackoffReport, BlueprintGenerationResult, GenerateClockOptions, MachineStartStock, GenerationProgress } from "./plan/unclocked-run";
export { generateClockForConfig, generateClockWithSwingBackoff } from "./generate-clock";
export { ConfigValidation, validateConfig } from "./plan/validate-config";
export { SerializableClockWindows, ClockBelt, clockBeltLabel } from "./clock";
export { LOOP_WINDOW_CHECK_TICKS, simulateClockOnly, clockFromWindows, disturbanceTrialOf } from "./trial";
export { AsBuiltStabilityCheck, ClockAssessment, ClockVerdict, clockVerdictOf, ClockProof, clockProofOf } from "./assessment";
export { timeStudyWindowsClock } from "./candidates/time-study-windows";
export { SearchReport, SearchCandidate, SearchRangeEdge } from "./candidates/search";
export { hasPlannedWindowsNotHands } from "./candidates/pitch-pickups";
export { anyFeederCarriesFuel, drawWindowTicks } from "./candidates/loop-windows";
export { type FindQualification, ClockRanking, rankingOf, rankingWindowCount, combineClockAlternativeRuns, selectableAsStable, nothingQualifies } from "./search";
export { ClockAlternative, ClockAlternativesResult, ClockAlternativeRun, ClockAlternativeContext, ClockAlternativeTask, ClockAlternativesPlan, planClockAlternatives, runClockAlternativeTask, runCoordinatedSourcesTask, COORDINATED_SOURCES_MAKER, generateClockAlternatives } from "./alternatives";
export { generateQuietClockAlternatives, recommendedForRegions, runRegionLayerTask } from "./alternatives";
export { REGION_LAYER_MAKER, regionLayerInputOf, regionLayerTaskOf, type RegionLayerInput } from "./region-layer-task";
export { coordinatedSourcesInputOf, CoordinatedSourcesInput, CoordinatedSourcesPart } from "./candidates/coordinated-sources-parts";
export { blueprintFileFor } from "./installation";
export type { AlwaysOnReason, AlwaysOnReasons } from "./enable-control-router";
export { runTaktWitnessTask } from "./alternatives";
export { TAKT_WITNESS_MAKER, taktWitnessTaskOf } from "./takt-witness-task";
export type { WitnessSummary } from "./plan/takt-output-witness";
export { runTightenSelectedTask, tightenSelectedInputOf, windowMergeCostOf } from "./alternatives";
export { TIGHTEN_SELECTED_MAKER, tightenSelectedTaskOf, replaceAlternativeInRuns, type TightenSelectedInput } from "./tighten-selected-task";
