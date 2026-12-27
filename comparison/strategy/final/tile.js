function waits(at, k, T, copies, delta, slot = 2) {
    const S = Math.round(T / slot), free = new Uint8Array(S).fill(1), out = [];
    for (let j = 0; j < copies; j++) { const w = []; for (const a of at) { let s = Math.ceil(((a - j * delta) % T + T) % T / slot), got = 0, d = 0; while (got < k && d < S) { if (free[(s + d) % S]) { free[(s + d) % S] = 0; got++; } d++; } w.push(got < k ? Infinity : (d - k) * slot); } out.push(w); }
    return out;
}
module.exports = { waits };
if (require.main === module) { const show = (n, at, T, c, d) => { const w = waits(at, 4, T, c, d); console.log(n, "worst wait", Math.max(...w.flat()), "by copy", w.map(x => Math.max(...x)).join(" ")); }, even = (m, T) => Array.from({ length: m }, (_, i) => Math.round(i * T / m));
    show("LOGISTIC_240 even", [2], 88, 11, 48); show("AUTOMATION_240", [2], 72, 9, 72); show("AUTOMATION_240 648 tiled", Array.from({ length: 9 }, (_, i) => 80 * i % 648), 648, 9, 72);
    show("EM_330 even 88", even(8, 704), 704, 11, 80); show("EM_330 formula", [2, 66, 162, 258, 354, 418, 514, 610], 704, 11, 80);
    show("FLYING circuits even", even(3, 288), 288, 12, 48); show("FLYING circuits 576 tiled", [0, 96 + 8, 192 + 16, 288 + 24, 384 + 32, 480 + 40], 576, 12, 48); show("FLYING tiled by 0 8 16...", [0, 104, 208], 288, 12, 48); show("INSERTER_240 circuits", even(6, 72), 72, 3, 72); }
