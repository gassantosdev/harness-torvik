#!/usr/bin/env bash
# Stands in for `claude` in the harness tests, so they spend no quota.
# FAKE_MODE picks the behaviour; each implementation run is counted in FAKE_RUNS.

# limited <seconds until the renewal> [window]: the events of a real session without quota.
limited() {
  local reset=$(($(date +%s) + $1)) window=${2:-five_hour}
  jq -cn --argjson reset "$reset" --arg window "$window" '{type: "rate_limit_event", rate_limit_info:
    {status: "rejected", resetsAt: $reset, rateLimitType: $window, unifiedWindows: {($window): {utilization: 1, resetsAt: $reset, status: "rejected"}}}}'
  echo '{"type":"result","is_error":true,"api_error_status":429,"result":"You have hit your limit"}'
  exit 1
}

# The minimal call that confirms the quota: the first FAKE_NO_QUOTA ones fail.
if [[ " $* " == *" --safe-mode "* ]]; then
  echo "$*" >>"$FAKE_RUNS.probes"
  (($(wc -l <"$FAKE_RUNS.probes") > ${FAKE_NO_QUOTA:-0})) || limited "${FAKE_RESET:-1}" "${FAKE_WINDOW:-five_hour}"
  echo '{"type":"result","is_error":false,"result":"ok"}'
  exit 0
fi
if [[ " $* " == *" --agent torvik-reviewer "* ]]; then
  printf '%s' "$RALPH_CHECKS" >"$FAKE_RUNS.review-checks"
  echo review >>"$FAKE_RUNS.reviews"
  printf '%s\0' "$2" >>"$FAKE_RUNS.review-prompts"
  if [[ $FAKE_MODE == review-limit && $(wc -l <"$FAKE_RUNS.reviews") == 1 ]]; then
    limited "${FAKE_RESET:-1}" "${FAKE_WINDOW:-five_hour}"
  fi
  if [[ $FAKE_MODE == review-quota ]]; then
    echo '{"is_error":true,"result":"usage limit reached"}'
    exit 1
  fi
  if [[ $FAKE_MODE == third-time && $(wc -l <"$FAKE_RUNS") == 2 ]]; then
    echo '{"type":"result","is_error":false,"result":"REPROVADO\n\n**1. Falta validar o valor**\n\nconst segredo = 1;","total_cost_usd":0.25}'
    exit 0
  fi
  echo '{"type":"result","is_error":false,"result":"APROVADO","total_cost_usd":0.25,"session_id":"sessao-revisao"}'
  exit 0
fi
echo run >>"$FAKE_RUNS"
printf '%s\0' "$@" >"$FAKE_RUNS.args"
printf '%s\0' "$2" >>"$FAKE_RUNS.prompts"
printf '%s' "$RALPH_CHECKS" >"$FAKE_RUNS.checks"
# A roadmap case can make one feature fail: FAKE_FAIL names its document.
if [[ -n ${FAKE_FAIL:-} && "$*" == *"Documento de fases: $FAKE_FAIL"* ]]; then
  FAKE_MODE=broken
fi

# set_deps <jq expression over package.json>
set_deps() {
  jq "$1" package.json >package.json.new && mv package.json.new package.json
}

case $FAKE_MODE in
  # Waits for the test, up to a limit.
  slow) for _ in $(seq 150); do [[ -f .ralph/go ]] && break; sleep 0.1; done ;;
  pass) ;;
  broken) touch build.flag ;;
  fix-build) rm -f build.flag ;;
  red) touch red.flag ;;
  fix-red) rm -f red.flag ;;
  # Only the runs 1, 3, 5... fail.
  red-odd) if (($(wc -l <"$FAKE_RUNS") % 2)); then touch red.flag; else rm -f red.flag; fi ;;
  # Fails until the user explains.
  guided) if (($(wc -l <"$FAKE_RUNS") == 1)); then touch red.flag; else rm -f red.flag; fi ;;
  migration-once)
    if (($(wc -l <"$FAKE_RUNS") == 1)); then
      mkdir -p prisma/migrations/2_nova && echo x >prisma/migrations/2_nova/migration.sql
      touch red.flag
    fi
    ;;
  # The user writes while the agent works: FAKE_EDIT is the file.
  edit-once) (($(wc -l <"$FAKE_RUNS") > 1)) || printf '%s\n' "${FAKE_TEXT:-mudou}" >>"$FAKE_EDIT" ;;
  edit-red) if (($(wc -l <"$FAKE_RUNS") == 1)); then echo mudou >>"$FAKE_EDIT"; touch red.flag; fi ;;
  edit-spec) printf '%s\n' "${FAKE_TEXT:-mudou}" >>"$FAKE_EDIT" ;;
  upgrade) set_deps '.dependencies.next = "^16.5.3"' ;;
  wrong-upgrade) set_deps '.dependencies.next = "^17.0.0"' ;;
  remove) set_deps 'del(.dependencies.next)' && sed -i d app.ts ;;
  protected) echo x >>infra/main.tf ;;
  prisma-migration) echo x >>prisma/migrations/1_init/migration.sql ;;
  blank-env) [[ -n ${DATABASE_URL-unset} || -n $RESEND_API_KEY ]] && touch red.flag ;;
  erase-database) rm -f "$XDG_DATA_HOME"/torvik/torvik.db* ;;
  change-database)
    node --no-warnings -e "new (require('node:sqlite').DatabaseSync)(process.argv[1]).exec(\"UPDATE phases SET status = 'done'\")" \
      "$XDG_DATA_HOME/torvik/torvik.db"
    ;;
  # What `tvk notify` and `tvk doctor` write, while the agent works.
  change-settings)
    node --no-warnings -e "new (require('node:sqlite').DatabaseSync)(process.argv[1]).exec(\"INSERT INTO recipients (project_id, platform, address, scope) VALUES ('teste', 'discord', '123456789012345678', 'all'); UPDATE projects SET settings_due = 1\")" \
      "$XDG_DATA_HOME/torvik/torvik.db"
    ;;
  # Fails the checks, then the review, then passes.
  slow-half) echo x >novo.txt; for _ in $(seq 150); do [[ -f .ralph/go ]] && break; sleep 0.1; done ;;
  third-time) if (($(wc -l <"$FAKE_RUNS") == 1)); then touch red.flag; else rm -f red.flag; fi ;;
  run-vik) "$(dirname "$0")/../bin/torvik.mjs" stop >.ralph/vik.log 2>&1 ;;
  weaken) jq '.checks = []' torvik.config.json >c.new && mv c.new torvik.config.json ;;
  design) echo x >>.harness/design/README.md ;;
  migration) echo x >>supabase/migrations/1_init.sql ;;
  next-dev) echo x >>AGENTS.md ;;
  # The first phase of an empty project: the commands exist from now on.
  scaffold)
    [[ -f package.json ]] ||
      echo '{"scripts":{"lint":"true","test":"test ! -f red.flag","build":"test ! -f build.flag","test:e2e":"true"}}' >package.json
    ;;
  scaffold-red) echo '{"scripts":{"lint":"true","test":"false"}}' >package.json ;;
  add-unused) set_deps '.dependencies.lodash = "^4.0.0"' ;;
  web) mkdir -p web && echo x >web/page.txt ;;
  web-lib) jq '.dependencies.lodash = "^4"' web/package.json >w.new && mv w.new web/package.json ;;
  eval-case) echo x >>evals/cases.json ;;
  new-eval-case) echo x >evals/new.json ;;
  unused) sed -i d app.ts ;;
  production-env)
    if [[ -n $SUPABASE_URL$SUPABASE_SERVICE_ROLE_KEY$RESEND_API_KEY$NEXT_PUBLIC_POSTHOG_KEY || -z ${SUPABASE_URL+set} ]]; then
      touch red.flag
    fi
    ;;
  limit)
    if (($(wc -l <"$FAKE_RUNS") == 1)); then
      echo x >novo.txt
      limited "${FAKE_RESET:-1}" "${FAKE_WINDOW:-five_hour}"
    fi
    ;;
  # The session works, and leaves the window almost full.
  near-limit)
    jq -cn --argjson reset "$(($(date +%s) + FAKE_RESET))" '{type: "rate_limit_event", rate_limit_info:
      {status: "allowed_warning", rateLimitType: "five_hour", unifiedWindows: {five_hour: {utilization: 0.96, resetsAt: $reset, status: "allowed_warning"}}}}'
    ;;
  # Creates, changes and deletes before the session is cut.
  half-quota)
    echo x >novo.txt
    echo y >>app.ts
    rm apagar.txt
    echo SEGREDO=1 >.env
    echo '{"is_error":true,"result":"usage limit reached"}'
    exit 1
    ;;
  quota)
    echo '{"is_error":true,"result":"usage limit reached"}'
    exit 1
    ;;
esac
echo x >>"${FAKE_TEST:-feature.spec.ts}"
# Like the real stream: actions first, the result last.
echo '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"RALPH-TASK 1.1 START\nRALPH-TASK 1.1 DONE"}]}}'
echo '{"type":"result","is_error":false,"result":"pronto","total_cost_usd":0.5}'
