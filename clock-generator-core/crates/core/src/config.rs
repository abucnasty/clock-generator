//! Config and construction entry points.
#![forbid(unsafe_code)]

pub use crate::game_data::FactorioGameData;
pub use crate::world::belts::RadiusTable;
pub use crate::build::{
    build_for_run, build_of, build_of_copies, build_of_with_every_lane_dead_end, seed_moving_phases,
    world_of, world_of_in, Build, Labels, Single, TakerOrder, WindowCycle,
};
pub(crate) use crate::build::world_on_period;
pub use crate::contracts::config::{
    parse_config, BeltConfig, ChestConfig, Config, DrillConfig, DrillOverrides, DrillsConfig, DrillTargetConfig,
    DropSpot, EnableControl, End, InserterConfig, InserterOverrides, LaneConfig, LaneEndConfig, MachineConfig, Range,
};
pub(crate) use crate::contracts::config::{config_input, config_of_input};
pub use crate::contracts::output_lines::{
    Fallback, FallbackRule, LineEnd, OutputDrop, OutputLine, OutputLines, OutputLinesGraph, OutputSideLoad, OutputSplitter,
    ReceivingEntity, SideLoadSide, SplitterPriority, SplitterSides, TerminalLane,
};
#[cfg(test)]
pub use crate::contracts::config::config_of_value;

pub use crate::world::control::{clock_windows, subtick_clock_for_window_cycle};
pub(crate) use crate::world::control::{clock_kind, exact_subtick_clock};
#[allow(unused_imports, reason = "retain the crate-visible clock window helper")]
pub(crate) use crate::world::control::merged_clock_windows;
