//! The recordings of the last runs, kept so that a caller asks for the few series it reads (the member `stock_held`).
use crate::contracts::response::held_series;
use crate::stock::Stock;
use std::collections::VecDeque;

/// The bytes of runs kept at most, but always the last recording
const HELD_BYTES: usize = 16 << 20;

struct Held {
    id: u64,
    stock: Stock,
    names: Vec<String>,
    bytes: usize,
}

/// The least recently read first
#[derive(Default)]
pub(super) struct Stocks {
    kept: VecDeque<Held>,
    bytes: usize,
    given: u64,
}

impl Stocks {
    /// What the next recording is kept as
    pub fn next(&self) -> u64 {
        self.given
    }

    pub fn keep(&mut self, stock: Stock, names: Vec<String>) {
        let bytes = stock.bytes();
        self.bytes += bytes;
        self.kept.push_back(Held { id: self.given, stock, names, bytes });
        self.given += 1;
        while self.bytes > HELD_BYTES && self.kept.len() > 1 {
            self.bytes -= self.kept.pop_front().map_or(0, |old| old.bytes);
        }
    }

    /// The answer of the kind `held_series`: the series, or null where the recording is kept no more
    pub fn answer(&mut self, id: u64, place: usize) -> String {
        let series = self.kept.iter().position(|held| held.id == id).and_then(|at| {
            let held = self.kept.remove(at)?;
            let series = held_series(&held.stock, &held.names, place);
            self.kept.push_back(held);
            series
        });
        format!(r#"{{"ok":true,"kind":"held_series","series":{}}}"#, series.as_deref().unwrap_or("null"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::response::stock::stock_as_periods;
    use crate::stock::InserterSeries;
    use serde_json::{json, Value};

    fn stock(held: Vec<f64>) -> Stock {
        let states: Vec<u8> = held.iter().map(|&held| u8::from(held > 0.0)).collect();
        Stock {
            ticks: held.len() as u64,
            detail: "wake-ups",
            machines: vec![],
            inserters: vec![InserterSeries {
                held: held.clone().into(),
                held_item: held.iter().map(|&held| (held > 0.0).then_some(0)).collect(),
                status: states.clone().into(),
                factorio_state: states.into(),
                at_pickup: held.iter().map(|&held| held == 0.0).collect(),
                drop_room: None,
            }],
            machine_names: vec![],
            inserter_ids: vec!["inserter:1".into()],
            items: vec![],
        }
    }

    fn names_of(stock: &Stock) -> Vec<String> {
        serde_json::from_value(stock_as_periods(stock)["names"].clone()).unwrap()
    }

    fn series(stocks: &mut Stocks, id: u64, place: usize) -> Value {
        serde_json::from_str::<Value>(&stocks.answer(id, place)).unwrap()["series"].clone()
    }

    #[test]
    fn a_kept_series_is_the_one_its_recording_writes() {
        let mut stocks = Stocks::default();
        let recorded = [stock(vec![0.0, 0.0, 3.0, 3.0, 0.0]), stock(vec![5.0, 0.0])];
        for stock in &recorded {
            stocks.keep(stock.clone(), names_of(stock));
        }
        for (id, stock) in recorded.iter().enumerate() {
            let whole = &stock_as_periods(stock)["inserters"][0];
            for (place, member) in ["held", "held_item", "status", "factorio_state", "at_pickup"].into_iter().enumerate() {
                assert_eq!(series(&mut stocks, id as u64, place), whole[member], "{member}");
            }
        }
        assert_eq!(series(&mut stocks, 0, 5), json!(null));
        assert_eq!(series(&mut stocks, 2, 0), json!(null));
    }

    #[test]
    fn the_recording_read_longest_ago_goes_first() {
        let mut stocks = Stocks::default();
        let many = || stock((0..500_000).map(f64::from).collect());
        for _ in 0..2 {
            stocks.keep(many(), vec![]);
        }
        assert_ne!(series(&mut stocks, 0, 0), json!(null));
        stocks.keep(many(), vec![]);
        assert_eq!(series(&mut stocks, 1, 0), json!(null));
        assert!(stocks.bytes <= HELD_BYTES || stocks.kept.len() == 1);
    }
}
