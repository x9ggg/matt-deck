## Manual runs

Every manual run of `plugin/server/main.ts`, `plugin/cli/*.ts`, or `scripts/install-codex.sh` must isolate home (`HOME=$(mktemp -d) …`) so real `~/.matt-deck`, `~/.codex`, and `~/.agents` stay untouched. Stop only processes you started, by exact PID.
