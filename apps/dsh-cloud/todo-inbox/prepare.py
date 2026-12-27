"""Prepare a first-time inbox binding on the existing DSH host; input contains digests, not tokens."""
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys

root = Path(os.environ.get('DSH_ROOT', '/srv/yunlefun/el-bot-dsh'))
directory = root / 'home/.dsh/profiles/cloud/el-bot-qq'
settings = directory / 'dispatch.json'
service = root / 'todo-inbox'
bridge = directory / 'inbox-bridge'
os.umask(0o077)


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def digest(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def prepare(data):
    require(not service.exists() and not bridge.exists(), 'Already provisioned; use login to reauthorize.')
    require(not settings.is_symlink() and stat.S_IMODE(settings.stat().st_mode) == 0o600, 'Check private QQ settings.')
    require(directory.resolve() == directory and directory.stat().st_uid == 1000, 'Unexpected DSH directory.')
    config = json.loads(settings.read_text())
    require(digest(config['channelId']) == data['channel'], 'QQ runner pairing changed.')
    binding = digest(json.dumps([config['appId'], config['owner'], config['channelId']], ensure_ascii=False, separators=(',', ':')))
    require(re.fullmatch('[a-f0-9]{64}', data['subject']), 'Invalid account binding.')
    require(re.fullmatch('sha256:[a-f0-9]{64}', data['image']), 'Invalid image digest.')
    subprocess.run(['docker', 'image', 'inspect', data['image']], stdout=subprocess.DEVNULL, check=True)
    service.mkdir(mode=0o700)
    (service / 'image').write_text(data['image'] + '\n')
    (service / 'run.sh').write_text(data['launcher'])
    (service / 'run.sh').chmod(0o700)
    for path in [service / 'config', service / 'session', bridge]:
        path.mkdir(mode=0o700)
        os.chown(path, 1000, 1000)
    target = service / 'config/binding.json'
    target.write_text(json.dumps({'subject': data['subject'], 'binding': binding}))
    os.chown(target, 1000, 1000)
    print('Prepared a separate inbox account binding. QQ capture is still disabled.')


def pair(host, image):
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}', host), 'Expected a trusted SSH alias.')
    runner = json.loads((Path.home() / '.el-bot/runner/config.json').read_text())
    require(runner['listScope'] == 'personal', 'Expected a personal Runner binding.')
    account = json.loads(subprocess.check_output([runner['todoExecutable'], 'whoami', '--json']))
    require(account['apiOrigin'] == 'https://todo-api.yunle.fun' and account['clientId'] == 'todo-cli',
            'Use the same official Todo account as the Runner.')
    data = {
        'image': image,
        'subject': digest(account['uid']),
        'channel': digest(runner['qq']['channelId']),
        'launcher': Path(__file__).with_name('run.sh').read_text(),
    }
    command = 'sudo -n python3 -c ' + shlex.quote(Path(__file__).read_text())
    subprocess.run(['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', host, command],
                   input=json.dumps(data), text=True, check=True)


if __name__ == '__main__':
    if len(sys.argv) == 3:
        pair(sys.argv[1], sys.argv[2])
    elif len(sys.argv) == 1 and os.geteuid() == 0:
        prepare(json.load(sys.stdin))
    else:
        raise SystemExit('Usage: python3 prepare.py <ssh-alias> <remote-image-id>')
