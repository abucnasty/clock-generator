//! The repeat after a proven one (`record_next_repeat`), recorded without running the build again from its start.
#![forbid(unsafe_code)]

use crate::{stock::Stock, timetable, world::World};

/// Runs a copy of `world` on for `ticks` ticks, each recorded in `stock` and in the timetable, where the run has one. The
/// timetable is given back whole and is no longer the world's: a later step of the world would add its rows a second time.
/// The world is otherwise left as it stands.
pub(super) fn record(world: &mut World, ticks: i64, stock: &mut Stock) -> Result<Option<Vec<timetable::Record>>, String> {
    let timetable = world.timetable.take();
    // the histories are of the span alone and can be large: they stay with the world and are not copied
    let (transfers, states, leads) = (world.transfers.take(), world.states.take(), world.leads.take());
    let mut ahead = world.clone();
    (world.transfers, world.states, world.leads) = (transfers, states, leads);
    ahead.timetable = timetable;
    for _ in 0..ticks {
        crate::step(&mut ahead)?;
        stock.record(&mut ahead);
    }
    Ok(ahead.timetable)
}
