use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Seed {
    pub(crate) machine: String,
    pub(crate) output_inserter: String,
    pub(crate) stock: f64,
    pub(crate) ingredient: f64,
    pub(crate) progress: f64,
    pub(crate) bonus_progress: f64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub(crate) settle_ticks: usize,
    pub(crate) clock_place: i64,
    pub(crate) stock_item: crate::ItemRef,
    pub(crate) ingredient_item: crate::ItemRef,
    pub(crate) seeds: Vec<Seed>,
    pub(crate) rows: usize,
    pub(crate) cut_after_row: usize,
    pub(crate) restore_after_row: usize,
}
