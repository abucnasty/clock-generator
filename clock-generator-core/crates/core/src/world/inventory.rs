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

    /// Like get_near, check the expected record's item before using it.
    /// The ordinary write handles a missing record or a rejected amount.
    #[inline]
    pub(super) fn add_near(&mut self, item: Item, amount: f64, near: usize) {
        if !self.constant && amount >= 0.0 && self.records.get(near).is_some_and(|r| r.0 == item) {
            self.wrote();
            self.records[near].1 += amount;
        } else {
            self.add(item, amount);
        }
    }

    #[inline]
    pub(super) fn remove_near(&mut self, item: Item, amount: f64, near: usize) {
        if !self.constant && amount >= 0.0 && self.records.get(near).is_some_and(|r| r.0 == item && r.1 >= amount) {
            self.wrote();
            self.records[near].1 -= amount;
        } else {
            self.remove(item, amount);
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

#[test]
fn writes_check_the_expected_slot_and_preserve_record_order_and_wake_counts() {
    let mut stock = Inventory { records: vec![(9, 2.0), (8, 4.0)], constant: false, writes: u32::MAX };
    stock.add_near(8, 1.0, 1);
    stock.add_near(8, 1.0, 0);
    stock.remove_near(9, 1.0, 1);
    stock.remove_near(8, 0.0, 1);
    stock.remove_near(2, 0.0, 99);
    stock.add_near(3, 1.0, 0);
    stock.constant = true;
    stock.add_near(9, 8.0, 0);
    stock.remove_near(8, 2.0, 1);
    assert_eq!(stock.records, [(9, 1.0), (8, 6.0), (2, 0.0), (3, 1.0)]);
    assert_eq!(stock.writes, 5);
}
