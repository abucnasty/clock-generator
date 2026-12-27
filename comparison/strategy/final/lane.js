const GAP = 64;
class Lane {
    constructor({ speed, stack, supply, drain, tiles, cuts }) {
        Object.assign(this, { speed, stack, supply, drain, end: Math.round(tiles * 256), closed: false, bank: stack, out: stack, now: 0 });
        this.x = []; this.q = []; for (let p = this.end; p >= 0; p -= GAP) { this.x.push(p); this.q.push(stack); }
        this.full = this.x.length;
        this.cuts = cuts && !drain ? cuts.map(c => Math.round(c * 256)) : null; if (this.cuts) { this.active = this.cuts.map((_, i) => this.cuts.length - i).concat(0); this.taken = []; this.put = []; }
    }
    line(x) { let l = 0; while (l < this.cuts.length && this.cuts[l] < x) l++; return l; }
    on(l) { if (l >= 0 && !this.active.includes(l)) this.active.push(l); }
    step() {
        if (this.cuts) return this.lines();
        const { x, speed } = this;
        if (this.drain) { this.out = Math.min(this.out + this.drain, this.stack); while (x.length && x[0] >= this.end && this.out > 0) { this.out -= this.q[0]; x.shift(); this.q.shift(); } }
        let lim = this.end; for (let i = 0; i < x.length; i++) { const a = x[i], b = Math.min(a + speed, lim); if (b > a) x[i] = b; lim = x[i] - GAP; }
        if (!this.closed) this.enter();
    }
    enter() {
        this.bank = Math.min(this.bank + this.supply, this.stack); const n = this.x.length, tail = n ? this.x[n - 1] : Infinity;
        if (this.bank >= this.stack - 1e-9 && tail >= GAP) { const p = n ? Math.min(tail - GAP, this.speed) : 0; this.x.push(p); this.q.push(this.stack); this.bank -= this.stack; if (this.cuts) this.put.push(p); }
    }
    lines() {
        this.taken.sort((a, b) => b - a); for (const p of this.taken) { const l = this.line(p); this.on(l); this.on(l - 1); } this.taken = [];
        for (const p of this.put) this.on(this.line(p)); this.put = [];
        const done = new Set(), came = new Map(), { x, speed } = this, N = this.cuts.length + 1;
        const update = l => { done.add(l); if (l + 1 < N && !done.has(l + 1) && this.active.includes(l + 1)) update(l + 1);
            const own = []; for (let i = 0; i < x.length; i++) if (this.line(x[i]) === l) own.push(i); own.length -= came.get(l) ?? 0;
            const first = own[0] ?? 0, cut = this.cuts[l] ?? Infinity; let lim = own.length && first > 0 ? x[first - 1] - GAP : this.end, moved = false; const gone = [];
            for (const i of own) { const a = x[i], b = Math.min(a + speed, lim); if (b > a) { x[i] = b; moved = true; if (b > cut) gone.push(i); } lim = x[i] - GAP; }
            for (const i of gone) { const to = this.line(x[i]); came.set(to, (came.get(to) ?? 0) + 1); this.on(to); }
            if (moved || came.get(l) > 0) this.on(l - 1); else this.active = this.active.filter(y => y !== l); };
        for (;;) { const l = this.active.find(y => !done.has(y)); if (l === undefined) break; update(l); }
        if (!this.closed) this.enter();
    }
    to(t) { while (this.now < t) { this.now++; this.step(); } }
    at(edge, length) { const { x } = this; let lo = 0, hi = x.length; const low = edge - length; while (lo < hi) { const m = (lo + hi) >> 1; if (x[m] > low) lo = m + 1; else hi = m; } return lo === 0 || x[lo - 1] > edge ? -1 : lo - 1; }
    take(i, n) { const got = Math.min(this.q[i], n); if (this.cuts && got > 0) this.taken.push(this.x[i]); this.q[i] -= got; if (this.q[i] <= 0) { this.x.splice(i, 1); this.q.splice(i, 1); } return got; }
    key() { return this.closed + "," + this.bank.toFixed(4) + "," + this.out.toFixed(4) + "," + this.x.join(".") + "/" + this.q.join(".") + (this.cuts ? "/" + this.active.join(".") + "/" + this.taken.join(".") + "/" + this.put.join(".") : ""); }
}
module.exports = { Lane, GAP };
