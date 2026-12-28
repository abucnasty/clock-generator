//! The shadow of a run's warm-up (crafting/run-log/tick-ledger.ts `beginShadow`, `shadowOf`; unclocked-run.ts
//! `shadowOfOutputs`): what the output inserters have dropped, read at the warm-up's start, at the end of each whole
//! warm-up window cycle and over the recorded run's first window cycle (the judged cycle), with the ledger's row of it.
//! Kept only where the run asks (`run::Members::shadow`); it reads and changes nothing.
#![forbid(unsafe_code)]

use crate::world::World;

/// The shadow as the run leaves it, and the ledger's row (`TickShadowRow` without maker, purpose and runs)
#[derive(Debug, Clone)]
pub struct Shadow {
    /// The output inserters' items dropped, in the context's order (World order)
    outputs: Vec<usize>,
    pub window_cycle_ticks: f64,
    pub asked: f64,
    /// `not_whole` or `no_output` where the window cycles are not counted
    pub fixed: Option<&'static str>,
    /// The totals at the warm-up's start and after each whole warm-up window cycle
    pub warm_up: Vec<Vec<f64>>,
    judged_start: Option<Vec<f64>>,
    /// What the judged cycle gave: the totals after its first window cycle less those at its start
    pub judged: Option<Vec<f64>>,
}

/// The ledger's row of a shadow (`finish`)
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub outcome: &'static str,
    pub cycle: Option<usize>,
    pub stays: bool,
    pub ran: usize,
    pub asked: f64,
}

impl Shadow {
    /// `beginShadow(window_cycle_ticks, asked, outputs.length, read)`, made where the warm-up starts
    pub fn begin(world: &World, outputs: Vec<usize>, window_cycle_ticks: f64, asked: f64) -> Shadow {
        let fixed = if !(window_cycle_ticks.fract() == 0.0 && window_cycle_ticks > 0.0) {
            Some("not_whole")
        } else if outputs.is_empty() {
            Some("no_output")
        } else {
            None
        };
        let mut s = Shadow { outputs, window_cycle_ticks, asked, fixed, warm_up: Vec::new(), judged_start: None, judged: None };
        if fixed.is_none() {
            s.warm_up.push(s.read(world));
        }
        s
    }

    pub(crate) fn warmup_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::{nested_bytes, slice_bytes};
        slice_bytes(&self.outputs)
            + nested_bytes(&self.warm_up)
            + self.judged_start.as_deref().map_or(0, slice_bytes)
            + self.judged.as_deref().map_or(0, slice_bytes)
    }

    fn read(&self, world: &World) -> Vec<f64> {
        self.outputs.iter().map(|&k| world.inserters[k].output_dropped()).collect()
    }

    /// The tick a warm-up window cycle ends at, after `start`'s, where the cycles are counted
    pub fn first_cycle_end(&self, start: i64) -> Option<i64> {
        self.fixed.is_none().then(|| start + self.window_cycle_ticks as i64)
    }

    /// `cycle_ended`: a whole warm-up window cycle has run
    #[inline(never)]
    pub fn cycle_ended(&mut self, world: &World) {
        let totals = self.read(world);
        self.warm_up.push(totals);
    }

    pub(crate) fn replay_last_cycle(&mut self, cycles: usize) {
        if let [.., before, after] = self.warm_up.as_slice() {
            let amounts: Vec<_> = after.iter().zip(before).map(|(a, b)| a - b).collect();
            for _ in 0..cycles {
                let last = self.warm_up.last().unwrap();
                self.warm_up.push(last.iter().zip(&amounts).map(|(n, amount)| n + amount).collect());
            }
        }
    }

    /// `judged`: the recorded run starts
    pub fn judged_starts(&mut self, world: &World) {
        if self.fixed.is_none() {
            self.judged_start = Some(self.read(world));
        }
    }

    /// The judged recorder after a recorded tick, `ticks_run` ticks into the run
    #[inline(never)]
    pub fn judged_record(&mut self, world: &World, ticks_run: f64) {
        if self.judged.is_none() && ticks_run >= self.window_cycle_ticks {
            if let Some(start) = &self.judged_start {
                let now = self.read(world);
                self.judged = Some(now.iter().zip(start).map(|(n, s)| n - s).collect());
            }
        }
    }

    /// `finish`: the row the ledger counts
    pub fn row(&self) -> Row {
        let ran = self.warm_up.len().saturating_sub(1);
        if let Some(fixed) = self.fixed {
            return Row { outcome: fixed, cycle: None, stays: false, ran: 0, asked: self.asked };
        }
        if self.asked == 0.0 {
            return Row { outcome: "no_warm_up", cycle: None, stays: false, ran, asked: self.asked };
        }
        let Some(judged) = &self.judged else {
            return Row { outcome: "not_judged", cycle: None, stays: false, ran, asked: self.asked };
        };
        // `shadowOf` over each cycle's own output; items compared with `===`
        let cycles: Vec<Vec<f64>> =
            self.warm_up.windows(2).map(|p| p[1].iter().zip(&p[0]).map(|(a, b)| a - b).collect()).collect();
        let same = |c: &Vec<f64>| c.len() == judged.len() && c.iter().zip(judged).all(|(a, b)| a == b);
        match cycles.iter().position(same) {
            None => Row { outcome: "none", cycle: None, stays: false, ran, asked: self.asked },
            Some(first) => Row { outcome: "found", cycle: Some(first + 1), stays: cycles[first..].iter().all(same), ran, asked: self.asked },
        }
    }
}
