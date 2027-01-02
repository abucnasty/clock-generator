//! data-types/fraction.ts: a ratio of two doubles, reduced, the sign on the numerator. Each operation is the
//! TypeScript's: the products as doubles where `Number.isSafeInteger` holds for them, else exact (the `fraction` crate's
//! `DynaFraction`, u64 that grows to BigUint, where the TypeScript has BigInt), reduced, kept where it fits safe integers,
//! else the nearest ratio with a denominator up to 2^40 (by hand on the crate's BigUint: no crate rounds the TypeScript's
//! way). Reading a double is by hand too: the TypeScript multiplies by 10 in floating point.
#![forbid(unsafe_code)]

use fraction::{BigUint, DynaFraction, FromPrimitive, Sign, ToPrimitive};

type Res<T> = Result<T, String>;
pub(crate) type Exact = DynaFraction<u64>;

const MAX_SAFE: f64 = 9007199254740991.0;
const MAX_DENOMINATOR: u64 = 1 << 40;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fraction {
    n: f64,
    d: f64,
}

fn is_safe_integer(x: f64) -> bool {
    x.fract() == 0.0 && x.abs() <= MAX_SAFE
}

/// The greatest common divisor, never negative: `gcd(0, x)` and `gcd(x, 0)` are `|x|`. The remainder of doubles is
/// exact, so whole numbers past 2^53 and fractions keep their own divisor.
pub(crate) fn gcd(a: f64, b: f64) -> f64 {
    let (mut a, mut b) = (a.abs(), b.abs());
    while b != 0.0 {
        (a, b) = (b, a % b);
    }
    a
}

/// The least common multiple of two whole numbers above 0, divided first so that the product stays small
pub(crate) fn lcm(a: f64, b: f64) -> f64 {
    a / gcd(a, b) * b
}

/// The greatest common divisor of whole ticks. Its sign is what the remainder leaves: callers give no negative number.
pub(crate) fn gcd_ticks(mut a: i64, mut b: i64) -> i64 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

/// `BigInt(x)` of an integer double, its magnitude
fn big(x: f64) -> BigUint {
    BigUint::from_f64(x.abs()).expect("a finite integer double")
}

/// n/d of two integer doubles, d not zero, exactly
fn exact(n: f64, d: f64) -> Exact {
    if (n < 0.0) != (d < 0.0) { Exact::new_neg(big(n), big(d)) } else { Exact::new(big(n), big(d)) }
}

/// Whether an exact member fits `Number.isSafeInteger`
fn safe(x: &BigUint) -> bool {
    *x <= BigUint::from(MAX_SAFE as u64)
}

/// The reduced exact ratio's sign and members
fn members(r: &Exact) -> Res<(bool, BigUint, BigUint)> {
    match (r.numer(), r.denom()) {
        (Some(n), Some(d)) => Ok((r.sign() == Some(Sign::Minus), n.clone().into(), d.clone().into())),
        _ => Err("an exact fraction that is not a ratio".into()),
    }
}

/// decimalToFraction: times 10 until whole, as doubles; refused at a denominator of 1e22
fn decimal_to_fraction(input: f64) -> Res<(f64, f64)> {
    let (mut decimal, mut denominator) = (input, 1.0);
    while decimal % 1.0 != 0.0 {
        if denominator >= 1e22 {
            return Err(format!("Cannot read {input} as a fraction: too many decimal places"));
        }
        decimal *= 10.0;
        denominator *= 10.0;
    }
    Ok((decimal, denominator))
}

/// |h * d - n * k| * other
fn error_of(h: &BigUint, d: &BigUint, n: &BigUint, k: &BigUint, other: &BigUint) -> BigUint {
    let (a, b) = (h * d, n * k);
    (if a >= b { a - b } else { b - a }) * other
}

/// boundedApproximation: the nearest n/d (n >= 0, d > 0) with denominator <= 2^40 and numerator <= MAX_SAFE, by the
/// continued fraction and its best semiconvergent, as (numerator, denominator)
fn bounded_approximation(n: &BigUint, d: &BigUint) -> (BigUint, BigUint) {
    let (max_d, max_n) = (BigUint::from(MAX_DENOMINATOR), BigUint::from(MAX_SAFE as u64));
    let (mut x, mut y) = (n.clone(), d.clone());
    let (mut h2, mut h1, mut k2, mut k1) = (BigUint::ZERO, BigUint::from(1u8), BigUint::from(1u8), BigUint::ZERO);
    while y != BigUint::ZERO {
        let a = &x / &y;
        (x, y) = (y.clone(), &x % &y);
        let h = &a * &h1 + &h2;
        let k = &a * &k1 + &k2;
        if k > max_d || h > max_n {
            if k1 == BigUint::ZERO {
                return (n / d, BigUint::from(1u8));
            }
            let mut t = a.min((&max_d - &k2) / &k1);
            if h1 != BigUint::ZERO {
                t = t.min((&max_n - &h2) / &h1);
            }
            let (mut best_h, mut best_k) = (h1, k1);
            if t >= BigUint::from(1u8) {
                let semi_h = &t * &best_h + &h2;
                let semi_k = &t * &best_k + &k2;
                let semi_error = error_of(&semi_h, d, n, &semi_k, &best_k);
                let best_error = error_of(&best_h, d, n, &best_k, &semi_k);
                if semi_error < best_error {
                    (best_h, best_k) = (semi_h, semi_k);
                }
            }
            return (best_h, best_k);
        }
        (h2, h1, k2, k1) = (h1, h, k1, k);
    }
    (h1, k1)
}

impl Fraction {
    /// `new Fraction(n, d)` of two integers: reduced by the double gcd
    pub fn of(n: f64, d: f64) -> Res<Fraction> {
        if !(n.is_finite() && n.fract() == 0.0 && d.is_finite() && d.fract() == 0.0) {
            return Err("Numerator and denominator must be integers".into());
        }
        if d == 0.0 {
            return Err("Denominator cannot be zero".into());
        }
        let divisor = gcd(n, d);
        let (mut num, mut den) = (n / divisor, d / divisor);
        if den < 0.0 {
            num = -num;
            den = -den;
        }
        Ok(Fraction { n: if num == 0.0 { 0.0 } else { num }, d: den })
    }

    /// `new Fraction(x)` of a double (parseInput): an integer as it is, else decimalToFraction, the sign kept apart
    pub fn parse(x: f64) -> Res<Fraction> {
        if !x.is_finite() {
            return Err(format!("Invalid input format: {x}"));
        }
        if x.fract() == 0.0 {
            return Fraction::of(x, 1.0);
        }
        let (n, d) = decimal_to_fraction(x.abs())?;
        Fraction::of(if x < 0.0 { -n } else { n }, d)
    }

    /// laneRateOf (config/setpoint-rate.ts): the simplest fraction that a lane's rate, a double above 0, cannot be told
    /// from, up to a denominator of a million, so that 3.3333333333333335 is 10/3. Else the double as `parse` reads it.
    pub(crate) fn of_lane_rate(rate: f64) -> Res<Fraction> {
        let tolerance = rate * 4.0 * f64::EPSILON;
        let (mut h2, mut h1, mut k2, mut k1) = (0.0, 1.0, 1.0, 0.0);
        let mut rest = rate;
        loop {
            let whole = rest.floor();
            (h2, h1, k2, k1) = (h1, whole * h1 + h2, k1, whole * k1 + k2);
            if !(k1 <= 1_000_000.0 && is_safe_integer(h1)) {
                return Fraction::parse(rate);
            }
            if (h1 / k1 - rate).abs() <= tolerance {
                return Fraction::of(h1, k1);
            }
            rest = 1.0 / (rest - whole);
        }
    }

    pub fn whole(x: i64) -> Fraction {
        Fraction { n: x as f64, d: 1.0 }
    }

    pub fn numerator(&self) -> f64 {
        self.n
    }

    pub fn denominator(&self) -> f64 {
        self.d
    }

    pub fn to_decimal(&self) -> f64 {
        self.n / self.d
    }

    pub(crate) fn nonnegative_exact(&self) -> Option<Exact> {
        (self.n >= 0.0 && is_safe_integer(self.n) && is_safe_integer(self.d))
            .then(|| exact(self.n, self.d))
    }

    pub(crate) fn from_exact_checked(value: &Exact) -> Option<Fraction> {
        let (negative, n, d) = members(value).ok()?;
        if negative || !safe(&n) || !safe(&d) { return None; }
        Some(Fraction { n: n.to_f64()?, d: d.to_f64()? })
    }

    /// fromBigInts of a reduced exact result: kept where it fits safe integers, else bounded
    fn from_exact(r: Exact) -> Res<Fraction> {
        let (negative, n, d) = members(&r)?;
        let (n, d) = if safe(&n) && safe(&d) { (n, d) } else { bounded_approximation(&n, &d) };
        let n = n.to_f64().expect("a bounded numerator");
        Fraction::of(if negative { -n } else { n }, d.to_f64().expect("a bounded denominator"))
    }

    fn sum(&self, o: &Fraction, minus: bool) -> Res<Fraction> {
        let p = self.n * o.d;
        let q = o.n * self.d;
        let num = if minus { p - q } else { p + q };
        let den = self.d * o.d;
        if [p, q, num, den].iter().all(|&x| is_safe_integer(x)) {
            return Fraction::of(num, den);
        }
        let (a, b) = (exact(self.n, self.d), exact(o.n, o.d));
        Fraction::from_exact(if minus { a - b } else { a + b })
    }

    pub fn add(&self, o: &Fraction) -> Res<Fraction> {
        self.sum(o, false)
    }

    pub fn sub(&self, o: &Fraction) -> Res<Fraction> {
        self.sum(o, true)
    }

    fn product(an: f64, ad: f64, bn: f64, bd: f64) -> Res<Fraction> {
        let (num, den) = (an * bn, ad * bd);
        if is_safe_integer(num) && is_safe_integer(den) {
            return Fraction::of(num, den);
        }
        Fraction::from_exact(exact(an, ad) * exact(bn, bd))
    }

    pub fn mul(&self, o: &Fraction) -> Res<Fraction> {
        Fraction::product(self.n, self.d, o.n, o.d)
    }

    pub fn div(&self, o: &Fraction) -> Res<Fraction> {
        if o.n == 0.0 {
            return Err(format!("Invalid fraction: {}/0", self.n * o.d));
        }
        Fraction::product(self.n, self.d, o.d, o.n)
    }

    /// `checked` of config/setpoint-rate.ts 44-49 over the products of whole, positive factors (setpoint-rate.ts's
    /// callers check them, as `exactPeriod` does): the reduced ratio where both members fit safe integers, else None
    /// (TypeScript throws its caller's message there). Exact throughout, as the BigInt products are.
    pub fn checked(numerators: &[f64], denominators: &[f64]) -> Option<Fraction> {
        let product = |factors: &[f64]| factors.iter().fold(BigUint::from(1u8), |p, &f| p * big(f));
        let (n, d) = (product(numerators), product(denominators));
        if d == BigUint::ZERO {
            return None;
        }
        let (_, n, d) = members(&Exact::new(n, d)).ok()?;
        (safe(&n) && safe(&d)).then(|| Fraction { n: n.to_f64().expect("a safe numerator"), d: d.to_f64().expect("a safe denominator") })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gcd_of_doubles_is_never_negative() {
        for (a, b, divisor) in [
            (12.0, 18.0, 6.0),
            (-6.0, 4.0, 2.0),
            (6.0, -4.0, 2.0),
            (-6.0, -4.0, 2.0),
            (1.5, 1.0, 0.5),
            (-1.5, 1.0, 0.5),
        ] {
            assert_eq!(gcd(a, b), divisor, "{a}, {b}");
        }
        for (a, b, divisor) in [
            (0.0, 5.0, 5.0),
            (5.0, 0.0, 5.0),
            (-5.0, 0.0, 5.0),
            (0.0, -5.0, 5.0),
            (-0.0, 0.0, 0.0),
        ] {
            assert_eq!(gcd(a, b).to_bits(), f64::to_bits(divisor), "{a}, {b}");
        }
        // 3 * 2^53 and 2^54: past the safe integers
        assert_eq!(
            gcd(27021597764222976.0, 18014398509481984.0),
            9007199254740992.0
        );
    }

    #[test]
    fn a_lane_rate_is_the_simplest_fraction_it_stands_for() {
        for (rate, n, d) in [
            (10.0 / 3.0, 10.0, 3.0),
            (10.0 / 3.0 / 2.0 / 7.0, 5.0, 21.0),
            (40.0, 40.0, 1.0),
            (7.25, 29.0, 4.0),
            (0.123457, 123457.0, 1000000.0),
            (0.12345678, 6172839.0, 50000000.0),
        ] {
            assert_eq!(Fraction::of_lane_rate(rate), Ok(Fraction { n, d }), "{rate}");
        }
    }

    #[test]
    fn the_lcm_of_doubles() {
        for (a, b, multiple) in [
            (1.0, 7.0, 7.0),
            (4.0, 6.0, 12.0),
            (0.0, 6.0, 0.0),
            (1.5, 1.0, 3.0),
            (9007199254740991.0, 9007199254740991.0, 9007199254740991.0),
        ] {
            assert_eq!(lcm(a, b), multiple, "{a}, {b}");
        }
    }

    #[test]
    fn the_gcd_of_ticks_keeps_the_sign_of_the_remainder() {
        for (a, b, divisor) in [
            (64, 24, 8),
            (0, 5, 5),
            (5, 0, 5),
            (0, 0, 0),
            (-6, 4, -2),
            (6, -4, 2),
        ] {
            assert_eq!(gcd_ticks(a, b), divisor, "{a}, {b}");
        }
    }

    /// Vectors of the TypeScript's Fraction (data-types/fraction.ts), each line a parse or an operation and its result,
    /// every number by bit pattern; and how many take the exact path, reach the rounding, and hold a member or product
    /// past 64 bits. The vectors are not in the repository: the test reads the `.jsonl` files that
    /// CLOCK_GENERATOR_CORE_FRACTION_VECTORS lists (separated as PATH is) and checks nothing when it is unset.
    #[test]
    fn ts_fraction_vectors() {
        let Some(files) = std::env::var_os("CLOCK_GENERATOR_CORE_FRACTION_VECTORS") else {
            println!("ts_fraction_vectors: not checked: CLOCK_GENERATOR_CORE_FRACTION_VECTORS is unset");
            return;
        };
        let text: String = std::env::split_paths(&files)
            .map(|file| std::fs::read_to_string(&file).unwrap_or_else(|e| panic!("{}: {e}", file.display())))
            .collect::<Vec<_>>()
            .join("\n");
        let hex = |v: &serde_json::Value| f64::from_bits(u64::from_str_radix(v.as_str().unwrap().trim_start_matches("0x"), 16).unwrap());
        let (mut parses, mut ops) = (0, 0);
        let (mut exact_path, mut rounded, mut past_64) = (0, 0, 0);
        for line in text.lines().filter(|l| !l.is_empty()) {
            let v: serde_json::Value = serde_json::from_str(line).unwrap();
            if let Some(x) = v.get("parse") {
                let ours = Fraction::parse(hex(x));
                match v.get("refused") {
                    Some(_) => assert!(ours.is_err(), "{line}"),
                    None => {
                        let f = ours.unwrap();
                        assert_eq!((f.n.to_bits(), f.d.to_bits()), (hex(&v["n"]).to_bits(), hex(&v["d"]).to_bits()), "{line}");
                    }
                }
                parses += 1;
                continue;
            }
            let a = Fraction { n: hex(&v["a"][0]), d: hex(&v["a"][1]) };
            let b = Fraction { n: hex(&v["b"][0]), d: hex(&v["b"][1]) };
            let op = v["op"].as_str().unwrap();
            let r = match op {
                "add" => a.add(&b),
                "subtract" => a.sub(&b),
                "multiply" => a.mul(&b),
                "divide" => a.div(&b),
                other => panic!("{other}"),
            }
            .unwrap_or_else(|why| panic!("{why}: {line}"));
            assert_eq!((r.n.to_bits(), r.d.to_bits()), (hex(&v["n"]).to_bits(), hex(&v["d"]).to_bits()), "{line}");
            ops += 1;
            // the path, as the TypeScript takes it: the BigInt members and products, and the reduced result
            let (bn, bd) = if op == "divide" { (b.d, b.n) } else { (b.n, b.d) };
            let (p, q) = if op == "add" || op == "subtract" { (a.n * b.d, b.n * a.d) } else { (a.n * bn, a.d * bd) };
            let joined = if op == "add" { p + q } else { p - q };
            let fast = if op == "add" || op == "subtract" {
                [p, q, joined, a.d * b.d].iter().all(|&x| is_safe_integer(x))
            } else {
                is_safe_integer(p) && is_safe_integer(q)
            };
            if fast {
                continue;
            }
            exact_path += 1;
            let products = if op == "add" || op == "subtract" {
                let (p, q) = (big(a.n) * big(b.d), big(b.n) * big(a.d));
                vec![p.clone() + q.clone(), if p >= q { p - q } else { q - p }, big(a.d) * big(b.d)]
            } else {
                vec![big(a.n) * big(bn), big(a.d) * big(bd)]
            };
            let operands = [a.n, a.d, b.n, b.d].map(big);
            if products.iter().chain(&operands).any(|x| x.bits() > 64) {
                past_64 += 1;
            }
            let reduced = if op == "add" {
                exact(a.n, a.d) + exact(b.n, b.d)
            } else if op == "subtract" {
                exact(a.n, a.d) - exact(b.n, b.d)
            } else {
                exact(a.n, a.d) * exact(bn, bd)
            };
            let (_, n, d) = members(&reduced).unwrap();
            if !(safe(&n) && safe(&d)) {
                rounded += 1;
            }
        }
        println!("{parses} parses, {ops} operations equal; exact path {exact_path}, rounded {rounded}, past 64 bits {past_64}");
        assert!(parses > 10 && ops > 500, "{parses} parses, {ops} operations");
    }
}
