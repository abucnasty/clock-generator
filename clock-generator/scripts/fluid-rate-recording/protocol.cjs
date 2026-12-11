"use strict";

const PERIOD = 7200;
const HEALTHY = 43200;
const CONTROL = 7200;
const SETUP = 120;
const TOTAL = SETUP + HEALTHY + CONTROL + 2;
const VERSION = "2.1.24";
const BUILD = 87808;
const CLOCK_HEAD = "c219784532edf1f8d778998b6621460914daff88";
const TARGET = 25;
const COUNTS = {
    made: 3000, used: 3000, draw: 3000, melter_starts: 4, melter_completions: 4,
    melter_bonus: 2, ore: 200, calcite: 4, caster_starts: 150, caster_completions: 150,
    caster_bonus: 75, plates: 450, delivered_plates: 450,
};

function phaseInBounds(value, elapsed) {
    // The game updates the phase once per tick, accumulating at most half an ulp on [0, 1] per update.
    const drift = elapsed * 2 ** -53;
    return Number.isFinite(value) && value >= -drift && value - 1 <= drift;
}

module.exports = { PERIOD, HEALTHY, CONTROL, SETUP, TOTAL, VERSION, BUILD, CLOCK_HEAD, TARGET, COUNTS, phaseInBounds };
