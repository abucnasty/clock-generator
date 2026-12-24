//! A recorded series kept as its runs: each value once, with the ticks in a row it was held. Most series change every
//! dozen ticks or less often, so a long recording takes the room of its changes and not of its ticks.
#![forbid(unsafe_code)]

/// Whether two values of a series are one run: numbers by their bits, so 0 and -0 stay apart
pub trait SameValue: Copy {
    fn same(self, other: Self) -> bool;
}

impl SameValue for f64 {
    fn same(self, other: f64) -> bool {
        self.to_bits() == other.to_bits()
    }
}

macro_rules! same_by_eq {
    ($($t:ty),*) => { $(impl SameValue for $t {
        fn same(self, other: $t) -> bool {
            self == other
        }
    })* };
}
same_by_eq!(u8, bool, Option<usize>);

/// Keep the duration beside its value so a change grows one buffer.
/// Copy the fields by value. Packing keeps the same payload per run as
/// separate arrays, including five bytes for a flag and twelve for a double.
#[derive(Debug, Clone, Copy)]
#[repr(C, packed)]
struct Run<T: Copy> {
    value: T,
    count: u32,
}

/// The values of a series tick by tick, equal neighbours joined
#[derive(Debug, Clone)]
pub struct Runs<T: Copy> {
    runs: Vec<Run<T>>,
}

impl<T: Copy> Default for Runs<T> {
    fn default() -> Runs<T> {
        Runs { runs: Vec::new() }
    }
}

impl<T: SameValue> Runs<T> {
    /// The value after one more tick
    pub fn push(&mut self, value: T) {
        match self.runs.last_mut() {
            Some(last) if last.value.same(value) && last.count < u32::MAX => last.count += 1,
            _ => self.runs.push(Run { value, count: 1 }),
        }
    }

    /// The value of the last tick
    pub fn last(&self) -> Option<T> {
        self.runs.last().map(|run| run.value)
    }

    /// The bytes its runs take
    pub fn bytes(&self) -> usize {
        self.runs.capacity() * size_of::<Run<T>>()
    }

    /// Each value with its count of ticks in a row
    pub fn iter(&self) -> impl Iterator<Item = (T, u32)> + '_ {
        self.runs.iter().map(|run| (run.value, run.count))
    }

    /// The value of every tick
    pub fn ticks(&self) -> impl Iterator<Item = T> + '_ {
        self.iter().flat_map(|(value, count)| std::iter::repeat_n(value, count as usize))
    }
}

impl<T: SameValue> FromIterator<T> for Runs<T> {
    fn from_iter<I: IntoIterator<Item = T>>(values: I) -> Runs<T> {
        let mut runs = Runs::default();
        values.into_iter().for_each(|value| runs.push(value));
        runs
    }
}

impl<T: SameValue> From<Vec<T>> for Runs<T> {
    fn from(values: Vec<T>) -> Runs<T> {
        values.into_iter().collect()
    }
}
