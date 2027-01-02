//! The clock generator's tick engine in Rust: one `World` (flat arrays, `Clone`) stepped tick by tick, checked against
//! the TypeScript engine by the per-tick state record. No unsafe code.
#![forbid(unsafe_code)]

pub mod answer_text {
    pub use crate::contracts::response::outcome_text;
}
pub mod belts {
    pub use crate::world::belts::{Arm, Belt, Belts, Lane, Motion, PickupRadius, SharedCaps, Stock, Traffic};
}
pub mod build;
pub mod codec;
mod contracts;
pub use contracts::{ItemRef, Quality, RecipeRef};
mod execution;
mod recording;
mod serialization;
mod session;
pub mod input {
    pub use crate::serialization::{Object, OrderedJsonValue};
}
pub mod request {
    pub use crate::contracts::request::{Operation, Request};
    pub use crate::contracts::response::{job_sizes, refused};
}
pub mod config;
pub mod copies {
    pub use crate::build::copies::{
        COPY_NUMBER_STRIDE, Copies, Holds, LaneObservation, LaneRow, RowFeeder, RowTaker, config_with_copies,
        feeders_fill, install, install_shared_lanes, later_of, line_ends_of, outside_supply_of, rows_of,
        trial_lanes, twin_of,
    };
}
pub use recording::copies as copies_record;
use recording::copies_trace;
use execution::traces::{output_block as output_block_trace, phase_crossings};
use recording::timetable;
pub use recording::drops as drops_record;
/// Export-belt demand and delivery shortfalls. [`shortfalls_of_window_cycle`](crate::export::shortfalls_of_window_cycle)
/// judges a recorded window cycle. Loss trials judge the fillers' drops over bins.
/// See `clock-generator-core/crates/core/src/execution/exports.rs` for both judgments and
/// `clock-generator/src/crafting/trial/export-delivery.ts` for the TypeScript description of belt demand.
pub mod export {
    pub(crate) use crate::execution::exports::{item_label_in_error, recipe_label_in_error};
    pub use crate::execution::exports::{
        Exported, Shortfall, Watched, exported_items, item_label, output_takers, shortfall_of_bins,
        shortfalls_of_window_cycle, watched,
    };
}
pub mod fraction;
pub mod fluid;
pub use recording::fuel;
mod game_data;
pub(crate) mod hash;
/// Planned windows derived from recorded inserter transfers. [`final_history`](crate::history::final_history) maps
/// those transfers onto the plan in `clock-generator-core/crates/core/src/execution/history.rs`.
/// The TypeScript transfer and range operations are in `clock-generator/src/crafting/sequence/inventory-transfer-history.ts`.
pub mod history {
    pub use crate::execution::history::{FinalHistory, Window, final_history};
    pub use crate::planning::controls::always_enabled;
}
pub mod keys {
    pub use crate::world::repeat_key::{StateKey, inventory_words, key_into, word};
    pub(crate) use crate::world::repeat_key::{belt_keys, certificate_key_into, fill_components, loss_key_into, observed_words};
}
/// Loss trials and recovery judgments. [`loss_trials`](crate::loss::loss_trials) applies disturbances and checks
/// subsequent output in `clock-generator-core/crates/core/src/execution/loss.rs`. The TypeScript trial
/// descriptions and counting rules are in `clock-generator/src/crafting/trial/disturbance-trial.ts`.
pub mod loss {
    pub use crate::execution::loss::continuation;
    pub use crate::execution::loss::{
        Args, Branch, CopiesOption, CopyAfterLoss, Judged, Loss, Outcome, Place, SharedEntry, Skipped,
        TickSums, Trial, TrialOptions, args_of, detach_history, loss_trials,
    };
    pub(crate) use crate::execution::loss::{Gate, set_gates, switch_of};
}
pub mod output_belt {
    pub use crate::world::belts::output_belt::{
        End, Ends, GAP, JoinLine, JoinSplitter, JoinStack, LOADER_TAKE_POSITION, OutputBelt,
        SPLITTER_LANE_LENGTH, STEP,
    };
    pub(crate) use crate::world::belts::output_belt::{EntranceEnd, Layout, NO_CUT, cut_before, drop_splits_entrance};
}
pub mod output_belt_config {
    pub(crate) use crate::build::output_belt::{line_events, lines_member};
    pub use crate::build::output_belt::{
        CurveDropTile, DropStatus, DropTile, InLineDropTile, Installed, Outcome, Point, Section, SideBelt, SideBeltOf, SideLoadConfig, SplitterConfig, Status,
        Stretch, UndergroundDropTile, graph_copies_refused, install_copies, install_one_copy, judged_window, preflight, preflight_text, rule_word, section_of,
    };
}
pub mod output_belt_hands {
    pub use crate::world::belts::output_belt_hands::{Blocker, DropHand, Evidence, HandRecord, Hands, OutputHand, StackRecord};
}
pub mod part {
    pub use crate::session::part::answer;
}
pub mod plan {
    pub use crate::planning::plan::{
        DRILL_PLAN_UNIT, Fraction, InserterClock, Plan, PlanBuild, PlanDrill, PlanFuel, PlanInserter,
        PlanMachine, PlanOutput, PlanOverrides, Setpoint, SlotMeasure, Transfer, belt_drop_ticks,
        crafting_shares, destroyed_plan_of, exact_copy_tick, exact_period, output_ends, plan_of, targets_of,
        unplanned_inserter_clocks, UnusedMachine,
    };
    pub(crate) use crate::planning::plan::{by_product_only, fuel_only, output_shares, per_craft};
}
pub mod plan_member;
pub mod planning;
pub mod record {
    pub use crate::recording::state_record::{header, record, slots_of, HEADER_BYTES, MAGIC};
}
/// Preparation, execution and results of a clock run. Start at [`clock_run`](crate::run::clock_run) in
/// `clock-generator-core/crates/core/src/execution/run.rs`. The adjacent `prepare.rs` prepares the
/// world and plan, and `outcome.rs` defines the completed run. TypeScript callers enter through
/// `clock-generator/src/crafting/plan/run-backend.ts`.
pub mod run {
    pub use crate::contracts::options::{GoOnAt, Ratio, RunOptions};
    pub use crate::contracts::request::Members;
    pub use crate::world::inserter::use_control;
    pub use crate::execution::history::TransferHistory;
    pub use crate::execution::outcome::{
        BackpressureFill, ClockResult, Fields, FillReport, FullOutputStock, LateOutputHandsCheck, Loops,
        RunOutcome, Stability, StateRepeat, TransferPlan,
    };
    pub use crate::execution::prepare::{
        Prepared, crafts_with_backpressure, looping_of, prepare,
        prepare_controls, prepare_only, prepare_ticks, prepared, tracks_prepare_states,
    };
    pub(crate) use crate::execution::prepare::{fill, lane_phase_ticks};
    pub(crate) use crate::execution::repeat::{repeat_bin_on_period, subtick_period};
    pub use crate::execution::run::{Reader, RunInput, clock_run, prepare_with_controls, refused_before_the_run};
}
pub mod scheduling {
    pub use crate::world::scheduling::{
        CAUSE_CONTROL_EDGE, CAUSE_CONTROL_SWAP, CAUSE_HAND_TRANSFER, CAUSE_MACHINE, CAUSE_NAMES,
        CAUSE_OTHER, Channel, EVENT_ACTIVATION, EVENT_ALARM, EVENT_DEACTIVATION, EVENT_NAMES, EVENT_UPDATE,
        Event, LISTED_ASLEEP_FOR_ITEMS, LISTED_ELSEWHERE, LISTED_UPDATE_LIST, Member, Node, Scheduling, Sleeper, Sleepers,
        WaitList,
    };
}
pub use recording::shadow;
pub mod shared_lane {
    pub use crate::world::belts::shared_lane::{
        Feeder, FeederArgs, Ratio, SettledHead, SharedLane, SharedLaneArgs, drop_landing, reach_peek,
        reach_take,
    };
}
pub mod silo {
    pub use crate::world::silo::WeightSlots;
}
pub use recording::states;
pub use recording::stock;
pub use recording::timeline;
#[cfg(feature = "wakecount")]
pub mod wakecount {
    pub use crate::world::wakecount::{
        CONTROLS, SITE_COMPLETE, SITE_DUE, SITE_OPENING, SITE_OTHER, SITE_RULE, SITE_STEP, SITE_WAKES,
        clock_ask, finish, finish_visits, idle_end, machine_lean, machine_still, machine_visit, machines,
        next_change, node_ask, notice_with_waiters, passed_over, print, site, sleep_registered, status_mark,
        update, update_class, wakes, wakes_visit,
    };
}
pub mod world;

pub use world::update::step;
pub use recording::state_record::run;

#[cfg(test)]
mod default_build {
    /// The counters of measuring builds (`wakecount`) are off in the default build, and no crate of the workspace turns
    /// them or check mode (`wakecheck`) on: the add-on, and the site's module compile neither
    #[test]
    fn has_no_counters_and_no_crate_turns_them_on() {
        assert!(!cfg!(feature = "wakecount"), "the counters are on in this build");
        let dir = env!("CARGO_MANIFEST_DIR");
        let own = std::fs::read_to_string(format!("{dir}/Cargo.toml")).expect("the engine's manifest");
        assert!(!own.lines().any(|l| l.trim_start().starts_with("default")), "the engine turns a feature on by default");
        for other in ["node", "job", "wasm-session"] {
            let text = std::fs::read_to_string(format!("{dir}/../{other}/Cargo.toml")).expect("a crate's manifest");
            for feature in ["wakecount", "wakecheck"] {
                assert!(!text.contains(feature), "crates/{other} turns {feature} on");
            }
        }
    }
}
