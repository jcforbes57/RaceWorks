#!/usr/bin/env python3
"""Mutation runner for a branch: does a test fail when a line the branch changed is broken?

Dev machine only. Never deployed: .cpanel.yml copies no tests/ folder.

    python3 tests/mutate.py                    mutants on lines changed since origin/main, run
    python3 tests/mutate.py --base fork/main   another base
    python3 tests/mutate.py --list             print the mutants, run nothing
    python3 tests/mutate.py --file public/js/strategy-engine.js --all-lines
                                               every line of one file, not only the changed ones
    python3 tests/mutate.py --jobs 8 --out mutants.tsv

What it does:
- Reads `git diff <base>` (the working tree included) and keeps the changed lines of public/js/**.js and src/**.php.
- Makes mutants on those lines: flip < <= > >=, === !== (== != in PHP), && ||; +1/-1; Math.ceil/floor/round
  (ceil/floor/round in PHP); drop a one-line `if (...) return ...;`; numeric constants x2 and /2.
  Text in strings and comments is left alone.
- Applies each mutant alone to a copy of the tree and runs the tests for that file:
  - JS: `node tests/run.js --only <module>` in parallel, one copy per job.
  - PHP: the command in RW_MUTATE_PHP (default `php tests/run.php`), one at a time.
    For the shared test database run it under the lock, for example
    RW_MUTATE_PHP='flock /tmp/claude-1000/rw-testdb.lock docker run --rm --network rw-net -v {copy}:/app -w /app
    -e RW_TEST_DB_HOST=172.18.0.3 -e RW_TEST_DB_USER=root -e RW_TEST_DB_PASS= rw-php php tests/run.php'
    ({copy} is replaced by the copy's path).
- KILLED: the tests failed (the FAIL lines are recorded). SURVIVED: they passed. NO-TESTS: no test loads the file.
  A survivor is a missing test, or an equivalent mutant (say which in the PR body).
"""
import argparse
import concurrent.futures as cf
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def ts():
    return time.strftime('%Y-%m-%dT%H:%M:%S')


def log(msg):
    print(f'{ts()} {msg}', flush=True)


def git(*args, cwd=ROOT):
    return subprocess.run(['git', *args], cwd=cwd, capture_output=True, text=True, check=True).stdout


def is_target(path):
    return (path.startswith('public/js/') and path.endswith('.js')) or (path.startswith('src/') and path.endswith('.php'))


def changed_lines(base, cwd=ROOT):
    """{path: set(line numbers)} of lines added or changed since base, working tree included."""
    out = git('diff', '-U0', '--no-color', base, '--', 'public/js', 'src', cwd=cwd)
    lines, path = {}, None
    for l in out.splitlines():
        if l.startswith('+++ '):
            path = l[6:] if l.startswith('+++ b/') else None
        elif l.startswith('@@') and path and is_target(path):
            m = re.match(r'@@ -\S+ \+(\d+)(?:,(\d+))? @@', l)
            start, n = int(m.group(1)), int(m.group(2) if m.group(2) is not None else 1)
            lines.setdefault(path, set()).update(range(start, start + n))
    return lines


def code_mask(line, php):
    """The line with string contents and comments blanked, so mutants only touch code."""
    out, i, q = [], 0, None
    while i < len(line):
        c = line[i]
        if q:
            if c == '\\':
                out.append('  ')
                i += 2
                continue
            out.append(c if c == q else ' ')
            if c == q:
                q = None
        elif c in '\'"`':
            q = c
            out.append(c)
        elif line.startswith('//', i) or (php and c == '#'):
            out.append(' ' * (len(line) - i))
            break
        else:
            out.append(c)
        i += 1
    return ''.join(out)[:len(line)].ljust(len(line))


CMP_FLIP = {'<': '<=', '<=': '<', '>': '>=', '>=': '>'}
EQ_FLIP = {'===': '!==', '!==': '===', '==': '!=', '!=': '=='}
ROUND = ['ceil', 'floor', 'round']


def line_mutants(line, php):
    """[(col, old, new, desc)] for one source line."""
    s = line.strip()
    if not s or s.startswith(('//', '*', '/*', '#')):
        return []
    m = code_mask(line, php)
    found = []
    # Comparisons, but not => -> <=> << >> or a PHP/HTML tag.
    for x in re.finditer(r'(?<![=<>\-!?])(<=|>=|<|>)(?![=<>?])', m):
        op = x.group(1)
        if php and (m[x.start():].startswith('<?') or m[:x.start()].rstrip().endswith('?')):
            continue
        found.append((x.start(), op, CMP_FLIP[op], f'{op} -> {CMP_FLIP[op]}'))
    for x in re.finditer(r'(?<![=!<>])(===|!==|==|!=)(?!=)', m):
        op = x.group(1)
        if not php and op in ('==', '!='):
            continue
        found.append((x.start(), op, EQ_FLIP[op], f'{op} -> {EQ_FLIP[op]}'))
    for x in re.finditer(r'&&|\|\|', m):
        new = '||' if x.group(0) == '&&' else '&&'
        found.append((x.start(), x.group(0), new, f'{x.group(0)} -> {new}'))
    for x in re.finditer(r'([+-])(\s*)1(?![\d.eE_xX])', m):
        if m[:x.start()].rstrip().endswith(('(', ',', '=', '[', ':', '?', 'return')) and x.group(1) == '-':
            continue  # a negative literal, not a subtraction
        new = ('-' if x.group(1) == '+' else '+') + x.group(2) + '1'
        found.append((x.start(), x.group(0), new, f'{x.group(1)}1 -> {new[0]}1'))
    rnd = r'(?<![\w$>:])(ceil|floor|round)\(' if php else r'\bMath\.(ceil|floor|round)\('
    for x in re.finditer(rnd, m):
        for other in ROUND:
            if other != x.group(1):
                old = x.group(0)
                found.append((x.start(), old, old.replace(x.group(1), other), f'{x.group(1)} -> {other}'))
    for x in re.finditer(r'(?<![\w$.\'"])(\d+\.?\d*|\.\d+)(?![\w.])', m):
        num = x.group(1)
        if float(num) in (0.0, 1.0) or m[:x.start()].endswith(('[', '$')):
            continue
        for k, f in (('x2', 2), ('/2', 0.5)):
            v = float(num) * f
            new = str(int(v)) if '.' not in num else repr(v)  # an integer stays an integer: 255 /2 is 127
            found.append((x.start(), num, new, f'{num} {k} -> {new}'))
    if re.match(r'^\s*if\s*\(.*\)\s*(\{\s*)?return\b[^;]*;\s*\}?\s*$', m):
        found.append((0, line, re.match(r'^\s*', line).group(0), 'drop if (...) return'))
    return found


def mutants(lines, cwd=ROOT, all_lines_of=None):
    out = []
    targets = {all_lines_of: None} if all_lines_of else lines
    for path in sorted(targets):
        src = open(os.path.join(cwd, path), encoding='utf-8').read().split('\n')
        nums = range(1, len(src) + 1) if targets[path] is None else sorted(targets[path])
        php = path.endswith('.php')
        for n in nums:
            if n > len(src):
                continue
            for col, old, new, desc in line_mutants(src[n - 1], php):
                out.append({'id': f'{os.path.basename(path)}:{n}:{col}:{len(out)}', 'path': path, 'line': n, 'col': col,
                            'old': old, 'new': new, 'desc': desc})
    return out


def apply(src_lines, m):
    line = src_lines[m['line'] - 1]
    assert line[m['col']:m['col'] + len(m['old'])] == m['old'], m
    out = list(src_lines)
    out[m['line'] - 1] = line[:m['col']] + m['new'] + line[m['col'] + len(m['old']):]
    return out


def copy_tree(dest, cwd=ROOT):
    """The tracked and untracked (not ignored) files of the tree, as they are now, into dest."""
    files = git('ls-files', '-co', '--exclude-standard', '-z', cwd=cwd).split('\0')
    for f in files:
        if not f or not os.path.isfile(os.path.join(cwd, f)):
            continue
        os.makedirs(os.path.join(dest, os.path.dirname(f)), exist_ok=True)
        shutil.copy2(os.path.join(cwd, f), os.path.join(dest, f))


def module_of(path):
    return path[len('public/js/'):-len('.js')]


def fail_lines(out):
    return [l.strip() for l in out.splitlines() if re.match(r'^\s*(FAIL\b|not ok\b)', l)]


def run_tests(copy, m, timeout):
    """(killed, NO-TESTS?, the failing lines) for the mutant already written into copy."""
    env = dict(os.environ, RW_TEST_STRICT='1')
    if m['path'].endswith('.js'):
        cmd = ['node', 'tests/run.js', '--only', module_of(m['path'])]
        shell = False
    else:
        cmd = os.environ.get('RW_MUTATE_PHP', 'php tests/run.php').replace('{copy}', copy)
        shell = True
    try:
        p = subprocess.run(cmd, cwd=copy, shell=shell, capture_output=True, text=True, timeout=timeout, env=env)
    except subprocess.TimeoutExpired:
        return True, False, [f'timed out after {timeout} s']
    out = p.stdout + p.stderr
    if 'FAIL: no test files load' in out:
        return False, True, []
    fails = [l for l in fail_lines(out) if not l.startswith('FAIL tests/')] or fail_lines(out)
    if p.returncode != 0 and not fails:
        fails = [f'exit {p.returncode}: ' + (out.strip().splitlines() or [''])[-1][:160]]
    return p.returncode != 0, False, fails


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--base', default='origin/main')
    ap.add_argument('--repo', default=ROOT, help=argparse.SUPPRESS)
    ap.add_argument('--file', help='only this file (path from the repo root)')
    ap.add_argument('--all-lines', action='store_true', help='with --file: every line, not only the changed ones')
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--jobs', type=int, default=os.cpu_count() or 4)
    ap.add_argument('--timeout', type=int, default=600, help='seconds per mutant run')
    ap.add_argument('--out', help='append one tab-separated line per mutant')
    a = ap.parse_args(argv)
    repo = os.path.abspath(a.repo)

    if a.all_lines:
        if not a.file:
            ap.error('--all-lines needs --file')
        ms = mutants({}, repo, all_lines_of=a.file)
    else:
        lines = changed_lines(a.base, repo)
        if a.file:
            lines = {k: v for k, v in lines.items() if k == a.file}
        ms = mutants(lines, repo)
    if a.list:
        for m in ms:
            print(f"{m['id']}\t{m['desc']}\t{m['path']}:{m['line']}")
        print(f'{len(ms)} mutants')
        return 0
    if not ms:
        log('no mutants: no changed code lines in public/js or src')
        return 0

    work = tempfile.mkdtemp(prefix='rw-mutate-')
    results = []
    try:
        def run_group(ms_group, copy):
            copy_tree(copy, repo)
            for m in ms_group:
                path = os.path.join(copy, m['path'])
                orig = open(path, encoding='utf-8').read()
                open(path, 'w', encoding='utf-8').write('\n'.join(apply(orig.split('\n'), m)))
                try:
                    killed, notest, fails = run_tests(copy, m, a.timeout)
                finally:
                    open(path, 'w', encoding='utf-8').write(orig)
                v = 'NO-TESTS' if notest else 'KILLED' if killed else 'SURVIVED'
                log(f"{v:8} {m['id']} {m['desc']} :: {'; '.join(fails[:3])}")
                results.append(dict(m, verdict=v, fails=fails))

        js = [m for m in ms if m['path'].endswith('.js')]
        php = [m for m in ms if m['path'].endswith('.php')]
        n = max(1, min(a.jobs, len(js)))
        with cf.ThreadPoolExecutor(n) as ex:
            futs = [ex.submit(run_group, js[i::n], os.path.join(work, f'js{i}')) for i in range(n) if js[i::n]]
            if php:
                futs.append(ex.submit(run_group, php, os.path.join(work, 'php')))
            for f in futs:
                f.result()
    finally:
        shutil.rmtree(work, ignore_errors=True)

    if a.out:
        with open(a.out, 'a') as f:
            for r in results:
                f.write('\t'.join([r['id'], r['path'], str(r['line']), r['verdict'], r['desc'], ' || '.join(r['fails'][:6])]) + '\n')
    by = {}
    for r in results:
        by.setdefault(r['path'], []).append(r['verdict'])
    for path, vs in sorted(by.items()):
        k, s = vs.count('KILLED'), vs.count('SURVIVED')
        score = f'{100 * k // (k + s)} %' if k + s else '-'
        print(f'{path}: {k} killed, {s} survived, {vs.count("NO-TESTS")} without tests: {score}')
    for r in sorted(results, key=lambda r: (r['path'], r['line'])):
        if r['verdict'] == 'SURVIVED':
            print(f"SURVIVED {r['path']}:{r['line']} {r['desc']}")
    total_k = sum(1 for r in results if r['verdict'] == 'KILLED')
    print(f'{total_k} killed, {sum(1 for r in results if r["verdict"] == "SURVIVED")} survived of {len(results)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
