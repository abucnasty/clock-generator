//! The clock generator's tick engine in Rust: one `World` (flat arrays, `Clone`) stepped tick by tick, checked against
//! the TypeScript engine by the per-tick state record. No unsafe code.
#![forbid(unsafe_code)]

pub mod belts;
pub mod build;
pub mod codec;
pub mod config;
pub mod copies;
pub mod copies_record;
pub mod drops_record;
pub mod export;
pub mod fraction;
pub mod history;
pub mod keys;
pub mod loss;
pub mod numbers;
pub mod output_belt;
pub mod output_belt_config;
pub mod output_belt_hands;
pub mod plan;
pub mod plan_member;
pub mod planning;
pub mod record;
pub mod run;
pub mod scheduling;
pub mod shadow;
pub mod shared_lane;
pub mod states;
pub mod stock;
#[cfg(feature = "wakecount")]
pub mod wakecount;
pub mod world;

/// One tick, then the entry closes and opens the build description schedules for the tick it reached (the disturbed
/// variant of a copies world; a comparison applies the same schedule to the TypeScript after `runTick`)
pub fn step(world: &mut world::World) {
    world.run_tick();
    world.apply_disturbances();
}

/// Runs `ticks` ticks of a world, appending its record before the first tick and after each one when `recording`
pub fn run(world: &mut world::World, ticks: u64, recording: Option<&mut Vec<f64>>) {
    match recording {
        Some(out) => {
            record::record(world, out);
            for _ in 0..ticks {
                step(world);
                record::record(world, out);
            }
        }
        None => {
            for _ in 0..ticks {
                step(world);
            }
        }
    }
}
