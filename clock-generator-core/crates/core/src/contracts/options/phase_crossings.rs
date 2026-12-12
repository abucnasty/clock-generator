use serde::Deserialize;
use std::collections::HashSet;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub offset: i64,
    pub bin_ticks: i64,
    pub max_crossings: usize,
    pub circuit_latency: i64,
    pub output_ids: Vec<String>,
    pub exports: Vec<Vec<String>>,
    pub known: HashSet<String>,
}

/// Check all integer starts of one physical counter using a single prepared build.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MergerRequest {
    pub counter_ticks: i64,
    pub bin_ticks: i64,
    pub max_crossings: usize,
    pub circuit_latency: i64,
    pub output_ids: Vec<String>,
    pub rotated_ids: Vec<String>,
    pub can_merge: bool,
    pub expected_per_bin: f64,
    pub tolerance: f64,
    pub stride_window_cycles: f64,
}

impl MergerRequest {
    pub(crate) fn validate(&self) -> Result<(), String> {
        let limit = crate::execution::run::SIMULATION_BUDGET_TICKS as i64;
        if !(1..limit).contains(&self.counter_ticks)
            || !(1..limit).contains(&self.bin_ticks)
            || self.bin_ticks % self.counter_ticks != 0
            || !(1..=48).contains(&self.max_crossings)
            || self.circuit_latency < 0
            || !(self.expected_per_bin >= 0.0 && (self.expected_per_bin * self.max_crossings as f64).is_finite())
            || !(self.tolerance.is_finite() && self.tolerance >= 0.0)
            || !(self.stride_window_cycles.is_finite() && self.stride_window_cycles >= 1.0)
            || (self.can_merge && (self.bin_ticks != self.counter_ticks || self.stride_window_cycles != 1.0))
        {
            return Err("start phase proof: invalid batch crossing or production range".into());
        }
        Ok(())
    }
}
