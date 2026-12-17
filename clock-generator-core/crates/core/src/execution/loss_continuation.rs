//! A single synchronous Node generation owns the complete recovery requests saved here.
//! A request without the owner's exact key can neither capture nor consume a continuation.

use std::cell::RefCell;
use std::mem::size_of;

use super::{Outcome, PairObservations, Recovery, RecoveryPrice, World};

pub(super) struct Saved {
    pub(super) index: usize,
    pub(super) world: World,
    pub(super) recovery: Recovery,
    pub(super) observations: PairObservations,
}

pub(super) struct Entry {
    pub(super) start: i64,
    pub(super) slots: Vec<Saved>,
    pub(super) answer: Outcome,
    key: String,
    bytes: usize,
}

#[derive(Clone, Copy, Default, serde::Serialize)]
pub struct ProofCacheCounts {
    pub epoch: u32,
    pub saves: usize,
    pub hits: usize,
    pub trials: usize,
    pub retained_bytes: usize,
    pub peak_reserved_bytes: usize,
}

struct Store {
    handle: u32,
    budget: usize,
    minimum_bin: i64,
    entries: Vec<Entry>,
    counts: ProofCacheCounts,
}

thread_local! {
    static STORE: RefCell<Option<Store>> = const { RefCell::new(None) };
    static REQUEST: RefCell<Option<String>> = const { RefCell::new(None) };
}

pub fn begin(handle: u32, epoch: u32, budget: usize, minimum_bin: i64) {
    STORE.replace(Some(Store { handle, budget, minimum_bin, entries: Vec::new(),
        counts: ProofCacheCounts { epoch, ..ProofCacheCounts::default() } }));
}

pub fn counts(handle: u32) -> Option<ProofCacheCounts> {
    STORE.with_borrow(|store| store.as_ref().filter(|store| store.handle == handle).map(|store| store.counts))
}

pub fn end(handle: u32) -> Option<ProofCacheCounts> {
    STORE.with_borrow_mut(|store| {
        if store.as_ref().is_none_or(|store| store.handle != handle) { return None; }
        let mut counts = store.take()?.counts;
        counts.retained_bytes = 0;
        Some(counts)
    })
}

pub fn with_request<T>(handle: u32, key: String, run: impl FnOnce() -> T) -> T {
    let owns = STORE.with_borrow(|store| store.as_ref().is_some_and(|store| store.handle == handle));
    if !owns { return run(); }
    struct Clear;
    impl Drop for Clear {
        fn drop(&mut self) { REQUEST.replace(None); }
    }
    REQUEST.replace(Some(key));
    let _clear = Clear;
    run()
}

pub(super) fn key_for(bin: i64) -> Option<String> {
    REQUEST.take().filter(|_| STORE.with_borrow(|store| store.as_ref().is_some_and(|store| bin >= store.minimum_bin)))
}

pub(super) fn take(key: &str, start: i64, price: &RecoveryPrice) -> Option<Entry> {
    if price.pilot { return None; }
    STORE.with_borrow_mut(|store| {
        let store = store.as_mut()?;
        let found = store.entries.iter().position(|entry| entry.key == key && entry.start == start
            && entry.slots.iter().all(|slot| slot.recovery.output_per_bin.len() < price.cap_bins
                && price.trials.as_ref().is_none_or(|trials| trials.contains(&slot.index))))?;
        let entry = store.entries.swap_remove(found);
        store.counts.retained_bytes -= entry.bytes;
        store.counts.hits += 1;
        store.counts.trials += entry.slots.len();
        Some(entry)
    })
}

pub(super) struct Capture {
    key: String,
    start: i64,
    slots: Vec<Saved>,
    bytes: usize,
}

impl Capture {
    pub(super) fn new(key: String, start: i64) -> Option<Self> {
        let bytes = key.capacity() + size_of::<Entry>();
        let mut capture = Self { key, start, slots: Vec::new(), bytes: 0 };
        capture.reserve(bytes).then_some(capture)
    }

    fn reserve(&mut self, bytes: usize) -> bool {
        STORE.with_borrow_mut(|store| {
            let Some(store) = store.as_mut() else { return false; };
            let proposed = self.bytes.saturating_add(bytes);
            // Entry headers in the Vec remain allocated even when prior entries have been used.
            let headers = store.entries.capacity().saturating_sub(store.entries.len()) * size_of::<Entry>();
            let total = store.counts.retained_bytes.saturating_add(proposed).saturating_add(headers);
            if total > store.budget { return false; }
            self.bytes = proposed;
            store.counts.peak_reserved_bytes = store.counts.peak_reserved_bytes.max(total);
            true
        })
    }

    pub(super) fn save(&mut self, index: usize, world: &World, recovery: &Recovery, observations: &PairObservations) -> bool {
        let bytes = size_of::<Saved>().saturating_add(world.continuation_clone_bytes())
            .saturating_add(recovery.fork_bytes()).saturating_add(observations.clone_bytes());
        if !self.reserve(bytes) { return false; }
        self.slots.reserve_exact(1);
        self.slots.push(Saved { index, world: world.clone(), recovery: recovery.fork(), observations: observations.continuation_clone() });
        true
    }

    pub(super) fn finish(mut self, answer: &Outcome) {
        if self.slots.is_empty() || !answer.recovers || self.slots.len() != answer.trials.len()
            || answer.trials.len() as f64 != answer.planned_trials || !self.reserve(answer.clone_bytes()) {
            return;
        }
        let entry = Entry { key: self.key, start: self.start, slots: self.slots, answer: answer.clone(), bytes: self.bytes };
        STORE.with_borrow_mut(|store| {
            let Some(store) = store.as_mut() else { return; };
            store.entries.reserve_exact(1);
            store.counts.retained_bytes += entry.bytes;
            store.counts.saves += 1;
            store.entries.push(entry);
        });
    }
}
