#!/bin/bash
# Adjudicator adapter: Claude Code (Anthropic — a third model, not hermes/GLM,
# not GPT-6). The brief arrives on stdin and is piped to -p; agentic with file
# and bash tools so it can read claim files, write the round file, run bin/sync.
# NOTE: --allowedTools is array-valued and would swallow a prompt argument -
# so the prompt goes through stdin, never as a positional.
#
# 2026-11-28: the seat switched to the API key (Sonnet 5.5 pinned) — the
# OAuth session expired twice overnight and stalled the adjudicator. The
# key lives in ~/.hermes/.env (ANTHROPIC_API_KEY); it is loaded here, never
# in the agent prompt, and the subscription OAuth is untouched.
set -e
BRIEF="$(cat)"
export ANTHROPIC_API_KEY="$(grep '^ANTHROPIC_API_KEY=' ~/.hermes/.env | head -1 | cut -d= -f2-)"
if [ -z "$ANTHROPIC_API_KEY" ]; then
  echo "claude-round: ANTHROPIC_API_KEY not in env — adjudicator cannot run" >&2
  exit 1
fi
printf '%s' "$BRIEF" | exec /home/dennis/.hermes/tools/node-26.7.0-linux-x64/bin/claude -p \
  --model claude-sonnet-5-5 \
  --allowedTools "Read Write Edit Glob Grep Bash"
