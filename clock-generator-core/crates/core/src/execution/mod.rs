//! Preparation, clock runs, results and diagnostic traces.

mod by_product_wait;
pub(crate) mod drill_warmup;
pub(crate) mod exports;
mod filled_silo;
pub(crate) mod history;
pub(crate) mod loss;
mod next_repeat;
#[cfg(test)]
mod next_repeat_tests;
pub(crate) mod outcome;
pub(crate) mod prepare;
pub(crate) mod repeat;
pub(crate) mod repeat_certificate;
mod repeat_ledger;
pub(crate) mod return_witness;
pub(crate) mod run;
#[cfg(test)]
mod stop_off_output_tests;
pub(crate) mod traces;
