use serde::Deserialize;
use std::collections::HashSet;

/// A product's fillers, whose drops of its item are counted together, and its takers, whose pickups of it are taken off
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Export {
    pub filler_ids: Vec<String>,
    #[serde(default)]
    pub taker_ids: Vec<String>,
    pub item: crate::ItemRef,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub offset: i64,
    pub bin_ticks: i64,
    pub max_crossings: usize,
    pub circuit_latency: i64,
    pub output_ids: Vec<String>,
    pub exports: Vec<Export>,
    /// The setpoint's item and the inserters that take it back off the output belts (no fillers: the output inserters are
    /// `output_ids`), only where there are some
    #[serde(default)]
    pub output_takers: Option<Export>,
    pub known: HashSet<String>,
}
