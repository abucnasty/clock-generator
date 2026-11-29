"""Read raw blast jobs, preserving file order and each job's complete fields."""
import glob, json, os


def load(d):
    if os.path.exists(os.path.join(d, 'MANIFEST.json')):
        d = os.path.join(d, 'jobs')
    out = {}
    for f in glob.glob(os.path.join(d, '*.json')):
        if os.path.basename(f).startswith('_'):
            continue
        j = json.load(open(f))
        out[f"{j['group']}:{j['name']}"] = j
    return out
