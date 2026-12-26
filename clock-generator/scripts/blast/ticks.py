"""The simulated ticks of the record's jobs against those of the last release: what `record.py ticks` writes and `record.py check` shows.

The number is `loop_ledger.stepped` of each job file: the ticks of the job's generation and of the checks the job makes on its result (its
properties and its own checks), without the repeat check. It does not depend on the machine. It is no time: a tick that itself becomes slower is
not seen here, and a new check of the jobs raises the number without making Generate slower. So `check` only warns, and nothing here ends it.

ci/record-ticks.json: {"release": "0.36.0", "ticks": {job key: ticks}}, or "commit" with the full hash where it was made on no release.
"""
import glob, json, os, re

FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'ci', 'record-ticks.json')
# both limits are in percent, and a growth of exactly the limit does not warn; the second is for a build that had this many ticks at the release
TOTAL_LIMIT = 10
BUILD_LIMIT, LARGE_BUILD = 25, 5_000_000
MADE_ON = {'release': r'\d+\.\d+\.\d+', 'commit': r'[0-9a-f]{40}'}


def is_ticks(value):
    return type(value) is int and value > 0


def load_run(path):
    """{job key: simulated ticks, or None where the job file has none} of a jobs folder"""
    out = {}
    for f in sorted(glob.glob(os.path.join(path, '[!_]*.json'))):
        with open(f) as body:
            ledger = json.load(body).get('loop_ledger')
        ticks = ledger.get('stepped') if isinstance(ledger, dict) else None
        out[os.path.basename(f)[:-5]] = ticks if is_ticks(ticks) else None
    return out


def without_ticks(run):
    """why the run cannot be used, or None"""
    missing = [k for k, ticks in run.items() if ticks is None]
    return f"{len(missing)} job files have no simulated ticks ({', '.join(missing[:5])}{', ...' if len(missing) > 5 else ''})" if missing else None


def made_on(body):
    """'release 0.36.0' or 'commit 45c9fa3a4b11', or None where the fields say neither"""
    for kind, pattern in MADE_ON.items():
        if isinstance(body.get(kind), str) and re.fullmatch(pattern, body[kind]):
            return f'{kind} {body[kind][:12]}'
    return None


def load_file(path):
    """(what the file was made on, {job key: ticks}); a ValueError or an OSError says what is wrong with it"""
    with open(path) as f:
        body = json.load(f)
    ticks = body.get('ticks') if isinstance(body, dict) else None
    if not isinstance(ticks, dict) or not ticks or not all(map(is_ticks, ticks.values())) or not made_on(body):
        raise ValueError('it does not hold a release or a commit, and the ticks of each build')
    return made_on(body), ticks


def grew_over(before, after, limit):
    """in whole numbers, so that a growth of exactly the limit is not over it"""
    return after * 100 > before * (100 + limit)


def percent(before, after):
    return (after - before) / before * 100


def report(run, path, renames, left, left_text):
    """(the text for the summary, the warnings). `run`: load_run; `renames`: the rename map; `left`: the jobs the run was told to leave out"""
    try:
        base, before = load_file(path)
    except (OSError, ValueError) as e:
        return f"Simulated ticks not compared: cannot read {os.path.basename(path)}: {getattr(e, 'strerror', None) or e}", []
    mapped = set(renames) | set(renames.values())
    both = sorted((set(before) & set(run)) - mapped)
    why = without_ticks({k: run[k] for k in both}) or (None if both else f'no build is in the run and in {base}')
    lines, warnings = [], []
    if why:
        lines.append(f'Simulated ticks not compared: {why}')
    else:
        old, new = sum(before[k] for k in both), sum(run[k] for k in both)
        lines = [f"Simulated ticks of the record's jobs, with their checks: {new:,}, {percent(old, new):+.1f} % against {base} ({old:,}), on {len(both)} builds."]
        if grew_over(old, new, TOTAL_LIMIT):
            warnings.append(f"The record's jobs simulate {percent(old, new):.1f} % more ticks than in {base} (limit: {TOTAL_LIMIT} %).")
        large = sorted((k for k in both if before[k] >= LARGE_BUILD and grew_over(before[k], run[k], BUILD_LIMIT)), key=lambda k: -percent(before[k], run[k]))
        if large:
            warnings.append(f"Builds of at least {LARGE_BUILD:,} ticks that simulate over {BUILD_LIMIT} % more than in {base}: "
                            + ', '.join(f'{k} ({percent(before[k], run[k]):+.1f} %)' for k in large) + '.')
        lines += [f'Warning: {w}' for w in warnings]
        grown = sorted((k for k in both if run[k] > before[k]), key=lambda k: before[k] - run[k])[:5]
        if grown:
            # the job comes last: a line of `check` that starts with a job key is a difference or a problem
            rows = [('ticks before', 'ticks after', 'change', 'job')] + [(f'{before[k]:,}', f'{run[k]:,}', f'{percent(before[k], run[k]):+.1f} %', k) for k in grown]
            widths = [max(len(r[i]) for r in rows) for i in range(3)]
            lines.append('The builds that gained the most ticks:\n\n```\n' + '\n'.join('  '.join(r[i].rjust(widths[i]) for i in range(3)) + '  ' + r[3] for r in rows) + '\n```')
    outside = [('New', sorted(set(run) - set(before) - mapped)),
               ('Removed', sorted(set(before) - set(run) - set(left) - mapped)),
               ('Renamed', [f'{a} to {b}' for a, b in sorted(renames.items()) if {a, b} & (set(before) | set(run))]),
               ('Left out by this run', [left_text] if left else [])]
    lines += [f"{what}, not in the totals: {', '.join(names)}" for what, names in outside if names]
    return '\n\n'.join(lines), warnings


def write(run, path, kind, value):
    with open(path, 'w') as out:
        out.write(json.dumps({kind: value, 'ticks': dict(sorted(run.items()))}, indent=1) + '\n')
