//! What the lane check's run of one copy alone reads (shared-lane-verdict.ts `runAlone` 791-804, shared-lane-model.ts
//! `recordInserters` 341-352 and `DropRecorder` 302-338; `handSizeFor`, inserter.ts 61): a drop recorder on every
//! inserter of the run's world, put in before the fill and ticked after the inserters' update, and each inserter's hand
//! by item. The reader keeps the ids it names by a filter: `recordInserters`' Map is in the context's order, as this is.
//! Off (None in `World`) for every run that does not ask for it. Reads only: it writes no control, gate, machine or
//! inventory, so the wake list is not told.

use serde::Serialize;

use crate::config::Labels;
use crate::copies_record::{hands_of, Drops, Hand};
use crate::serialization::written::list;
use crate::world::World;

/// The recorders of a run asked for `drops`: (the inserter's id, its recorder), in the World's inserter order
#[derive(Debug, Clone)]
pub struct DropsRecord {
    every: Vec<(String, Drops)>,
}

impl DropsRecord {
    /// Puts a recorder on every inserter, at tick 0 (`recordInserters` asserts it)
    pub fn of(world: &World, labels: &Labels) -> Result<DropsRecord, String> {
        if world.tick != 0 {
            return Err("The recorders go in before the first tick".into());
        }
        if labels.inserters.len() != world.inserters.len() {
            return Err("the labels name another count of inserters than the World holds".into());
        }
        Ok(DropsRecord { every: labels.inserters.iter().enumerate().map(|(k, (id, _))| (id.clone(), Drops::of(k, &world.inserters[k]))).collect() })
    }

    pub(crate) fn warmup_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        std::mem::size_of::<Self>()
            + slice_bytes(&self.every)
            + self.every.iter().map(|(id, d)| {
                id.len() + slice_bytes(&d.hands) + slice_bytes(&d.pickups) + slice_bytes(&d.hand_ends)
            }).sum::<usize>()
    }

    /// One tick, after the inserters' update and before the machines
    pub fn tick(&mut self, world: &World) {
        let tick = world.tick;
        for (_, d) in &mut self.every {
            d.tick(&world.inserters[d.inserter], tick);
        }
    }

    /// Each hand names an item by its index in the world or null for an empty hand.
    pub(crate) fn flat_member<'a>(&'a self, world: &'a World) -> impl Serialize + 'a {
        #[derive(Serialize)]
        struct FlatDrops<'a, R> {
            items: &'a [crate::ItemRef],
            rows: R,
        }
        FlatDrops {
            items: &world.items,
            rows: list(self.every.iter().map(|(id, d)| DropsMember {
                hand_ends: &d.hand_ends,
                hand_sizes: list(world.items.iter().zip(&world.inserters[d.inserter].hand_size_of)),
                hands: FlatHands(&d.hands),
                id,
                last_tick: d.last_tick,
                pickups: FlatHands(&d.pickups),
            })),
        }
    }

    /// The member `drops`: per inserter its id, hands, pickups, hand ends, last tick, and its hand for every item of the
    /// World (`hand_size_of`, which is `handSizeFor`: the hand by item, else the configured hand)
    pub(crate) fn member<'a>(&'a self, world: &'a World) -> impl Serialize + 'a {
        let items = &world.items;
        list(self.every.iter().map(|(id, d)| DropsMember {
            hand_ends: &d.hand_ends,
            hand_sizes: list(items.iter().zip(&world.inserters[d.inserter].hand_size_of)),
            hands: hands_of(&d.hands, items),
            id,
            last_tick: d.last_tick,
            pickups: hands_of(&d.pickups, items),
        }))
    }
}

#[derive(Serialize)]
struct DropsMember<'a, S, H, P> {
    hand_ends: &'a [i64],
    hand_sizes: S,
    hands: H,
    id: &'a str,
    last_tick: i64,
    pickups: P,
}

struct FlatHands<'a>(&'a [Hand]);

impl Serialize for FlatHands<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeSeq;
        let mut triples = serializer.serialize_seq(Some(self.0.len() * 3))?;
        for (tick, item, items) in self.0 {
            triples.serialize_element(tick)?;
            triples.serialize_element(item)?;
            triples.serialize_element(items)?;
        }
        triples.end()
    }
}
