export {
    clockProofOf, clockProofReplayOf, proofRecipeOf, proofRequested, recordRecoveryProof, recordSpanProof,
    recoveryLayoutOf, rememberProofRequest, replaceLedgerRows, restoreClockProofReplay,
    type ClockProof, type ClockProofReplay, type ClockRunProof, type PricedProofSummary,
    type ProofLedgerRow, type RecoveryProof, type RepeatProof, type SampleReason,
} from "./proof-ledger";
export {
    SINGLE_COPY_SCOPE, attachRecoveryWitness, attachRowWitness, materializeReturnWitnesses,
    releaseReturnWitnessInterning, rememberWireWitness,
    type ReturnWitness, type ReturnWitnessHand, type ReturnWitnessItemCount, type ReturnWitnessKind,
    type ReturnWitnessLane, type ReturnWitnessMachine, type ReturnWitnessPart,
    type ReturnWitnessPartialCopy, type ReturnWitnessPartialCopyPart, type ReturnWitnessScope,
} from "./return-witness";
export {
    attachRecoveryFailure, recoveryFailuresOf, rememberFailureState, type RecoveryFailure,
} from "./recovery-failure";
export {
    LONG_RUN_MAX_TICKS, LONG_RUN_SETTLE_SHARE, judgeCounterSpan, judgeLongRun, judgeProvenCycle,
    longRunWindowCycles, outputReasonOf, wholeOutputRepeats,
    type BinOutput, type LongRunVerdict, type OscillationFacts, type OutputReason, type WindowCycleRepeat,
} from "./long-run";
export {
    copiesFailureCause, holdsWithCopies, isNotChecked, sharedLaneCheckRead, sharedLanesNotChecked,
    type ClockSharedLaneLoss, type CopiesFailureCause, type SharedLaneCheck, type SharedLaneCheckRead,
} from "./shared-lanes";
export { assessTargetProduction, type TargetProduction } from "./target-production";
export {
    clockRunProofOf, clockVerdictOf, clock_run_proof, finish_starts, wake_ledger, copiesRecoveryCoverage, exactWitnessTrial, firstSpanCycles,
    needsSampledCounterRecovery, aggregateRecoveryCoverage, recoveredOnSampledCounter, recoveryTrialPasses,
    withSampledCounterRecovery,
    type AsBuiltStabilityCheck, type ClockAssessment, type ClockVerdict, type RecoveryCoverage, type StartUpShortfall,
} from "./verdict";
