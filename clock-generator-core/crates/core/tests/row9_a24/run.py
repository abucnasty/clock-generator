"""Run cargo under the project guard and bridge libtest counts to suite-count.py."""
import re
import subprocess
import sys

# suite-count.py accepts the project's Vitest summary format. Preserve the native
# log and emit equivalent counts from the one libtest integration-test binary.
result = subprocess.run(sys.argv[1:], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
print(result.stdout, end="")
summaries = re.findall(r"^test result: .*?\. (\d+) passed; (\d+) failed; (\d+) ignored;",
                       result.stdout, re.MULTILINE)
if len(summaries) == 1:
    passed, failed, ignored = map(int, summaries[0])
    print(f" Test Files  1 {'passed' if passed and not failed else 'failed'}")
    entries = [(passed, "passed"), (failed, "failed"), (ignored, "skipped")]
    print("      Tests  " + (" | ".join(f"{n} {label}" for n, label in entries if n) or "no tests"))
sys.exit(result.returncode or (len(summaries) != 1))
