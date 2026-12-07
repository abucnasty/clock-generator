pub type Item = usize;

/// An inventory (state/inventory-state.ts InventoryState): one record per item in the order first written, a record of
/// 0 kept; or a constant one (state/constant-inventory-state.ts), whose writes do nothing
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Inventory {
    pub records: Vec<(Item, f64)>,
    pub constant: bool,
    /// The wake list's write count: one more at every add, set and remove that is not a constant inventory's (whatever
    /// it wrote, 0 included); a sleeping machine reads it to know nothing was written. No key or record reads it.
    pub writes: u32,
}

impl Inventory {
    /// One more write (wrapping: a sleeper compares it every tick, and no tick writes 2^32 times)
    fn wrote(&mut self) {
        self.writes = self.writes.wrapping_add(1);
    }

    pub fn record_of(&self, item: Item) -> Option<f64> {
        self.records.iter().find(|(i, _)| *i == item).map(|(_, q)| *q)
    }

    pub fn get(&self, item: Item) -> f64 {
        self.record_of(item).unwrap_or(0.0)
    }

    pub fn add(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot add negative amount: {amount}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 += amount,
            None => self.records.push((item, amount)),
        }
    }

    /// InventoryState.setQuantity (a constant inventory's writes do nothing)
    pub fn set(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot set negative amount: {amount}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 = amount,
            None => self.records.push((item, amount)),
        }
    }

    pub fn remove(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot remove negative amount: {amount}");
        }
        let current = self.get(item);
        if current < amount {
            panic!("Insufficient inventory: have {current}, need {amount} of item {item}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 -= amount,
            None => self.records.push((item, current - amount)),
        }
    }
}
