#!/usr/bin/env python3
"""The control of a blast's run folder, and the comparison of two of them. Used by blast.sh.

usage:
  cache.py complete <jobs-dir> [<_jobs.json>]   per the job list: done, config errors, missing; exit 1 if any missing
  cache.py claims <out>                         every listed job claimed and written once: a claim (.claims/<job>) and a job file for
                                                each, no claim without its job file, no temporary job file left, and no job twice in the
                                                run's claim ledger (.logs/claims.log, a line `<job> <pid>` a claim); exit 1 otherwise
  cache.py seconds <out> <file>                 writes into <file> (a JSON object of seconds by job, kept for the jobs not in this
                                                run) the seconds of each job the run claimed (the ledger) and generated without an error;
                                                writes nothing when the run generated no job
  cache.py missing <out> <_jobs.json>           how many listed jobs have no result in <out>
  cache.py same <a> <b>                         every job the same in two jobs folders, but its seconds and the seconds of its checks;
                                                exit 1 if any differs or is in one only, or a side has no jobs
  cache.py lock <out> <pid>                     takes <out>/.lock for <pid> (blast.sh's generation of <out>): made by mkdir(2), one taker
                                                wins; a lock whose process is gone (or that names none) is taken over. Exit 1, naming the
                                                holder, when a live process holds it
"""
import fcntl, glob, json, os, shutil, sys


def load_list(f):
    return json.load(open(f))


def job_files(d):
    return {os.path.basename(f)[:-5]: f for f in glob.glob(os.path.join(d, '*.json')) if not os.path.basename(f).startswith('_')}


def complete(d, list_file=None):
    lst = load_list(list_file or os.path.join(d, '_jobs.json'))
    files = job_files(d)
    keys = [j['key'] for j in lst['jobs']]
    missing = [k for k in keys if k not in files]
    errors = [k for k in keys if k in files and 'error' in json.load(open(files[k]))]
    # a refusal check that did not fail with its expected error (a job with refused false)
    refusals_failed = [k for k in keys if k in files and json.load(open(files[k])).get('refused') is False]
    extra = sorted(set(files) - set(keys))
    seconds = sum(json.load(open(files[k])).get('seconds', 0) for k in keys if k in files)
    return {'listed': len(keys), 'done': len(keys) - len(missing), 'missing': missing, 'errors': errors,
            'refusals_failed': refusals_failed, 'extra': extra,
            'seconds': round(seconds, 1), 'jobs_sha256': lst['jobs_sha256']}


def ledger(d):
    """The claims of the run in <d> (blast.blastrun.ts appends `<job> <pid>` a claim; blast.sh empties it when a run starts), in order"""
    f = os.path.join(d, '.logs', 'claims.log')
    if not os.path.exists(f):
        return []
    return [tuple(line.split()) for line in open(f).read().splitlines() if line.strip()]


def claims(d):
    """Whether every listed job of <d> was claimed and written once (see the usage)"""
    keys = [j['key'] for j in load_list(os.path.join(d, '_jobs.json'))['jobs']]
    files = job_files(d)
    cdir = os.path.join(d, '.claims')
    claimed = {n for n in os.listdir(cdir) if os.path.isdir(os.path.join(cdir, n))} if os.path.isdir(cdir) else set()
    lines = ledger(d)
    count = {}
    for line in lines:
        count[line[0]] = count.get(line[0], 0) + 1
    pids = {}
    for line in lines:
        if len(line) > 1:
            pids[line[1]] = pids.get(line[1], 0) + 1
    temporary = sorted(os.path.basename(f) for f in glob.glob(os.path.join(d, '.*.json.*.tmp')))
    return {
        'listed': len(keys), 'claimed': len([k for k in keys if k in claimed]), 'files': len([k for k in keys if k in files]),
        'in_run': len(count), 'processes': len(pids), 'processes_with_more': sorted(p for p, n in pids.items() if n > 1),
        'twice': sorted(k for k, n in count.items() if n > 1),
        'unclaimed': [k for k in keys if k not in claimed],
        'claim_without_file': sorted(k for k in claimed if k not in files),
        'in_run_without_file': sorted(k for k in count if k not in files),
        'temporary': temporary,
    }


def alive(pid):
    """Whether the process pid is running (a process of another user counts as running)"""
    try:
        os.kill(int(pid), 0)
    except (ValueError, ProcessLookupError):
        return False
    except PermissionError:
        return True
    return int(pid) > 0


def take_lock(out, pid):
    """Takes <out>/.lock for pid; returns (taken, what to say). The lock is a folder made by the mkdir system call, which only one
    taker can make (a mkdir program may check first and make after, and so report a lost claim as won: the CI image's did, on
    the claims of #943). The takers of one folder take turns (flock(2) of <out>/.lock.turn, freed by the system when a taker ends)
    from the check to the written pid, so that no taker reads a lock another is still making as stale, and of several takers of
    a stale lock one takes it over."""
    lock = os.path.join(out, '.lock')
    with open(os.path.join(out, '.lock.turn'), 'a') as turn:
        fcntl.flock(turn, fcntl.LOCK_EX)
        said = ''
        try:
            os.mkdir(lock)
        except FileExistsError:
            try:
                holder = open(os.path.join(lock, 'pid')).read().strip()
            except (FileNotFoundError, NotADirectoryError):
                holder = ''
            if holder and alive(holder):
                return False, f'{out} is being generated by process {holder}'
            said = f'taking over the stale lock of {out} (process {holder or "?"} is gone)'
            shutil.rmtree(lock, ignore_errors=True)
            try:
                os.mkdir(lock)
            except FileExistsError:
                return False, f'{out} is being generated by another process (its lock came back while the stale one was removed)'
        with open(os.path.join(lock, 'pid'), 'w') as f:
            f.write(f'{pid}\n')
        return True, said


def same(a, b):
    a, b = dict(json.load(open(a))), dict(json.load(open(b)))
    # the seconds, the property module's verdicts (their own seconds, and a module that changed with the engine unchanged) and
    # the seconds the per-job checks took are not results: the rest of `checks` (module hash, what ran, failures) is
    for body in (a, b):
        body.pop('seconds', None); body.pop('properties', None)
        if isinstance(body.get('checks'), dict):
            body['checks'] = {k: v for k, v in body['checks'].items() if k != 'seconds'}
    return a == b


def main(argv):
    cmd = argv[0]
    if cmd == 'complete':
        c = complete(argv[1], argv[2] if len(argv) > 2 else None)
        print(f"jobs {c['done']} of {c['listed']} done ({c['seconds']} s of generation); config errors {len(c['errors'])}"
              f"{' ' + ', '.join(c['errors']) if c['errors'] else ''}"
              f"{'; REFUSAL CHECKS NOT AS EXPECTED: ' + ', '.join(c['refusals_failed']) if c['refusals_failed'] else ''}"
              f"; missing {len(c['missing'])}"
              f"{' ' + ', '.join(c['missing'][:10]) if c['missing'] else ''}"
              f"{'; not in the job list: ' + ', '.join(c['extra']) if c['extra'] else ''}")
        if not c['listed']:
            print('the job list is empty: BLAST_ONLY, BLAST_GROUPS or BLAST_SKIP leave no job', file=sys.stderr)
        sys.exit(1 if c['missing'] or not c['listed'] else 0)
    if cmd == 'lock':
        taken, said = take_lock(argv[1], argv[2])
        if said:
            print(f'blast.sh: {said}', file=sys.stderr)
        sys.exit(0 if taken else 1)
    if cmd == 'claims':
        c = claims(argv[1])
        problems = [(name, c[name]) for name in ('twice', 'unclaimed', 'claim_without_file', 'in_run_without_file', 'temporary') if c[name]]
        print(f"claims: {c['claimed']} of {c['listed']} listed jobs claimed, {c['files']} written; {c['in_run']} claimed in this run by "
              f"{c['processes']} processes" + (f" ({len(c['processes_with_more'])} with more than one job)" if c['processes_with_more'] else '')
              + ''.join(f"; {name.replace('_', ' ').upper()}: {', '.join(keys[:10])}" for name, keys in problems))
        sys.exit(1 if problems else 0)
    if cmd == 'seconds':
        d, f = argv[1], argv[2]
        files = job_files(d)
        measured = {}
        for line in ledger(d):
            if line[0] in files:
                body = json.load(open(files[line[0]]))
                if 'error' not in body and isinstance(body.get('seconds'), (int, float)):
                    measured[line[0]] = body['seconds']
        if not measured:
            print(f"no job generated in this run: the order file {f} is left as it is")
            sys.exit(0)
        try:
            kept = json.load(open(f))
            kept = kept if isinstance(kept, dict) else {}
        except (OSError, ValueError):
            kept = {}
        os.makedirs(os.path.dirname(os.path.abspath(f)), exist_ok=True)
        tmp = f'{f}.{os.getpid()}.tmp'
        with open(tmp, 'w') as out:
            json.dump(dict(sorted({**kept, **measured}.items())), out, indent=1)
        os.replace(tmp, f)
        print(f"the order of the next blast in this mode: the seconds of {len(measured)} jobs written to {f}")
        sys.exit(0)
    if cmd == 'same':
        a, b = argv[1:3]
        fa, fb = job_files(a), job_files(b)
        empty = [f"{name} ({x})" for name, x, f in (('first', a, fa), ('second', b, fb)) if not f]
        if empty:
            sys.exit(f"cache.py: no jobs in the {' or the '.join(empty)}: not a folder of job files")
        both = sorted(set(fa) & set(fb))
        diff = [k for k in both if not same(fa[k], fb[k])]
        only_a, only_b = sorted(set(fa) - set(fb)), sorted(set(fb) - set(fa))
        print(f"{len(both)} jobs in both; {len(both) - len(diff)} the same"
              + (f"; DIFFERENT: {', '.join(diff)}" if diff else '')
              + (f"; only in the first: {', '.join(only_a)}" if only_a else '') + (f"; only in the second: {', '.join(only_b)}" if only_b else ''))
        sys.exit(1 if diff or only_a or only_b else 0)
    if cmd == 'missing':
        lst = load_list(argv[2])
        print(sum(1 for j in lst['jobs'] if not os.path.exists(os.path.join(argv[1], j['key'] + '.json'))))
        sys.exit(0)
    sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
