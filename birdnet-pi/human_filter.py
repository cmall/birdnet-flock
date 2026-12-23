#!/usr/bin/env python3
"""Run BirdNET-Pi's analysis with a human filter that goes by score.

BirdNET-Pi throws a bird away when any human sound is among the top ten guesses for
that moment or the ones beside it, however unlikely the guess. A hum that scores 0.1
for "human" is enough to lose a chickadee that scored 0.9.

This keeps the filter but asks for a real likeness: a moment is dropped when it, or
one beside it, scores at least HUMAN_SCORE for a human sound. If the Privacy Threshold
in BirdNET-Pi's settings is above 0, BirdNET-Pi's own stricter filter is used instead.

Nothing in the BirdNET-Pi folder is changed, so updating BirdNET-Pi does not undo it.
Installed by install-human-filter.sh, which has the service start this file.
"""
import logging
import os
import runpy
import sys

HUMAN_SCORE = 0.30


def by_score(predictions, limit=HUMAN_SCORE):
    human = [any('Human' in p[0] and p[1] >= limit for p in moment) for moment in predictions]
    return [
        [('Human_Human', 0.0)] if any(human[max(0, i - 1):i + 2]) else moment[:10]
        for i, moment in enumerate(predictions)
    ]


def install(analysis, get_settings):
    original = analysis.filter_humans

    def filter_humans(predictions):
        if get_settings().getfloat('PRIVACY_THRESHOLD') > 0:
            return original(predictions)
        return by_score(predictions)

    analysis.filter_humans = filter_humans


if __name__ == '__main__':
    script = os.path.realpath(sys.argv[1])
    sys.path.insert(0, os.path.dirname(script))
    try:
        import utils.analysis
        from utils.helpers import get_settings
        install(utils.analysis, get_settings)
        print(f'human filter: by score, {HUMAN_SCORE} or more', flush=True)
    except Exception:
        # A future BirdNET-Pi may be arranged differently: carry on with its own filter.
        logging.exception('human filter: not applied, using the one in BirdNET-Pi')
    sys.argv = sys.argv[1:]
    runpy.run_path(script, run_name='__main__')
