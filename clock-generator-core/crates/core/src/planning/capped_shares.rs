//! balance-capacity.ts `cappedShares`: the parts of the machines that fill an export belt where an even share is more than
//! one of them can make
use super::{Fraction, Res, lcm, parse};

/// The most parts of a cycle's hand that the search goes to: more would only lengthen the window cycle
const MAX_PARTS: i32 = 100;
/// The most parts that it goes to for shares that leave every machine some room: a clock for a machine that never rests is
/// harder to find
const MAX_PARTS_FOR_ROOM: i32 = 8;
const MAX_SAFE: f64 = 9007199254740991.0;

#[derive(Debug, PartialEq)]
pub(super) enum Shares {
    Even,
    Capped(Vec<Fraction>),
    None,
}

/// `items` a cycle shared among fillers with these hands, in hands, none above its capacity in items a cycle: even but for
/// the fillers that cannot make an even share, in the largest parts of a hand that fit, without a
/// filler at its capacity where few parts do that. `Even` where the even
/// shares fit, and `None` where no shares do.
pub(super) fn capped_shares(items: &Fraction, hands: &[f64], capacities: &[Fraction]) -> Res<Shares> {
    let even = items.div(&parse(hands.len() as f64)?)?.to_decimal();
    if !capacities.iter().any(|capacity| even > capacity.to_decimal() * (1.0 + 1.0 / 1e9)) {
        return Ok(Shares::Even);
    }
    let unit = hands.iter().copied().reduce(lcm).expect("a filler");
    let needed = items.div(&parse(unit)?)?;
    let tries = (1..=MAX_PARTS_FOR_ROOM).map(|times| (times, false)).chain((1..=MAX_PARTS).map(|times| (times, true)));
    for (times, may_be_full) in tries {
        let times = f64::from(times);
        let parts = needed.denominator() * times;
        let mut left = needed.numerator() * times;
        if parts > MAX_SAFE || left.abs() > MAX_SAFE {
            return Ok(Shares::None);
        }
        let room: Vec<f64> = capacities.iter().map(|capacity| {
            let most = capacity.to_decimal() / unit * parts;
            if may_be_full { (most * (1.0 + 1e-9)).floor() } else { ((most * (1.0 - 1e-9)).ceil() - 1.0).max(0.0) }
        }).collect();
        if room.iter().sum::<f64>() < left {
            continue;
        }
        let mut shares = vec![0.0; room.len()];
        let mut open: Vec<usize> = (0..room.len()).collect();
        while !open.is_empty() {
            let level = (left / open.len() as f64).floor();
            let (full, rest): (Vec<usize>, Vec<usize>) = open.iter().partition(|&&at| room[at] <= level);
            if full.is_empty() {
                let extra = left - level * open.len() as f64;
                for (place, &at) in open.iter().enumerate() {
                    shares[at] = level + if (place as f64) < extra { 1.0 } else { 0.0 };
                }
                break;
            }
            for at in full {
                shares[at] = room[at];
                left -= room[at];
            }
            open = rest;
        }
        return shares.iter().zip(hands).map(|(share, hand)| Fraction::of(*share, parts)?.mul(&parse(unit)?)?.div(&parse(*hand)?)).collect::<Res<Vec<_>>>().map(Shares::Capped);
    }
    Ok(Shares::None)
}

#[cfg(test)]
mod tests {
    use super::*;

    // balance-capacity.test.ts has the same cases
    #[test]
    fn a_filler_that_cannot_make_an_even_share_makes_what_it_can() {
        let of = |n, d| Fraction::of(n, d).unwrap();
        for (items, hands, capacities, expected) in [
            (56, vec![16.0, 16.0], vec![40, 20], Shares::Capped(vec![of(7.0, 3.0), of(7.0, 6.0)])),
            (60, vec![10.0, 10.0, 10.0], vec![15, 15, 60], Shares::Capped(vec![of(1.0, 1.0), of(1.0, 1.0), of(4.0, 1.0)])),
            (60, vec![16.0, 16.0], vec![40, 20], Shares::Capped(vec![of(5.0, 2.0), of(5.0, 4.0)])),
            (48, vec![8.0, 16.0], vec![20, 64], Shares::Capped(vec![of(2.0, 1.0), of(2.0, 1.0)])),
            (40, vec![16.0, 16.0], vec![40, 20], Shares::Even),
            (61, vec![16.0, 16.0], vec![40, 20], Shares::None),
        ] {
            let capacities: Vec<Fraction> = capacities.into_iter().map(Fraction::whole).collect();
            assert_eq!(capped_shares(&Fraction::whole(items), &hands, &capacities), Ok(expected), "{items} {hands:?}");
        }
    }
}
