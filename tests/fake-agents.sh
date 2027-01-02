#!/usr/bin/env bash
# Both agents behind one command, as RALPH_AGENT_CMD replaces the two: the
# arguments tell which one was called.
here=$(dirname "$0")
case " $* " in
  *" --no-server "* | " usage "* | " login "*) exec node "$here/fake-agy.mjs" "$@" ;;
  *) exec "$here/fake-agent.sh" "$@" ;;
esac
