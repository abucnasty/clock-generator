//! Period-level fluid accounting for one copy of a candidate clock.
mod balance;
mod capacity;
mod evidence;
pub(crate) mod pacing;
mod recipe;
pub(crate) mod timeline;
mod topology;
pub use balance::judge;
pub use evidence::*;
pub use recipe::*;
pub use topology::passive_pool;

use crate::fraction::Fraction;

#[derive(Clone, Copy, Debug)]
pub struct Period {
    /// The clock repeat including the craft and productivity phases.
    pub repeat_ticks: u32,
    pub repeats: u32,
}

#[derive(Clone, Debug)]
pub struct Volume {
    pub id: String,
    /// The resolved volume in fluid units. An unknown volume cannot contribute a zero.
    pub amount: Option<Fraction>,
}

#[derive(Clone, Debug)]
pub struct Pool {
    pub id: String,
    pub fluid: String,
    pub opening: Fraction,
    pub boxes: Vec<Volume>,
    pub segments: Vec<Volume>,
}

#[derive(Clone, Debug)]
pub struct InputPort {
    pub pool: String,
    pub box_id: String,
    pub fluid: String,
    pub amount: Fraction,
}

#[derive(Clone, Debug)]
pub struct OutputPort {
    pub pool: String,
    pub box_id: String,
    pub fluid: String,
    pub ordinary: Fraction,
    pub bonus: Fraction,
}

#[derive(Clone, Copy, Debug)]
pub struct Quota {
    /// Planned ordinary starts and completions in the phase-complete period.
    pub ordinary: u32,
    /// Planned eligible bonus payouts in the phase-complete period.
    pub bonus: u32,
    /// Limits from machine cadence and the solid delivery and removal checks.
    pub start_limit: u32,
    pub completion_limit: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MachineState {
    /// Ordinary craft already started at the opening boundary, at most one.
    pub in_progress: u32,
    pub pending_ordinary: u32,
    pub pending_bonus: u32,
    /// Fractional productivity progress after separating the whole pending payouts.
    pub bonus_phase: Fraction,
}

impl Default for MachineState {
    fn default() -> Self {
        Self {
            in_progress: 0,
            pending_ordinary: 0,
            pending_bonus: 0,
            bonus_phase: Fraction::whole(0),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Machine {
    pub id: String,
    pub inputs: Vec<InputPort>,
    pub outputs: Vec<OutputPort>,
    pub quota: Quota,
    /// Effective bonus payouts earned per ordinary craft.
    pub productivity: Fraction,
    pub opening: MachineState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Input,
    Output,
}

#[derive(Clone, Debug)]
pub struct Boundary {
    pub id: String,
    pub pool: String,
    /// Input imports into the pool. Output is a draw from the pool.
    pub direction: Direction,
    pub units_per_tick: Option<Fraction>,
}

#[derive(Clone, Debug)]
/// All stock, capacities and counts describe one copy over the full candidate period.
pub struct Candidate {
    pub period: Period,
    pub pools: Vec<Pool>,
    pub machines: Vec<Machine>,
    pub boundaries: Vec<Boundary>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Issue {
    InvalidPeriod,
    InvalidOpening,
    InvalidPort,
    StaleTopology,
    UnresolvedCapacity,
    UnresolvedBoundary,
    ConflictingVolume,
    UnsupportedPath,
    UnsupportedRecipe,
    InfeasibleQuota,
    SharedLanes,
    Precision,
    Unsolved,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Steady,
    FiniteBuffering,
    Constrained,
    MachineStateChanged,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConstraintCause {
    Starvation,
    OutputBlockage,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shortfall {
    pub amount: Fraction,
    pub cause: ConstraintCause,
}

#[derive(Debug)]
pub struct Judgement {
    pub period_ticks: u32,
    pub verdict: Verdict,
    pub first: PeriodResult,
    pub second: PeriodResult,
}

#[derive(Debug)]
pub struct PeriodResult {
    pub pools: Vec<PoolResult>,
    pub machines: Vec<MachineResult>,
    pub boundaries: Vec<BoundaryResult>,
    pub met_quotas: bool,
}

#[derive(Debug)]
pub struct PoolResult {
    pub id: String,
    pub capacity: Fraction,
    pub opening: Fraction,
    pub made: Fraction,
    pub used: Fraction,
    pub imported: Fraction,
    pub exported: Fraction,
    pub closing: Fraction,
    /// Draw by machines plus declared exports, counting an internal transfer once.
    pub draw: Fraction,
    /// Demand missed because this pool could not supply its consumers, in units per period.
    pub shortfall: Option<Shortfall>,
    /// Declared imports and producer payouts prevented by this pool's output limits, in units per period.
    pub blockage: Option<Shortfall>,
}

#[derive(Debug)]
pub struct MachineResult {
    pub id: String,
    pub starts: u32,
    pub completions: u32,
    pub ordinary_paid: u32,
    pub bonus_paid: u32,
    pub closing: MachineState,
    pub inputs: Vec<PortResult>,
    pub outputs: Vec<PortResult>,
}

#[derive(Debug)]
pub struct PortResult {
    pub box_id: String,
    pub planned: Fraction,
    pub actual: Fraction,
    /// Planned volume minus actual volume. Pool results report fluid constraint causes.
    pub rejected: Fraction,
}

#[derive(Debug)]
pub struct BoundaryResult {
    pub id: String,
    pub planned: Fraction,
    pub actual: Fraction,
    /// Why a declared transfer fell short of its planned amount.
    pub cause: Option<ConstraintCause>,
}
