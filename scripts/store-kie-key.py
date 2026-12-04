#!/usr/bin/env python3
"""store-kie-key.py — put the Kie API key in the env file WITHOUT it touching argv, history or the screen.

Why a script: `export KIE_API_KEY=…` in a terminal dies with the shell (the agent's commands run in fresh
shells), a key typed into a chat is leaked, and `awk -v k=…` puts the value in a process's argv where any
local `ps` can read it. Here the value is read by getpass (no echo), kept in this one process, written to a
mode-600 file, and only its LENGTH is printed.

  python3 scripts/store-kie-key.py                 # defaults to ~/projects/Website_Builder/.env
  python3 scripts/store-kie-key.py --file /path/.env
"""
import argparse, getpass, io, os, re, sys

ap = argparse.ArgumentParser(description=__doc__)
ap.add_argument('--file', default=os.path.expanduser('~/projects/Website_Builder/.env'))
a = ap.parse_args()
path = a.file

if not os.path.exists(path):
    sys.exit(f'no such file: {path}')

key = getpass.getpass('Paste the new Kie key (hidden, not echoed), then Enter: ').strip()
if not key:
    sys.exit('empty — nothing changed')
if re.search(r'\s', key):
    sys.exit('the value contains whitespace — copy the key again without spaces or line breaks')
if len(key) < 16:
    sys.exit(f'that is only {len(key)} characters — a Kie key is much longer; nothing changed')

lines = io.open(path, encoding='utf-8').read().splitlines()
out, replaced = [], False
for line in lines:
    if re.match(r'^\s*(KIE_AI_API_KEY|KIE_API_KEY)\s*=', line):
        if not replaced:
            out.append(f'KIE_API_KEY={key}')
            replaced = True
        continue                      # drop a duplicate/old alias line
    out.append(line)
if not replaced:
    out.append(f'KIE_API_KEY={key}')

tmp = path + '.tmp'
with io.open(tmp, 'w', encoding='utf-8') as fh:
    fh.write('\n'.join(out) + '\n')
os.chmod(tmp, 0o600)
os.replace(tmp, path)

print(f'updated {path}')
print(f'  mode {oct(os.stat(path).st_mode & 0o777)} · {len(out)} lines · key length {len(key)} chars'
      f' · {"replaced the existing line" if replaced else "appended a new line"}')
print('  value never printed, never in argv, never in shell history')
