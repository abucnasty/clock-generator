//! The maker log's one-copy timetable, sampled after the inserters update.
//! Only the phase rule contributes a control read. The sleep scheduler asks separately.
use crate::{config::Labels, world::{ControlKind, World, InserterPhase}};
use serde::Serialize;

const READ: u16 = 1;
const READ_ON: u16 = 2;
const OPEN: u16 = 4;
const AT_PICKUP: u16 = 8;
const WAITS: u16 = 16;
const TOOK: u16 = 32;
const CUT: u16 = 64;
const SWINGS_OUT: u16 = 128;
const HELD: u16 = 256;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Record {
    id: String,
    first_tick: i64,
    window_cycle_ticks: Option<i64>,
    rows: Vec<(u16, u16, i64)>,
    #[serde(skip)] phase: InserterPhase,
    #[serde(skip)] held: f64,
    #[serde(skip)] pub(crate) read: u8,
}
impl Record {
    pub fn of(world: &World, labels: &Labels) -> Vec<Self> {
        world.inserters.iter().zip(&labels.inserters).map(|(hand, (id, _))| Record {
            id: id.clone(), first_tick: -1, window_cycle_ticks: None, rows: Vec::new(),
            phase: hand.phase, held: hand.held.map_or(0.0, |p| p.1), read: 0,
        }).collect()
    }
    pub fn tick(&mut self, hand: &crate::world::Inserter, now: i64) {
        if self.first_tick < 0 { self.first_tick = now; }
        let held = hand.held.map_or(0.0, |p| p.1);
        let before_pickup = matches!(self.phase, InserterPhase::Pickup | InserterPhase::WaitingForSink);
        let position = match &hand.control.kind {
            ControlKind::Clock { offset, window_cycle_ticks, scale: 1, .. } if *window_cycle_ticks > 0 => {
                self.window_cycle_ticks.get_or_insert(*window_cycle_ticks);
                (now + offset).rem_euclid(*window_cycle_ticks)
            }
            _ => -1,
        };
        let mut bits = 0;
        if self.read != 0 { bits |= READ; }
        if self.read == 2 { bits |= READ_ON; }
        let open = if hand.control.looks_ahead { hand.control.enabled_in(now, 0) } else { self.read == 2 };
        if open { bits |= OPEN; }
        if hand.phase == InserterPhase::Pickup { bits |= AT_PICKUP; }
        if hand.phase == InserterPhase::WaitingForSink { bits |= WAITS; }
        if held > self.held { bits |= TOOK; }
        if before_pickup && hand.phase == InserterPhase::Disabled { bits |= CUT; }
        if before_pickup && hand.phase == InserterPhase::Swing { bits |= SWINGS_OUT; }
        if held > 0.0 { bits |= HELD; }
        self.rows.push((bits, held as u16, position));
        self.phase = hand.phase;
        self.held = held;
        self.read = 0;
    }
}
