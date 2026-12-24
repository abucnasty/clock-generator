//! Members of an answer written straight from the records of a run: their text is made once, with no tree of values in between.
//! The members of an object are declared in the order of their names, as a tree of values writes them.
use serde::{Serialize, Serializer};
use serde_json::value::RawValue;
use std::cell::Cell;

/// A list whose items are made one at a time as they are written. It can be written once: writing it takes its items, and a
/// second writing panics. `written` writes each member once.
pub(crate) struct List<I>(Cell<Option<I>>);

/// The list of the items `items` gives
pub(crate) fn list<I: IntoIterator>(items: I) -> List<I> {
    List(Cell::new(Some(items)))
}

impl<I: IntoIterator<Item: Serialize>> Serialize for List<I> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.take().expect("a list is written once"))
    }
}

/// The member's text, kept as it is until the answer is written
pub(crate) fn written(member: impl Serialize) -> Box<RawValue> {
    serde_json::value::to_raw_value(&member).expect("a record serializes")
}

/// A recorder's rows without a nested array for each tick.
pub(crate) struct Triples<'a, A, B, C>(pub &'a [(A, B, C)]);

impl<A: Serialize, B: Serialize, C: Serialize> Serialize for Triples<'_, A, B, C> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeSeq;
        let mut triples = serializer.serialize_seq(Some(self.0.len() * 3))?;
        for (a, b, c) in self.0 {
            triples.serialize_element(a)?;
            triples.serialize_element(b)?;
            triples.serialize_element(c)?;
        }
        triples.end()
    }
}
