#!/usr/bin/env python3
"""The blast cache (<main checkout>/clock-generator/.scratch/blast-cache/ by default, BLAST_CACHE): one entry per key,
<engine12>-<jobs12>/ with jobs/<job>.json, MANIFEST.json and functions/ (the functions each job ran: _table.json.gz, the
engine's units and their hashes, and <job>.json.gz, a job's footprint in it; see functions.js), and index.tsv (one line per
entry). Used by blast.sh.

usage:
  cache.py complete <jobs-dir> [<_jobs.json>]   per the job list: done, config errors, missing; exit 1 if any missing
  cache.py claims <out>                         every listed job claimed and written once: a claim (.claims/<job>) and a job file for
                                                each, no claim without its job file, no temporary job file left, and no job twice in the
                                                run's claim ledger (.logs/claims.log, a line `<job> <pid>` a claim); exit 1 otherwise
  cache.py seconds <out> <file>                 writes into <file> (a JSON object of seconds by job, kept for the jobs not in this
                                                run) the seconds of each job the run claimed (the ledger) and generated without an error;
                                                writes nothing when the run generated no job
  cache.py lookup <cache> <key>                 exit 0 and print the entry's jobs folder if it is complete
  cache.py store <cache> <key> <jobs-dir> <_jobs.json> <engine.json> <source-json>
                                                copies the listed jobs (only those: a job not in the list, Thaeln's
                                                the utility science 480 build say, is left out and named) into a new entry; refuses if any is
                                                missing. If the entry exists, compares instead: every job the same
                                                (but its seconds and the seconds of its checks) or the differences
  cache.py list <cache>
  cache.py missing <out> <_jobs.json>           how many listed jobs have no result in <out>
  cache.py seed <out> <base jobs dir> <base functions dir> <_jobs.json> [--dry]
                                                per <out>/.plan.json (functions.js plan): copies the carried jobs'
                                                results into <out>, marks them claimed, writes .seed.json; says why
                                                the others rerun. --dry only says
  cache.py same <a> <b>                         every job the same in two jobs folders (or entries' jobs/), but its seconds and the seconds of its checks;
                                                exit 1 if any differs or is in one only, or a side has no jobs
  cache.py bases <cache> <engine.json> <_jobs.json> <tool> <worktree>
                                                the entries a new engine can carry jobs forward from, nearest in git
                                                first, one JSON object per line: same game data (resources/ without the sample configs), package-lock and tsconfig,
                                                same keyed environment variables and core (key.py), same job format, footprints recorded by this tool version
  cache.py lock <out> <pid>                     takes <out>/.lock for <pid> (blast.sh's generation of <out>): made by mkdir(2), one taker
                                                wins; a lock whose process is gone (or that names none) is taken over. Exit 1, naming the
                                                holder, when a live process holds it
"""
import datetime, fcntl, glob, gzip, json, os, shutil, subprocess, sys

sys.dont_write_bytecode = True  # no __pycache__ beside the scripts for the import below
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import key as keymod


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


def copy_functions(src_jobs_dir, tmp, lst):
    """The footprints of the listed jobs and the table they index, if the run made them; returns the manifest's part"""
    src = os.path.join(src_jobs_dir, 'functions')
    table = os.path.join(src, '_table.json.gz')
    if not os.path.exists(table):
        return None
    os.makedirs(os.path.join(tmp, 'functions'))
    shutil.copy2(table, os.path.join(tmp, 'functions', '_table.json.gz'))
    n = 0
    for j in lst['jobs']:
        f = os.path.join(src, j['key'] + '.json.gz')
        if os.path.exists(f):
            shutil.copy2(f, os.path.join(tmp, 'functions', j['key'] + '.json.gz'))
            n += 1
    t = json.load(gzip.open(table))
    return {'format': t['format'], 'tool': t.get('tool'), 'jobs': n, 'units': len(t['units'])}


def write_entry(tmp, entry, cache, key, lst, list_file, files, engine, source, c, src_jobs_dir):
    os.makedirs(os.path.join(tmp, 'jobs'))
    for j in lst['jobs']:
        shutil.copy2(files[j['key']], os.path.join(tmp, 'jobs', j['key'] + '.json'))
    shutil.copy2(list_file, os.path.join(tmp, 'jobs', '_jobs.json'))
    man = {
        'key': key, 'created': datetime.datetime.now().isoformat(timespec='seconds'), 'source': source,
        'engine': engine,
        'jobs': {'format': lst['format'], 'groups': lst['groups'], 'skip': lst['skip'], 'count': lst['count'],
                 'jobs_sha256': lst['jobs_sha256'], 'list': lst['jobs']},
        'config_errors': c['errors'], 'refusals_failed': c['refusals_failed'], 'left_out': c['extra'],
        'generation_seconds': c['seconds'],
        'functions': copy_functions(src_jobs_dir, tmp, lst),
    }
    json.dump(man, open(os.path.join(tmp, 'MANIFEST.json'), 'w'), indent=1)
    os.rename(tmp, entry)
    with open(os.path.join(cache, 'index.tsv'), 'a') as f:
        f.write('\t'.join([key, man['created'], engine['rev'][:8], str(lst['count']), source.get('kind', ''), source.get('note', '')]) + '\n')


def distance(worktree, a, b):
    """Commits between two revisions of the worktree's repository, either way; a huge number if one is unknown"""
    try:
        counts = [int(subprocess.run(['git', '-C', worktree, 'rev-list', '--count', r], capture_output=True, text=True, check=True).stdout)
                  for r in (f'{a}..{b}', f'{b}..{a}')]
        return sum(counts)
    except (subprocess.CalledProcessError, ValueError):
        return 10 ** 9


def main(argv):
    cmd = argv[0]
    if cmd == 'complete':
        c = complete(argv[1], argv[2] if len(argv) > 2 else None)
        print(f"jobs {c['done']} of {c['listed']} done ({c['seconds']} s of generation); config errors {len(c['errors'])}"
              f"{' ' + ', '.join(c['errors']) if c['errors'] else ''}"
              f"{'; REFUSAL CHECKS NOT AS EXPECTED: ' + ', '.join(c['refusals_failed']) if c['refusals_failed'] else ''}"
              f"; missing {len(c['missing'])}"
              f"{' ' + ', '.join(c['missing'][:10]) if c['missing'] else ''}"
              f"{'; not in the job list (left out of the cache): ' + ', '.join(c['extra']) if c['extra'] else ''}")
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
    if cmd == 'lookup':
        entry = os.path.join(argv[1], argv[2])
        m = os.path.join(entry, 'MANIFEST.json')
        if not os.path.exists(m):
            sys.exit(1)
        man = json.load(open(m))
        files = job_files(os.path.join(entry, 'jobs'))
        if any(j['key'] not in files for j in man['jobs']['list']):
            print(f'cache entry {entry} is incomplete', file=sys.stderr)
            sys.exit(2)
        print(os.path.join(entry, 'jobs'))
        sys.exit(0)
    if cmd == 'store':
        cache, key, d, list_file, engine_file, source = argv[1:7]
        lst = load_list(list_file)
        c = complete(d, list_file)
        if c['missing']:
            sys.exit(f"cache.py: not storing {d}: {len(c['missing'])} listed jobs missing ({', '.join(c['missing'][:5])})")
        files = job_files(d)
        entry = os.path.join(cache, key)
        if os.path.exists(os.path.join(entry, 'MANIFEST.json')):
            cached = job_files(os.path.join(entry, 'jobs'))
            diff = [j['key'] for j in lst['jobs'] if not same(files[j['key']], cached[j['key']])]
            print(f"cache entry {key} exists; {len(lst['jobs']) - len(diff)} of {len(lst['jobs'])} jobs the same"
                  + (f"; DIFFERENT: {', '.join(diff)}" if diff else ''))
            sys.exit(3 if diff else 0)
        source = json.loads(source)
        engine = json.load(open(engine_file))
        engine.pop('dirty', None)
        os.makedirs(cache, exist_ok=True)
        tmp = os.path.join(cache, f'.{key}.{os.getpid()}.tmp')
        try:
            write_entry(tmp, entry, cache, key, lst, list_file, files, engine, source, c, d)
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
        recorded = json.load(open(os.path.join(entry, 'MANIFEST.json')))['functions']
        print(f"stored {len(lst['jobs'])} jobs as {entry}" + (f"; left out: {', '.join(c['extra'])}" if c['extra'] else '')
              + (f"; functions recorded for {recorded['jobs']}" if recorded else '; no functions recorded'))
        sys.exit(0)
    if cmd == 'same':
        a, b = (os.path.join(x, 'jobs') if os.path.isdir(os.path.join(x, 'jobs')) else x for x in argv[1:3])
        fa, fb = job_files(a), job_files(b)
        empty = [f"{name} ({x})" for name, x, f in (('first', a, fa), ('second', b, fb)) if not f]
        if empty:
            sys.exit(f"cache.py: no jobs in the {' or the '.join(empty)}: not a folder of job files or a cache entry")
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
    if cmd == 'seed':
        out, bjobs, fdir, jobs = argv[1:5]
        dry = '--dry' in argv
        plan = json.load(open(os.path.join(out, '.plan.json')))
        if not dry:
            for key in plan['carry']:
                shutil.copy2(os.path.join(bjobs, key + '.json'), os.path.join(out, key + '.json'))
                os.makedirs(os.path.join(out, '.claims', key), exist_ok=True)
            json.dump({'base': os.path.basename(os.path.dirname(bjobs)), 'base_functions': fdir,
                       'carried': plan['carry'], 'rerun': plan['rerun']}, open(os.path.join(out, '.seed.json'), 'w'), indent=1)
        why = {}
        for r in plan['rerun']:
            why[r['why']] = why.get(r['why'], 0) + 1
        print(f"   {len(plan['carry'])} jobs carried forward, {len(plan['rerun'])} rerun"
              f" ({len(plan['changed_units'])} units and {len(plan['changed_files'])} top levels differ)")
        for w, n in sorted(why.items(), key=lambda x: -x[1])[:8]:
            print(f"   rerun {n:3d}  {w}")
        sys.exit(0)
    if cmd == 'seednote':
        f = os.path.join(argv[1], '.seed.json')
        if os.path.exists(f):
            seed = json.load(open(f))
            print(f"{len(seed['carried'])} jobs carried from {seed['base']}, {len(seed['rerun'])} rerun")
        sys.exit(0)
    if cmd == 'bases':
        cache, engine_file, list_file, tool, worktree = argv[1:6]
        engine, lst = json.load(open(engine_file)), json.load(open(list_file))
        found = []
        for m in glob.glob(os.path.join(cache, '*', 'MANIFEST.json')):
            man = json.load(open(m))
            fn = man.get('functions')
            e = man['engine']
            if not fn or fn.get('tool') != tool or man['jobs']['format'] != lst['format']:
                continue
            # the game data, not the sample configs (a job's own config hash covers those); entries from before the field have it from their commit
            data = e.get('resources_data') or keymod.data_key_or_none(worktree, e['rev'])
            if data != engine.get('resources_data') or any(e.get(k) != engine.get(k) for k in ('lock', 'tsconfig')):
                continue
            # the environment variables of the key: results under one setting are never carried into a run under another
            # (an entry from before the field was made with none)
            if (e.get('env') or {}) != (engine.get('env') or {}):
                continue
            # the core's sources and add-on (core mode): the footprints are the TypeScript build's and see no change of the core, so a
            # core-mode run carries only from an entry of the same core (a TypeScript entry, and one from before the field, has none)
            if e.get('core') != engine.get('core'):
                continue
            found.append({'key': man['key'], 'rev': e['rev'], 'functions': os.path.join(os.path.dirname(m), 'functions'),
                          'jobs': os.path.join(os.path.dirname(m), 'jobs'), 'distance': distance(worktree, e['rev'], engine['rev'])})
        for f in sorted(found, key=lambda f: (f['distance'], f['key']))[:5]:
            print(json.dumps(f))
        sys.exit(0)
    if cmd == 'list':
        idx = os.path.join(argv[1], 'index.tsv')
        print('key\tcreated\tcommit\tjobs\tsource\tnote')
        if os.path.exists(idx):
            print(open(idx).read(), end='')
        sys.exit(0)
    sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
