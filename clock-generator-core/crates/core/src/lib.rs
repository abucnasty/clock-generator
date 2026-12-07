//! The clock generator's tick engine in Rust: one `World` (flat arrays, `Clone`) stepped tick by tick, checked against
//! the TypeScript engine by the per-tick state record. No unsafe code.
#![forbid(unsafe_code)]

pub mod answer_text {
    pub use crate::contracts::response::outcome_text;
}
pub mod belts {
    pub use crate::world::belts::{Arm, Belt, Belts, Lane, Motion, SharedCaps, Stock, Traffic};
}
pub mod build;
pub mod codec;
mod contracts;
mod execution;
mod recording;
mod serialization;
mod session;
pub mod input {
    pub use crate::serialization::{Object, OrderedJsonValue};
}
pub mod request {
    pub use crate::contracts::request::{Operation, Request};
    pub use crate::contracts::response::refused;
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
pub mod export {
    pub use crate::execution::exports::{
        Exported, Shortfall, Watched, exported_items, item_label, shortfall_of_bins,
        shortfalls_of_window_cycle, watched,
    };
}
pub mod fraction;
pub use recording::fuel;
mod game_data;
pub mod history {
    pub use crate::execution::history::{FinalHistory, Window, final_history};
    pub use crate::planning::controls::always_enabled;
}
pub mod keys {
    pub use crate::world::repeat_key::{StateKey, inventory_words, key_into, word};
    pub(crate) use crate::world::repeat_key::{belt_keys, fill_components, observed_words};
}
pub mod loss {
    pub use crate::execution::loss::{
        Args, Branch, CopiesOption, CopyAfterLoss, Judged, Loss, Outcome, Place, SharedEntry, Skipped,
        TickSums, Trial, TrialOptions, args_of, detach_history, loss_trials,
    };
    pub(crate) use crate::execution::loss::{Gate, set_gates, switch_of};
}
pub mod numbers;
pub mod output_belt {
    pub use crate::world::belts::output_belt::{
        End, Ends, GAP, JoinLine, JoinSplitter, JoinStack, LOADER_TAKE_POSITION, OutputBelt,
        SPLITTER_LANE_LENGTH, STEP,
    };
}
pub mod output_belt_config {
    pub use crate::build::output_belt::{
        DropTile, Installed, Point, Section, SideBelt, SideBeltOf, SideLoadConfig, SplitterConfig, Stretch,
        install_copies, install_one_copy, section_of,
    };
}
pub mod output_belt_hands {
    pub use crate::world::belts::output_belt_hands::{DropHand, Hands, OutputHand};
}
pub mod part {
    pub use crate::session::part::answer;
}
pub mod plan {
    pub use crate::planning::plan::{
        DRILL_ITEMS_PER_SWING, Fraction, InserterClock, Plan, PlanBuild, PlanDrill, PlanFuel, PlanInserter,
        PlanMachine, PlanOutput, PlanOverrides, Setpoint, SlotMeasure, Transfer, belt_drop_ticks,
        crafting_shares, destroyed_plan_of, exact_copy_tick, exact_period, output_ends, plan_of, targets_of,
        unplanned_inserter_clocks,
    };
    pub(crate) use crate::planning::plan::{by_product_only, fuel_only, per_craft};
}
pub mod plan_member;
pub mod planning;
pub mod record {
    pub use crate::recording::state_record::{header, record, slots_of, HEADER_BYTES, MAGIC};
}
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
        Prepared, crafts_with_backpressure, fill_start_of, kick_start_cold, looping_of, prepare,
        prepare_controls, prepare_only, prepare_ticks, prepared, tracks_prepare_states,
    };
    pub(crate) use crate::execution::prepare::{fill, lane_phase_ticks};
    pub use crate::execution::repeat::proven_repeat_bin;
    pub(crate) use crate::execution::repeat::{repeat_bin_on_period, subtick_period};
    pub use crate::execution::run::{Reader, RunInput, clock_run, refused_before_the_run};
}
pub mod scheduling {
    pub use crate::world::scheduling::{
        CAUSE_CONTROL_EDGE, CAUSE_CONTROL_SWAP, CAUSE_HAND_TRANSFER, CAUSE_MACHINE, CAUSE_NAMES,
        CAUSE_OTHER, Channel, EVENT_ACTIVATION, EVENT_ALARM, EVENT_DEACTIVATION, EVENT_NAMES, EVENT_UPDATE,
        Event, LISTED_ASLEEP_FOR_ITEMS, LISTED_ELSEWHERE, LISTED_UPDATE_LIST, Member, Node, Scheduling,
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
    /// them or check mode (`wakecheck`) on: the add-on, the site's module and the batch call compile neither
    #[test]
    fn has_no_counters_and_no_crate_turns_them_on() {
        assert!(!cfg!(feature = "wakecount"), "the counters are on in this build");
        let dir = env!("CARGO_MANIFEST_DIR");
        let own = std::fs::read_to_string(format!("{dir}/Cargo.toml")).expect("the engine's manifest");
        assert!(!own.lines().any(|l| l.trim_start().starts_with("default")), "the engine turns a feature on by default");
        for other in ["node", "batch", "wasm-session"] {
            let text = std::fs::read_to_string(format!("{dir}/../{other}/Cargo.toml")).expect("a crate's manifest");
            for feature in ["wakecount", "wakecheck"] {
                assert!(!text.contains(feature), "crates/{other} turns {feature} on");
            }
        }
    }
}
