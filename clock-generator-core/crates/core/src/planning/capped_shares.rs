//! balance-capacity.ts `cappedShares`: the parts of the machines that fill an export belt where an even share is more than
//! one of them can make
use super::{Fraction, Res, lcm, parse};

/// The most parts of a cycle's hand that the search goes to: more would only lengthen the window cycle
const MAX_PARTS: i32 = 100;
const MAX_SAFE: f64 = 9007199254740991.0;

/// `items` a cycle shared among fillers with these hands, in hands, none above its capacity in items a cycle: even but for
/// the fillers that cannot make an even share, in the largest parts of a hand that fit. None where the even shares fit, or
/// where no shares do.
pub(super) fn capped_shares(items: &Fraction, hands: &[f64], capacities: &[Fraction]) -> Res<Option<Vec<Fraction>>> {
    let even = items.div(&parse(hands.len() as f64)?)?.to_decimal();
    if !capacities.iter().any(|capacity| even > capacity.to_decimal() * (1.0 + 1.0 / 1e9)) {
        return Ok(None);
    }
    let unit = hands.iter().copied().reduce(lcm).expect("a filler");
    let needed = items.div(&parse(unit)?)?;
    for times in (1..=MAX_PARTS).map(f64::from) {
        let parts = needed.denominator() * times;
        let mut left = needed.numerator() * times;
        if parts > MAX_SAFE || left.abs() > MAX_SAFE {
            return Ok(None);
        }
        let room: Vec<f64> = capacities.iter().map(|capacity| (capacity.to_decimal() / unit * parts * (1.0 + 1e-9)).floor()).collect();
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
        return shares.iter().zip(hands).map(|(share, hand)| Fraction::of(*share, parts)?.mul(&parse(unit)?)?.div(&parse(*hand)?)).collect::<Res<Vec<_>>>().map(Some);
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    // balance-capacity.test.ts has the same cases
    #[test]
    fn a_filler_that_cannot_make_an_even_share_makes_what_it_can() {
        for (items, hands, capacities, expected) in [
            (56, vec![16.0, 16.0], vec![40, 20], Some(vec![(5.0, 2.0), (1.0, 1.0)])),
            (90, vec![10.0, 10.0, 10.0], vec![20, 15, 60], Some(vec![(2.0, 1.0), (1.0, 1.0), (6.0, 1.0)])),
            (60, vec![16.0, 16.0], vec![40, 20], Some(vec![(5.0, 2.0), (5.0, 4.0)])),
            (48, vec![8.0, 16.0], vec![16, 64], Some(vec![(2.0, 1.0), (2.0, 1.0)])),
            (40, vec![16.0, 16.0], vec![40, 20], None),
            (61, vec![16.0, 16.0], vec![40, 20], None),
        ] {
            let capacities: Vec<Fraction> = capacities.into_iter().map(Fraction::whole).collect();
            let expected = expected.map(|shares| shares.into_iter().map(|(n, d)| Fraction::of(n, d).unwrap()).collect::<Vec<_>>());
            assert_eq!(capped_shares(&Fraction::whole(items), &hands, &capacities), Ok(expected), "{items} {hands:?}");
        }
    }
}
