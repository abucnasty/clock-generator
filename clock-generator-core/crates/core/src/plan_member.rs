//! The planning member `output_cycle_plan`: what a caller of a planning
//! run reads of its output cycle plan and is not in `transfer_plan`, as data. TypeScript's `OutputCyclePlan`
//! (crafting/sequence/cycle/output-cycle.ts 19-61) with the run's output inserters and machines (`PlannedOutputCycle`,
//! plan/unclocked-run.ts 2422-2430) and its window cycle (`duration.ticks`).
#![forbid(unsafe_code)]

pub use crate::execution::outcome::{OutputCyclePlanRead, PlanMarks};
