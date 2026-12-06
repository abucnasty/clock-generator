//! The clock generator's tick engine in Rust: one `World` (flat arrays, `Clone`) stepped tick by tick, checked against
//! the TypeScript engine by the per-tick state record. No unsafe code.
#![forbid(unsafe_code)]

pub mod answer_text {
    pub use crate::contracts::response::outcome_text;
}
pub mod belts;
pub mod build;
pub mod codec;
mod contracts;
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
pub mod copies;
pub mod copies_record;
mod copies_trace;
mod output_block_trace;
mod phase_crossings;
mod timetable;
pub mod drops_record;
pub mod export;
pub mod fraction;
pub mod fuel;
pub mod history;
pub mod keys;
pub mod loss;
pub mod numbers;
pub mod output_belt;
pub mod output_belt_config;
pub mod output_belt_hands;
pub mod part {
    pub use crate::session::part::answer;
}
pub mod plan;
pub mod plan_member;
pub mod planning;
pub mod record;
pub mod run;
pub mod scheduling;
pub mod shadow;
pub mod shared_lane;
pub mod silo;
pub mod states;
pub mod stock;
pub mod timeline;
#[cfg(feature = "wakecount")]
pub mod wakecount;
pub mod world;

/// One tick, then the entry closes and opens the build description schedules for the tick it reached (the disturbed
/// variant of a copies world; a comparison applies the same schedule to the TypeScript after `runTick`)
pub fn step(world: &mut world::World) -> Result<(), String> {
    world.run_tick()?;
    world.apply_disturbances();
    Ok(())
}

/// Runs `ticks` ticks of a world, appending its record before the first tick and after each one when `recording`
pub fn run(world: &mut world::World, ticks: u64, recording: Option<&mut Vec<f64>>) -> Result<(), String> {
    match recording {
        Some(out) => {
            record::record(world, out);
            for _ in 0..ticks {
                step(world)?;
                record::record(world, out);
            }
        }
        None => {
            for _ in 0..ticks {
                step(world)?;
            }
        }
    }
    Ok(())
}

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
