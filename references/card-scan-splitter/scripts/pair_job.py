#!/usr/bin/env python3
"""Job runner for split_pair.py: start a job, ask for its status, collect a final photo.

A service (harness) wires its three tools to the three functions below. They use only the
standard library; split_pair.py runs as a subprocess, so a slow or broken job cannot block
the service, and a job that runs too long is stopped.

    job = start(bytes_a, bytes_b, dpi_a, dpi_b)          # returns at once
    st  = status(job)                                    # {"status": "running", ...} or the result
    jpg = collect(job, card=1, side="front")             # bytes of the full-resolution photo

Jobs live in JOBS_ROOT (env CARD_JOBS_ROOT, default <temp>/card-jobs), one folder each.

Command line (for tests):
    python3 pair_job.py start <file_a> <file_b> [--dpi A [B]]     -> prints the job id
    python3 pair_job.py status <job> [--previews]                 -> prints the JSON
    python3 pair_job.py wait <job>                                -> polls until done, prints the JSON
    python3 pair_job.py collect <job> <card> <front|back> <out.jpg>
    python3 pair_job.py cleanup [--hours 24]
"""
import base64
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
JOBS_ROOT = os.environ.get('CARD_JOBS_ROOT', os.path.join(tempfile.gettempdir(), 'card-jobs'))
TIMEOUT_S = float(os.environ.get('CARD_JOB_TIMEOUT_S', 180))   # a pair takes about 50 s on 2 cores
EXT = {'image/jpeg': '.jpg', 'image/png': '.png'}


def _dir(job):
    if not job or any(ch not in '0123456789abcdef' for ch in job):      # no path tricks
        raise ValueError('bad job id')
    return os.path.join(JOBS_ROOT, job)


def start(image_a, image_b, dpi_a=None, dpi_b=None, media_type='image/jpeg', jobs=2, preview_edge=1000):
    """Store the two images and start split_pair.py. Returns the job id (hex string).

    dpi_a, dpi_b: pixels per inch of each image AS GIVEN (scanner DPI x resize factor of that
    file). Give them for every resized copy: such a file has no DPI in its header. If only
    dpi_a is given it is used for the two files. With no DPI at all, split_pair.py reads the
    file headers and answers dpi_unknown if there is none.
    """
    job = uuid.uuid4().hex
    d = _dir(job)
    os.makedirs(d)
    ext = EXT.get(media_type, '.jpg')
    paths = [os.path.join(d, 'a' + ext), os.path.join(d, 'b' + ext)]
    for p, data in zip(paths, (image_a, image_b)):
        with open(p, 'wb') as f:
            f.write(data)
    cmd = [sys.executable, os.path.join(HERE, 'split_pair.py'), paths[0], paths[1],
           '--out', os.path.join(d, 'out'), '--jobs', str(jobs), '--preview', str(preview_edge)]
    dpis = [str(float(x)) for x in (dpi_a, dpi_b) if x]
    if dpis:
        cmd += ['--dpi'] + dpis
    out = open(os.path.join(d, 'stdout.txt'), 'wb')
    err = open(os.path.join(d, 'stderr.txt'), 'wb')
    proc = subprocess.Popen(cmd, stdout=out, stderr=err, start_new_session=True)   # own process group
    json.dump(dict(pid=proc.pid, started=time.time(), cmd=cmd), open(os.path.join(d, 'job.json'), 'w'))
    return job


def _alive(pid):
    try:
        if os.waitpid(pid, os.WNOHANG)[0] == pid:        # our own child that ended
            return False
    except ChildProcessError:
        pass
    except OSError:
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:                                                 # a zombie is not alive
        with open(f'/proc/{pid}/stat') as f:
            return f.read().rsplit(')', 1)[1].split()[0] != 'Z'
    except OSError:
        return True


def _stop(pid):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(pid, sig)                          # the job and its worker processes
        except OSError:
            return
        time.sleep(0.5)


def status(job, previews=False, max_preview_bytes=2_400_000):
    """The state of a job.

    Running: {"status": "running", "seconds": 12.3}.
    Done: the JSON result of split_pair.py (status ok / no_cards / dpi_unknown / count_mismatch /
    layout_mismatch) plus "job" and "seconds_total". With previews=True each card side gets
    "preview_b64" (JPEG); if the total is above max_preview_bytes the previews are left out and
    "previews_omitted" is true (then ask for them one by one with collect(..., preview=True)).
    Failed: {"status": "error", "message": ...}: crash, or stopped after TIMEOUT_S.
    """
    d = _dir(job)
    try:
        meta = json.load(open(os.path.join(d, 'job.json')))
    except OSError:
        return dict(status='error', job=job, message='unknown job')
    res_path = os.path.join(d, 'out', 'result.json')
    age = time.time() - meta['started']
    if not os.path.exists(res_path):
        if _alive(meta['pid']):
            if age < TIMEOUT_S:
                return dict(status='running', job=job, seconds=round(age, 1))
            _stop(meta['pid'])
            open(os.path.join(d, 'stopped'), 'w').close()
            return dict(status='error', job=job, message=f'timeout: the job was stopped after {TIMEOUT_S:.0f} s')
        if os.path.exists(os.path.join(d, 'stopped')):
            return dict(status='error', job=job, message=f'timeout: the job was stopped after {TIMEOUT_S:.0f} s')
        tail = ''
        for name in ('stdout.txt', 'stderr.txt'):        # split_pair.py prints one JSON line also for a crash
            try:
                tail = open(os.path.join(d, name), 'rb').read().decode('utf-8', 'replace').strip().splitlines()[-1]
            except (OSError, IndexError):
                continue
            if tail:
                break
        try:
            r = json.loads(tail)
            r['job'] = job
            return r
        except ValueError:
            return dict(status='error', job=job, message=('the job ended with no result: ' + tail)[:300])
    r = json.load(open(res_path))
    r.update(job=job, seconds_total=round(os.path.getmtime(res_path) - meta['started'], 1))
    if previews and r.get('cards'):
        total = 0
        for c in r['cards']:
            for side in ('front', 'back'):
                data = open(os.path.join(d, 'out', c[side]['preview']), 'rb').read()
                total += len(data)
                c[side]['preview_b64'] = base64.b64encode(data).decode()
        if total > max_preview_bytes:
            for c in r['cards']:
                for side in ('front', 'back'):
                    del c[side]['preview_b64']
            r['previews_omitted'] = True
    return r


def collect(job, card, side, preview=False):
    """Bytes of one final photo (JPEG): full resolution, deskewed, upright. side: front | back."""
    if side not in ('front', 'back'):
        raise ValueError('side must be front or back')
    name = f'{int(card)}_{side}_preview.jpg' if preview else f'{int(card)}_{side}.jpg'
    with open(os.path.join(_dir(job), 'out', name), 'rb') as f:
        return f.read()


def cleanup(hours=24):
    """Delete job folders older than `hours`. Returns the number deleted."""
    n = 0
    if not os.path.isdir(JOBS_ROOT):
        return 0
    for job in os.listdir(JOBS_ROOT):
        d = os.path.join(JOBS_ROOT, job)
        try:
            meta = json.load(open(os.path.join(d, 'job.json')))
        except (OSError, ValueError):
            continue
        if time.time() - meta['started'] > hours * 3600:
            if _alive(meta['pid']):
                _stop(meta['pid'])
            shutil.rmtree(d, ignore_errors=True)
            n += 1
    return n


def _main(argv):
    if len(argv) >= 3 and argv[0] == 'start':
        dpi = [float(x) for x in argv[argv.index('--dpi') + 1:]] if '--dpi' in argv else []
        dpi = (dpi + [None, None])[:2] if len(dpi) != 1 else [dpi[0], dpi[0]]
        mt = 'image/png' if argv[1].lower().endswith('.png') else 'image/jpeg'
        print(start(open(argv[1], 'rb').read(), open(argv[2], 'rb').read(), dpi[0], dpi[1], media_type=mt))
    elif len(argv) >= 2 and argv[0] == 'status':
        print(json.dumps(status(argv[1], previews='--previews' in argv)))
    elif len(argv) >= 2 and argv[0] == 'wait':
        while True:
            r = status(argv[1])
            if r['status'] != 'running':
                print(json.dumps(r))
                break
            time.sleep(3)
    elif len(argv) == 5 and argv[0] == 'collect':
        open(argv[4], 'wb').write(collect(argv[1], argv[2], argv[3]))
    elif argv and argv[0] == 'cleanup':
        print(cleanup(float(argv[argv.index('--hours') + 1]) if '--hours' in argv else 24))
    else:
        print(__doc__)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(_main(sys.argv[1:]))
