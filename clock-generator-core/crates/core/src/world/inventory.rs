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

    #[inline(always)]
    pub fn record_of(&self, item: Item) -> Option<f64> {
        self.records.iter().find(|(i, _)| *i == item).map(|(_, q)| *q)
    }

    #[inline(always)]
    pub fn get(&self, item: Item) -> f64 {
        self.record_of(item).unwrap_or(0.0)
    }

    /// `get`, looking first at the record `near`. The record's item is compared, so a wrong or outdated `near` costs the
    /// search and never changes the answer (an item has one record)
    #[inline(always)]
    pub fn get_near(&self, item: Item, near: usize) -> f64 {
        match self.records.get(near) {
            Some(&(i, quantity)) if i == item => {
                debug_assert_eq!(self.record_of(item).map(f64::to_bits), Some(quantity.to_bits()), "item {item} has two records");
                quantity
            }
            _ => self.get(item),
        }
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
        let at = self.records.iter().position(|(i, _)| *i == item);
        let have = at.map_or(0.0, |at| self.records[at].1);
        if have < amount {
            panic!("Insufficient inventory: have {have}, need {amount} of item {item}");
        }
        self.wrote();
        match at {
            Some(at) => self.records[at].1 = have - amount,
            None => self.records.push((item, have - amount)),
        }
    }
}
