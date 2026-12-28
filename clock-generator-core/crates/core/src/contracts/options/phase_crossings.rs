use serde::Deserialize;
use std::collections::HashSet;

/// The inserters whose drops of an item are counted together
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Export {
    pub filler_ids: Vec<String>,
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
    pub known: HashSet<String>,
}
