//! The maker log's one-copy timetable, sampled after the inserters update.
//! Only the phase rule contributes a control read. The sleep scheduler asks separately.
use crate::{config::Labels, world::{ControlKind, World, InserterPhase}};
use serde::{ser::SerializeSeq, Serialize, Serializer};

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
/// Serialize the legacy rows, or compact runs of (length, bits, held, first position).
pub struct Recording<'a>(pub &'a [Record], pub bool);

impl Record {
    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        self.id.len() + std::mem::size_of_val(self.rows.as_slice())
    }
}


impl Serialize for Recording<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if !self.1 {
            return self.0.serialize(serializer);
        }
        let mut records = serializer.serialize_seq(Some(self.0.len()))?;
        for record in self.0 {
            if let Some(runs) = record.runs() {
                #[derive(Serialize)]
                struct Compact<'a> {
                    id: &'a str,
                    first_tick: i64,
                    window_cycle_ticks: Option<i64>,
                    runs: Vec<(usize, u16, u16, i64)>,
                }
                records.serialize_element(&Compact {
                    id: &record.id,
                    first_tick: record.first_tick,
                    window_cycle_ticks: record.window_cycle_ticks,
                    runs,
                })?;
            } else {
                records.serialize_element(record)?;
            }
        }
        records.end()
    }
}

impl Record {
    fn runs(&self) -> Option<Vec<(usize, u16, u16, i64)>> {
        let mut runs: Vec<(usize, u16, u16, i64)> = Vec::new();
        let mut next = self.rows.first().map(|&(_, _, position)| position);
        for &(bits, held, position) in &self.rows {
            let valid_position = self.window_cycle_ticks.map_or(position == -1, |period| (0..period).contains(&position));
            if Some(position) != next || !valid_position {
                return None;
            }
            next = Some(self.window_cycle_ticks.map_or(-1, |period| (position + 1) % period));
            match runs.last_mut() {
                Some((count, last_bits, last_held, _)) if *last_bits == bits && *last_held == held => *count += 1,
                _ => runs.push((1, bits, held, position)),
            }
        }
        Some(runs)
    }

    /// Whether the rows of the last `period` ticks can stand for `cycles` more periods: there are that many rows, and
    /// each clock's window cycle divides the period, so a repeated row opens and reads as it did
    pub(crate) fn can_repeat(&self, period: usize) -> bool {
        self.rows.len() >= period && self.window_cycle_ticks.is_none_or(|window| window > 0 && period as i64 % window == 0)
    }

    /// The rows of the drill warm-up replay's left-out cycles: the last `period` rows, `cycles` times, as the steps the
    /// replay leaves out would record them (`can_repeat` first)
    pub(crate) fn repeat_last(&mut self, period: usize, cycles: usize) {
        let last = self.rows[self.rows.len() - period..].to_vec();
        self.rows.reserve(period * cycles);
        for _ in 0..cycles {
            self.rows.extend_from_slice(&last);
        }
    }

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
