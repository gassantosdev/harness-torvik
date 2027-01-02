#!/usr/bin/env bash
# Ralph Loop: one fresh agent execution per phase. The script, not the agent,
# decides whether a phase is done.
#
# Usage: core/loop.sh <phases.md> [--pr] [--branch-plan]
#   --branch-plan  only prints which branch would be used (for the menu)
#
# One branch per feature, named by git.branch. On a branch of another work
# the script never guesses: set RALPH_BRANCH.
#
# Settings come from torvik.config.json, in the root of the project. A variable
# set in the shell wins over the file.
#
# Environment:
#   RALPH_AGENT_CMD     agent command, in place of the one of the provider (the harness tests use a fake one)
#   RALPH_PROVIDER      the agent: claude or agy
#   RALPH_FALLBACK      1: the other agent goes on when this one has no quota or is down
#   RALPH_MODEL         model that implements
#   RALPH_REVIEW_MODEL  model that reviews
#   RALPH_EFFORT, RALPH_REVIEW_EFFORT  reasoning effort of each one (empty: the one of the model)
#   RALPH_MAX_ATTEMPTS  attempts per phase
#   RALPH_TIMEOUT       limit of one execution
#   RALPH_BASE_BRANCH   branch the PR targets and new branches start from
#   RALPH_BRANCH_FORMAT name of the branches, with {feature} for the phases file name
#   RALPH_BRANCH        on a branch of another work: base (new branch from the base),
#                       current (new branch from here) or here (use this branch)
#   RALPH_NOTIFY_CMD    called as: cmd <type>, with the event in JSON on stdin, in
#                       place of the webhook. Empty turns the notifications off
#   RALPH_ROADMAP       roadmap updated with the status
#   RALPH_OPEN_PR=1     same as --pr
#   RALPH_MAX_COST      stops when the execution spends this much (US$; empty: no limit)
#   RALPH_RESTART=1     starts the unfinished phase over instead of resuming it
#   RALPH_GUIDANCE      what the user wrote in the menu for the unfinished phase
#   RALPH_IN_ROADMAP, RALPH_BUDGET_ID are set by roadmap.mjs
#
# The state goes to the database, which the panel reads. In .ralph/ there is one
# folder per run, with events.jsonl and the session streams, and costs.tsv, which
# keeps the limit of RALPH_MAX_COST working even without the database.
set -uo pipefail

SELF=$(realpath "${BASH_SOURCE[0]}")
# The installation, outside the project the loop works on.
HARNESS=$(dirname "$(dirname "$SELF")")

FEEDBACK_LINES=80
COSTS_TOOL=$HARNESS/core/costs.mjs
DOCUMENT_TOOL=$HARNESS/core/document.mjs
DELIVERY_TOOL=$HARNESS/core/delivery.mjs
HISTORY_TOOL=$HARNESS/core/history.mjs
RESUME_TOOL=$HARNESS/core/resume.mjs
AGENT_TOOL=$HARNESS/core/agent-process.mjs
SESSION_TOOL=$HARNESS/core/agent-session.mjs
CHOICE_TOOL=$HARNESS/core/agent-choice.mjs
QUOTA_TOOL=$HARNESS/core/quota.mjs
NOTIFICATION_TOOL=$HARNESS/core/notifications.mjs
WEBHOOK_TOOL=$HARNESS/core/webhook.mjs
DEPS_TOOL=$HARNESS/core/deps.mjs
RULES_TOOL=$HARNESS/core/rules.mjs
CONFIG_TOOL=$HARNESS/core/config.mjs
ISOLATION_TOOL=$HARNESS/core/isolation.mjs
DETECT_TOOL=$HARNESS/core/detect.mjs
LOCAL_ENV_TOOL=$HARNESS/core/local-env.mjs
# Folders and instructions of the agents, which no session may change.
mapfile -t AGENT_DIRS < <(node "$HARNESS/core/agent-files.mjs" dirs)
mapfile -t AGENT_DOCS < <(node "$HARNESS/core/agent-files.mjs" docs)
# Errors that would hit every feature of a roadmap: quota, budget, install.
FATAL=0

log() {
  [[ -z ${RUN_DIR:-} ]] || printf '[ralph] %s\n' "$*" >>"$RUN_DIR/ralph.log"
  printf '[ralph] %s\n' "$*"
}

# The database never stops a phase that is going well: Git knows what was delivered.
save_history() {
  [[ -n ${TORVIK_RUN_ID:-} ]] || return 0
  node "$HISTORY_TOOL" "$@" || log "aviso: o banco não registrou esta etapa."
}

# event <type> [jq arguments...] <jq object with the other fields>
event() {
  local type=$1 line
  shift
  line=$(jq -cn --arg type "$type" --argjson t "$(date +%s)" "${@:1:$#-1}" \
    "{type: \$type, t: \$t} + ${!#}")
  printf '%s\n' "$line" >>"$RUN_DIR/events.jsonl"
  # The end has its own command, which also works before the first event.
  [[ $type == end || $type == pause ]] || save_history event "$DOC" <<<"$line"
}

# phase_event <phase> <status> [attempt] [hash of the phase in the document]
phase_event() {
  event phase --argjson n "$1" --arg status "$2" --argjson attempt "${3:-0}" --arg spec "${4:-}" \
    '{n: $n, status: $status} + (if $attempt > 0 then {attempt: $attempt, spec: $spec} else {} end)'
}

# Where the open attempt would go on from: implement, checks, review, final, or never
# when it broke a rule. Empty without an open attempt.
RESUME_STEP=''
save_work() {
  local ref step=$RESUME_STEP
  [[ -n $step ]] || return 0
  [[ $step != never ]] || step=''
  if ref=$(node "$RESUME_TOOL" save "$DOC" "$PHASE_N"); then
    event saved --argjson n "$PHASE_N" --arg ref "$ref" --arg step "$step" '{n: $n, ref: $ref, step: $step}'
  else
    log "aviso: não consegui guardar o código incompleto."
  fi
}

check_event() {
  event check --argjson n "$1" --arg name "$2" --arg status "$3" '{n: $n, name: $name, status: $status}'
}

# rejected_event <phase> <checks|no-test|review> [file with the full reason]
rejected_event() {
  event rejected --argjson n "$1" --arg kind "$2" --arg file "${3:-}" '{n: $n, kind: $kind, file: $file}'
}

# Records the end of the run and prints the costs.
finish_run() {
  save_history end "${DOC:-}" "$1" "$2"
  [[ -n ${RUN_DIR:-} ]] || return 0
  event end --arg status "$1" --arg message "$2" '{status: $status, message: $message}'
  node "$COSTS_TOOL" "$DOC"
}

feature_name() {
  [[ -n ${DOC:-} ]] || return 0
  basename "$DOC" .md | sed 's/^fases-//'
}

# notify <type> [message] [document]. The roadmap itself tells the end of a feature.
notify() {
  [[ -n ${TORVIK_RUN_ID:-} ]] || return 0
  [[ $1 != run.* || ${RALPH_IN_ROADMAP:-} != 1 ]] || return 0
  node "$NOTIFICATION_TOOL" "$@"
}

die() {
  save_work
  RESUME_STEP=''
  [[ -z ${PHASE_N:-} || -z ${RUN_DIR:-} ]] || phase_event "$PHASE_N" failed
  finish_run failure "$*"
  log "PAROU: $*" >&2
  [[ -n ${RUN_DIR:-} ]] && log "Logs em $RUN_DIR" >&2
  # Who stopped it already knows.
  [[ $IS_STOPPED == 1 ]] || notify run.failed "$*" "${DOC:-}"
  [[ $FATAL == 1 && ${RALPH_IN_ROADMAP:-} == 1 ]] && exit 3
  exit 1
}

fatal() {
  FATAL=1
  die "$@"
}

# Ctrl+C. The agent runs under `timeout`, in its own process group, so the
# terminal signal never reaches it: the loop has to stop it.
AGENT_PID=''
IS_STOPPED=0
interrupt() {
  trap '' INT TERM
  IS_STOPPED=1
  if [[ -n $AGENT_PID ]]; then
    kill "$AGENT_PID" 2>/dev/null
    wait "$AGENT_PID" 2>/dev/null
  fi
  rm -f .ralph/pause
  fatal "parado pelo usuário."
}
trap interrupt INT TERM

# Between a commit and its record there is no safe place to stop.
hold_interrupt() {
  INTERRUPTED=0
  trap 'INTERRUPTED=1' INT TERM
}

release_interrupt() {
  trap interrupt INT TERM
  ((INTERRUPTED == 0)) || interrupt
}

# --- arguments and environment ------------------------------------------------

DOC=''
OPEN_PR=0
PLAN_ONLY=0
for arg in "$@"; do
  case $arg in
    --pr) OPEN_PR=1 ;;
    --branch-plan) PLAN_ONLY=1 ;;
    -*) die "opção desconhecida: $arg" ;;
    *) DOC=$arg ;;
  esac
done
[[ -n $DOC ]] || die "uso: tvk run <fases.md> [--pr]"

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || die "não é um repositório git."
[[ -f $DOC ]] || die "documento de fases não encontrado: $DOC"
DOC=$(realpath --relative-to="$ROOT" "$DOC")
cd "$ROOT" || die "não consegui entrar em $ROOT"
# A delivered feature is archived as entregas/<name>/fases.md. DOC stays the
# original path, which the ledger of phases carries.
if [[ $DOC =~ ^(.*)/entregas/([^/]+)/fases\.md$ ]]; then
  DOC=${BASH_REMATCH[1]}/fases-${BASH_REMATCH[2]}.md
fi

archived_doc() {
  local name
  name=$(basename "$DOC" .md)
  printf '%s\n' "$(dirname "$DOC")/entregas/${name#fases-}/fases.md"
}

# Where the document is now: the original path or the archive.
doc_file() {
  if [[ -f $DOC ]]; then printf '%s\n' "$DOC"; else archived_doc; fi
}

for tool in git jq node timeout sha256sum; do
  command -v "$tool" >/dev/null || die "comando não encontrado: $tool"
done

config=$(node "$CONFIG_TOOL" all) || fatal "a configuração do projeto não pôde ser usada."
while IFS='=' read -r name value; do export "$name=$value"; done < <(jq -r '.env[]' <<<"$config")
AGENTS=$(node "$CHOICE_TOOL" agents) || fatal "o provedor do agente não pôde ser usado."
# In order of preference.
mapfile -t AGENT_IDS < <(jq -r '.[].id' <<<"$AGENTS")
while read -r tool; do
  command -v "$tool" >/dev/null || die "comando não encontrado: $tool"
done < <(jq -r '.[].binary' <<<"$AGENTS")
SIGNATURES=''

agent_field() { jq -r --arg id "$RALPH_PROVIDER" --arg name "$1" '.[] | select(.id == $id) | .[$name]' <<<"$AGENTS"; }

# use_agent <id>: the next sessions are of this agent, with its models.
use_agent() {
  local name value
  while IFS='=' read -r name value; do export "$name=$value"; done < <(
    jq -r --arg id "$1" '.[] | select(.id == $id) | .env | to_entries[] | "\(.key)=\(.value)"' <<<"$AGENTS"
  )
}
MAX_ATTEMPTS=$RALPH_MAX_ATTEMPTS
TIMEOUT=$RALPH_TIMEOUT
BASE_BRANCH=$RALPH_BASE_BRANCH
ROADMAP=$RALPH_ROADMAP
MAX_COST=$RALPH_MAX_COST
[[ $RALPH_OPEN_PR != 1 ]] || OPEN_PR=1
mapfile -t SETUP < <(jq -r '.setup[]' <<<"$config")
# Four items per check: name, when (always or last-phase), paths (JSON) and command.
mapfile -t CHECKS < <(jq -r '.checks[]' <<<"$config")
# Read once: the hooks and the guards use this copy, not the file.
PROTECT=$(jq -c .protect <<<"$config")
mapfile -t PROTECTED_PATHS < <(jq -r '.paths[]' <<<"$PROTECT")
mapfile -t APPEND_ONLY < <(jq -r '.appendOnly[]' <<<"$PROTECT")
mapfile -t BLANK_ENV < <(jq -r '.blankEnv[]' <<<"$PROTECT")

# Headless mode silently ignores an invalid settings file, hooks included.
for file in .claude/settings.json .claude/settings.local.json; do
  [[ ! -f $file ]] || jq empty "$file" 2>/dev/null || die "$file não é um JSON válido."
done

mapfile -t PHASES < <(grep -oE '^## Fase [0-9]+' "$(doc_file)" | awk '{print $3}')
((${#PHASES[@]} > 0)) || die "o documento não tem fases ('## Fase N')."

# `tvk` and the roadmap register the run before calling this script.
if ((!PLAN_ONLY)) && [[ -z ${TORVIK_RUN_ID:-} ]]; then
  TORVIK_RUN_ID=$(node "$HISTORY_TOOL" start $$ "$DOC") || fatal "não consegui registrar a execução no banco."
  export TORVIK_RUN_ID
fi

# --- isolation ----------------------------------------------------------------

mkdir -p .ralph
notice=$(node "$ISOLATION_TOOL" 2>&1) || die "${notice:-não consegui isolar os arquivos do harness.}"
[[ -z $notice ]] || ((PLAN_ONLY)) || log "aviso: $notice"

# Phases already committed: document#phase, author time and subject. A rebase
# keeps both, so it does not make the loop repeat a phase.
LEDGER=.ralph/phases.tsv

# phase_on <ref or range> <phase>
phase_on() {
  local key
  [[ -f $LEDGER ]] || return 1
  while IFS= read -r key; do
    grep -qxF "$key" <<<"$(git log --format='%at %s' "$1" -- 2>/dev/null)" && return 0
  done < <(awk -F'\t' -v id="$DOC#$2" '$1 == id { print $2 }' "$LEDGER")
  return 1
}

# --- branch -------------------------------------------------------------------

TARGET_BRANCH=${RALPH_BRANCH_FORMAT//'{feature}'/"$(feature_name)"}
git check-ref-format --branch "$TARGET_BRANCH" >/dev/null 2>&1 || fatal "nome de branch inválido: $TARGET_BRANCH. Confira git.branch."
branch=$(git branch --show-current)

# A branch belongs to this document when the harness marked it or committed to it.
owns() {
  [[ $(git config --get "branch.$1.ralphDoc") == "$DOC" ]] ||
    phase_on "$BASE_BRANCH..$1" "${PHASES[0]}"
}

# Sets PLAN (stay, here, switch, create, ask or blocked), PLAN_BRANCH, PLAN_START
# and PLAN_NOTE.
plan_branch() {
  local choice=${RALPH_BRANCH:-}
  PLAN_BRANCH=$TARGET_BRANCH PLAN_START='' PLAN_NOTE=''
  if [[ -z $branch ]]; then
    PLAN=blocked PLAN_NOTE='o repositório está sem branch (HEAD solto).'
  elif [[ $branch != "$BASE_BRANCH" ]] && owns "$branch"; then
    PLAN=stay PLAN_BRANCH=$branch
  elif git rev-parse --verify -q "refs/heads/$TARGET_BRANCH" >/dev/null; then
    if owns "$TARGET_BRANCH"; then
      PLAN=switch PLAN_START=$TARGET_BRANCH
    elif [[ $choice == here && $branch != "$BASE_BRANCH" ]]; then
      PLAN=here PLAN_BRANCH=$branch
    else
      PLAN=blocked PLAN_NOTE="a branch $TARGET_BRANCH já existe e não foi criada pelo harness para este documento."
    fi
  elif [[ $branch == "$BASE_BRANCH" || $choice == base ]]; then
    PLAN=create PLAN_START=$BASE_BRANCH
  elif [[ $choice == current ]]; then
    PLAN=create PLAN_START=$branch
  elif [[ $choice == here ]]; then
    PLAN=here PLAN_BRANCH=$branch
  else
    PLAN=ask PLAN_NOTE="a branch '$branch' não foi criada pelo harness para este documento."
  fi
}

# Starts over on the new branch, with everything read again.
restart_on() {
  local file
  # Copied by the roadmap: they would stop the change of branch.
  while IFS= read -r file; do
    ! cmp -s "$file" ".ralph/specs/$file" || git checkout -q HEAD -- "$file" 2>/dev/null || rm -f "$file"
  done < <(cd .ralph/specs 2>/dev/null && find . -type f -printf '%P\n')
  git switch -q "$@" || die "não consegui trocar de branch."
  if [[ -d .ralph/specs ]]; then
    cp -R .ralph/specs/. . && rm -rf .ralph/specs || die "não consegui trazer as especificações alteradas."
  fi
  local current
  current=$(git branch --show-current)
  git config "branch.$current.ralphDoc" "$DOC"
  git config --get "branch.$current.ralphBase" >/dev/null ||
    git config "branch.$current.ralphBase" "$BASE_BRANCH"
  if ((OPEN_PR)); then exec bash "$SELF" "$(doc_file)" --pr; fi
  exec bash "$SELF" "$(doc_file)"
}

plan_branch
if ((PLAN_ONLY)); then
  printf '%s\t%s\t%s\t%s\t%s\n' "$PLAN" "$PLAN_BRANCH" "$branch" "$BASE_BRANCH" "$PLAN_NOTE"
  exit 0
fi

# The files where the user writes what to do, as Git paths.
SPECS=("$ROADMAP" "$(dirname "$ROADMAP")/fases-*.md" "$DOC")

# The user may write a specification while another one runs. In its own commit, it
# is neither part of a phase nor lost with one.
commit_specs() {
  local -a files
  mapfile -t files < <(git -c core.quotePath=false status --porcelain --no-renames --untracked-files=all -- "${SPECS[@]}" | cut -c4-)
  ((${#files[@]} > 0)) || return 0
  git add -A -- "${files[@]}" && git commit -q -m 'docs(specs): update the specifications' -- "${files[@]}" ||
    die "não consegui commitar as especificações alteradas."
  log "Especificações alteradas, em um commit à parte: ${files[*]}."
}

next_phase() {
  local n
  for n in "${PHASES[@]}"; do
    phase_on HEAD "$n" || { printf '%s\n' "$n"; return; }
  done
}

NEXT_PHASE=$(next_phase)
node "$AGENT_TOOL" stop
[[ -z $NEXT_PHASE ]] || node "$DOCUMENT_TOOL" approved "$(doc_file)" ||
  die "a especificação não está aprovada. Escreva \"**Status:** aprovada\" no topo de $(doc_file)."
if [[ -n $(git status --porcelain -- . "${SPECS[@]/#/:(exclude)}") ]]; then
  [[ $PLAN == stay && -n $NEXT_PHASE && ${RALPH_RESTART:-} != 1 ]] ||
    die "há mudanças não commitadas. Commite, guarde ou descarte antes."
  # Left by the phase that stopped: put away, and brought back below.
  problem=$(node "$RESUME_TOOL" collect "$DOC" "$NEXT_PHASE" 2>&1) || die "$problem"
fi

case $PLAN in
  stay) ;;
  here) git config "branch.$branch.ralphDoc" "$DOC" ;;
  switch)
    log "Retomando a branch $PLAN_BRANCH."
    restart_on "$PLAN_BRANCH"
    ;;
  create)
    log "Criando a branch $PLAN_BRANCH a partir de $PLAN_START."
    restart_on -c "$PLAN_BRANCH" "$PLAN_START"
    ;;
  ask) die "$PLAN_NOTE Defina RALPH_BRANCH=base, current ou here, ou rode o tvk sem argumentos." ;;
  *) die "$PLAN_NOTE" ;;
esac
commit_specs
log "Branch: $branch."
announce_agent() { log "Agente: $(agent_field label) ($RALPH_MODEL implementa, $RALPH_REVIEW_MODEL revisa)."; }
announce_agent
[[ -z $MAX_COST || $(jq 'all(.[]; .hasCost)' <<<"$AGENTS") == true ]] || log "aviso: o $(jq -r 'map(select(.hasCost | not).label) | join(", ")' <<<"$AGENTS") não informa o custo, então o teto de US\$ $MAX_COST não vale para ele."

# Passed inline: the project keeps its own .claude, and no copy of these rules
# stays where the agent could change it.
rules=$(node "$RULES_TOOL" all) || die "não consegui ler as regras do harness."
SESSION_RULES=$(jq -c '{settings, agents}' <<<"$rules")
RULES_PROMPT=$(jq -r .prompt <<<"$rules")
PHASE_CHECKS=$(jq -c .checks <<<"$rules")
FINAL_CHECKS=$(jq -c .finalChecks <<<"$rules")

# The .env.local of this project points to production. Next.js never replaces a
# variable that is already set, even empty: nothing the agent or the checks run
# writes comments, sends e-mail or records analytics. Sanity stays readable.
export SUPABASE_URL='' SUPABASE_SERVICE_ROLE_KEY='' RESEND_API_KEY='' \
  NEXT_PUBLIC_POSTHOG_KEY='' SANITY_REVALIDATE_SECRET='' SANITY_AUTH_TOKEN='' \
  NEXT_TELEMETRY_DISABLED=1
# The project adds to that list; it cannot take from it.
for name in ${BLANK_ENV[@]+"${BLANK_ENV[@]}"}; do export "$name="; done
for path in ${PROTECTED_PATHS[@]+"${PROTECTED_PATHS[@]}"}; do
  [[ -e $path ]] || log "aviso: o caminho protegido $path não existe."
done

# Branches of an upgrade have different locks: node_modules must follow the one
# checked out, or the checks would run on the versions of another branch.
LOCK_MARK=node_modules/.ralph-lock
lock_hash() { sha256sum package-lock.json | cut -d' ' -f1; }

mark_installed() {
  [[ ! -f package-lock.json || ! -d node_modules ]] || lock_hash >"$LOCK_MARK"
}

sync_dependencies() {
  [[ -f package-lock.json ]] || return 0
  [[ -f $LOCK_MARK && $(cat "$LOCK_MARK") == "$(lock_hash)" ]] && return 0
  log "Instalando as dependências desta branch (npm ci)."
  npm ci --no-audit --no-fund >.ralph/npm-ci.log 2>&1 ||
    fatal "o npm ci falhou. Veja .ralph/npm-ci.log."
  mark_installed
}

# A command of the configuration. It never reads the terminal, and does not
# inherit the options of this script.
run_command() {
  bash -o pipefail -c "$1" </dev/null
}

# What the project needs before the first phase, such as a local database.
run_setup() {
  local command before
  ((${#SETUP[@]} > 0)) || return 0
  before=$(node "$RESUME_TOOL" tree) || fatal "não consegui ler os arquivos do projeto."
  : >.ralph/setup.log
  for command in ${SETUP[@]+"${SETUP[@]}"}; do
    log "Preparando o ambiente: $command"
    run_command "$command" >>.ralph/setup.log 2>&1 ||
      fatal "o setup falhou: $command. Veja .ralph/setup.log."
  done
  # A changed file would end up in the commit of the first phase.
  [[ $(node "$RESUME_TOOL" tree) == "$before" ]] || fatal "o setup alterou arquivos do projeto. Commite ou ignore esses arquivos."
}
phase_section() {
  awk -v n="$1" '/^## / { p = ($0 ~ "^## Fase " n "([^0-9]|$)") } p' "$(doc_file)"
}

# The loop itself writes the status lines.
spec_hash() {
  phase_section "$1" | grep -vE '^(Status:.*)?$' | sha256sum | cut -d' ' -f1
}

snapshot_dependencies() {
  node "$DEPS_TOOL" snapshot >"$1/deps-before.txt" || die "não consegui ler o package.json."
  node "$DEPS_TOOL" list-unused >"$1/unused-before.txt" || die "não consegui listar as libs sem uso."
}

# Brings back the work of the phase that stopped. Sets RESUME (JSON).
RESUME='{}'
resume_field() { jq -r --arg name "$1" '.[$name] // empty' <<<"$RESUME"; }

resume_work() {
  local notice step discarded
  [[ -n $NEXT_PHASE ]] || return 0
  if [[ ${RALPH_RESTART:-} == 1 ]]; then
    discarded=$(node "$RESUME_TOOL" discard "$DOC" "$NEXT_PHASE") || fatal "não consegui guardar o código anterior."
    [[ -z $discarded ]] || log "Recomeçando a fase $NEXT_PHASE. O código anterior continua em $discarded."
    return 0
  fi
  # The phase is compared with the code before it, not with its own changes.
  mkdir -p .ralph/baseline
  snapshot_dependencies .ralph/baseline
  if ! RESUME=$(node "$RESUME_TOOL" restore "$DOC" "$NEXT_PHASE" "$(spec_hash "$NEXT_PHASE")"); then
    [[ -z $(git status --porcelain) ]] || fatal "não consegui trazer de volta o código incompleto."
    log "aviso: não consegui consultar a retomada. A fase $NEXT_PHASE começa do início."
    RESUME='{}'
  fi
  notice=$(resume_field notice)
  [[ -z $notice ]] || log "aviso: $notice"
  step=$(resume_field step)
  [[ -n $step ]] || return 0
  if [[ -n ${RALPH_GUIDANCE:-} && $step != implement ]]; then
    step=implement
    RESUME=$(jq -c '.step = "implement"' <<<"$RESUME")
  fi
  case $step in
    implement) log "Retomando a fase $NEXT_PHASE pela implementação." ;;
    checks) log "Retomando a fase $NEXT_PHASE pelas checagens." ;;
    review) log "Retomando a fase $NEXT_PHASE pela revisão." ;;
    final) log "Retomando a fase $NEXT_PHASE pelas checagens finais." ;;
  esac
  previous=$(resume_field provider)
  [[ -z $previous || $previous == "$RALPH_PROVIDER" ]] || log "aviso: a fase $NEXT_PHASE começou com $previous e continua com $RALPH_PROVIDER."
  [[ $(resume_field isSpecChanged) != true ]] || log "aviso: a fase $NEXT_PHASE mudou no documento depois que parou."
}

# Before the setup, which may already write to the database.
problem=$(node "$LOCAL_ENV_TOOL" 2>&1) || fatal "$problem. Confira protect.localEnv."
mkdir -p .ralph
# Before the setup: a migration already applied to the local database has to be in
# the project again.
resume_work
sync_dependencies
run_setup
# The branch may bring its own configuration: the first phase of a project that
# started empty writes the checks there.
config=$(node "$CONFIG_TOOL" all) || fatal "a configuração do projeto não pôde ser usada."
mapfile -t CHECKS < <(jq -r '.checks[]' <<<"$config")
# A project that starts empty has no commands yet: the first phase creates them.
IS_EMPTY_PROJECT=0
if ((${#CHECKS[@]} == 0)); then
  if git cat-file -e HEAD:package.json 2>/dev/null; then
    log "aviso: nenhuma checagem configurada. Só o revisor confere as fases."
  else
    IS_EMPTY_PROJECT=1
  fi
fi

find_new_checks() {
  local found
  ((IS_EMPTY_PROJECT)) || return 0
  found=$(node "$DETECT_TOOL" checks) || die "não consegui ler o package.json criado."
  CHECKS=()
  [[ -z $found ]] || mapfile -t CHECKS <<<"$found"
}

# After the last guard: the file is part of the harness.
adopt_checks() {
  ((IS_EMPTY_PROJECT && ${#CHECKS[@]} > 0)) || return 0
  node "$DETECT_TOOL" adopt || die "não consegui gravar as checagens do projeto."
  IS_EMPTY_PROJECT=0
  log "Checagens do projeto gravadas no torvik.config.json."
}
# Forgetting it would drop the end-to-end tests in silence.
if jq -e '.scripts["test:e2e"]' package.json >/dev/null 2>&1 &&
  ! grep -qE '^e2e$|test:e2e' < <(printf '%s\n' ${CHECKS[@]+"${CHECKS[@]}"}); then
  log "aviso: o projeto tem test:e2e, mas ele não está em checks e não vai rodar."
fi

RUN_DIR=.ralph/$(date +%Y%m%d-%H%M%S)-$$
mkdir -p "$RUN_DIR"
BUDGET_ID=${RALPH_BUDGET_ID:-$(basename "$RUN_DIR")}

# --- phase document -----------------------------------------------------------

# listed_deps <phase> <aprovadas|removidas>
listed_deps() {
  phase_section "$1" | grep "^Dependências $2:" | grep -oE '`[^`]+`' | tr -d '`' | paste -sd, - || true
}

# --- guards -------------------------------------------------------------------

# Evals cost money: only the ones the phase approves, as `npm run eval:<name>`.
approved_evals() {
  phase_section "$1" | grep '^Evals aprovados:' |
    grep -oE '`npm run eval(:[a-z0-9:-]+)?( -- [a-zA-Z0-9=, -]+)?`' | tr -d '`' || true
}

harness_hash() {
  {
    {
      find "${AGENT_DIRS[@]}" .harness torvik.config.json "$HARNESS"/{bin,core,claude,agy,presets} -type f 2>/dev/null
    } | grep -vxF -e "$DOC" -e "$ROADMAP" | grep -v "^$(dirname "$ROADMAP")/fases-[^/]*\.md$" | sort | tr '\n' '\0' | xargs -0 sha256sum 2>/dev/null
  } | sha256sum
}

# The document as it was when the feature started: what is implemented, reviewed
# and recorded. The loop itself updates it, with the status of each phase.
freeze_document() {
  FROZEN_AT=$(doc_file)
  cp "$FROZEN_AT" "$RUN_DIR/documento.md"
}

keep_frozen_document() {
  local copy
  ! cmp -s "$RUN_DIR/documento.md" "$FROZEN_AT" || return 0
  copy=$RUN_DIR/documento-alterado-$(date +%H%M%S).md
  [[ ! -f $FROZEN_AT ]] || mv "$FROZEN_AT" "$copy"
  cp "$RUN_DIR/documento.md" "$FROZEN_AT"
  log "aviso: $FROZEN_AT mudou durante a execução e voltou à versão do início. A mudança está em $copy."
}

# Also sees what the hook cannot: a script that writes there, or ignored files.
protected_hash() {
  local path
  for path in ${PROTECTED_PATHS[@]+"${PROTECTED_PATHS[@]}"}; do
    find "./$path" \( -type f -o -type l \) -print0 2>/dev/null
  done | sort -z | xargs -0 -r sha256sum 2>/dev/null | sha256sum
}

# `next dev` writes in these files by itself. When they are versioned, what the
# session changed is kept in the logs and undone, so it never reaches a commit.
undo_instruction_changes() {
  local file
  for file in "${AGENT_DOCS[@]}"; do
    [[ -n $(git status --porcelain -- "$file") ]] || continue
    log "aviso: a mudança em $file foi desfeita. Cópia em $RUN_DIR/$file."
    [[ ! -f $file ]] || mv "$file" "$RUN_DIR/$file"
    ! git cat-file -e "HEAD:$file" 2>/dev/null || git checkout -q HEAD -- "$file" || die "não consegui restaurar $file."
  done
}

check_guards() {
  local violations step=$RESUME_STEP
  # Work that breaks a rule is kept, but never resumed.
  RESUME_STEP=never
  [[ $(harness_hash) == "$HARNESS_HASH" ]] || die "o harness foi alterado."
  [[ $(protected_hash) == "$PROTECTED_HASH" ]] || die "um caminho protegido foi alterado (protect.paths)."
  violations=$(node "$DEPS_TOOL" check "$RUN_DIR/deps-before.txt" "$DEPS" "$REMOVABLE") ||
    die "dependências: ${violations:-não consegui ler o package.json}."
  if git status --porcelain --untracked-files=no -- supabase/migrations prisma/migrations | grep -qE '^.?[MDR]'; then
    die "uma migration existente foi alterada. Crie uma nova."
  fi
  if ((${#APPEND_ONLY[@]} > 0)) &&
    git --literal-pathspecs status --porcelain --untracked-files=no -- "${APPEND_ONLY[@]}" | grep -qE '^.?[MDR]'; then
    die "um arquivo existente de protect.appendOnly foi alterado."
  fi
  undo_instruction_changes
  keep_frozen_document
  commit_specs
  RESUME_STEP=$step
}

# --- agent and checks ---------------------------------------------------------

# record_session <output> <role> <attempt> <seconds> <pass|fail> <stream>
record_session() {
  local out=$1 role=$2 attempt=$3 seconds=$4 usd tokens session
  usd=$(jq -r '.total_cost_usd // empty' "$out" 2>/dev/null)
  tokens=$(jq -r '.usage.total_tokens? // empty' "$out" 2>/dev/null)
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$DOC" "$(basename "$RUN_DIR")" "$PHASE_N" \
    "$role" "$attempt" "$usd" "$((seconds * 1000))" "$BUDGET_ID" >>.ralph/costs.tsv
  session=$(jq -r '.session_id // empty' "$out" 2>/dev/null)
  event session --argjson n "$PHASE_N" --arg role "$role" --arg status "$5" --arg usd "$usd" --arg tokens "$tokens" --arg session "$session" --arg file "$6" \
    '{n: $n, role: $role, status: $status, usd: $usd, tokens: $tokens, session: $session, file: $file}'
}

# What is left of the budget of this execution; stops when nothing is.
remaining_budget() {
  local spent
  spent=$(awk -F'\t' -v id="$BUDGET_ID" '$8 == id { sum += $6 } END { printf "%.4f", sum }' .ralph/costs.tsv 2>/dev/null)
  awk -v max="$MAX_COST" -v spent="${spent:-0}" 'BEGIN { left = max - spent; if (left <= 0) exit 1; printf "%.2f", left }'
}

# The panel's [p] creates the flag: the loop waits before its next step.
wait_if_paused() {
  [[ -f .ralph/pause ]] || return 0
  event pause --arg status waiting '{status: $status}'
  while [[ -f .ralph/pause ]]; do sleep 1; done
  event pause --arg status resumed '{status: $status}'
}

# What run_session returns when the quota ended.
NO_QUOTA=9
# What it returns when the agent ended with an error, told in SESSION_ERROR.
AGENT_DOWN=8
SESSION_ERROR=''

# run_session <output> <role> <attempt> <prompt> <model> [command this phase may also run...]
run_session() {
  local out=$1 role=$2 attempt=$3 prompt=$4 model=$5 effort=$RALPH_EFFORT status stream started left='' checks='' before after outcome=pass signature
  shift 5
  # For the Stop hook. The reviewer changes nothing: it has nothing to check.
  [[ $role != implement ]] || checks=$PHASE_CHECKS
  [[ $role != review ]] || effort=$RALPH_REVIEW_EFFORT
  if [[ -n $MAX_COST ]]; then
    left=$(remaining_budget) || fatal "o teto de custo de US\$ $MAX_COST foi atingido."
  fi
  stream=${out%.json}.stream.jsonl
  : >"$stream"
  event stream --argjson n "$PHASE_N" --arg role "$role" --arg file "$stream" '{n: $n, role: $role, file: $file}'
  # Nothing else writes the history of this project while the session is open.
  before=$(node "$HISTORY_TOOL" fingerprint 2>/dev/null)
  started=$(date +%s)
  # In the background so that the trap runs while the session is still going.
  RALPH_LOOP=1 RALPH_PHASES_DOC=$DOC RALPH_ROADMAP=$ROADMAP RALPH_DEPS=${DEPS:-} RALPH_DEPS_REMOVE=${REMOVABLE:-} RALPH_PROTECT=$PROTECT RALPH_CHECKS=$checks RALPH_FINAL_CHECKS=$FINAL_CHECKS \
    TORVIK_RULES=$SESSION_RULES \
    timeout "$TIMEOUT" node "$SESSION_TOOL" "$role" "$model" "$effort" "$left" "$prompt" "$@" </dev/null >"$stream" 2>"$out.err" &
  AGENT_PID=$!
  node "$AGENT_TOOL" record "$AGENT_PID"
  wait "$AGENT_PID"
  status=$?
  AGENT_PID=''
  rm -f .ralph/agent.json
  after=$(node "$HISTORY_TOOL" fingerprint 2>/dev/null)
  [[ ${after% *} == "${before% *}" ]] || { RESUME_STEP=never; die "o banco do Torvik foi alterado durante a sessão."; }
  [[ $after == "$before" ]] || log "aviso: os destinatários dos avisos ou o cadastro do projeto mudaram durante a sessão."
  # The last "result" event is the answer; a fake agent may print a bare object.
  jq -cR 'fromjson? | select(.type? == "result")' "$stream" | tail -n 1 >"$out"
  [[ -s $out ]] || tail -n 1 "$stream" >"$out"
  if ((status != 0)) || [[ $(jq -r '.is_error // false' "$out" 2>/dev/null) != false ]]; then outcome=fail; fi
  [[ $(node "$QUOTA_TOOL" after "$stream" "$model") != quota ]] || outcome=stopped
  record_session "$out" "$role" "$attempt" "$(($(date +%s) - started))" "$outcome" "$stream"
  ((status != 124)) || die "a execução passou do limite de $TIMEOUT."
  [[ $outcome != stopped ]] || return "$NO_QUOTA"
  if [[ $outcome == fail ]]; then
    local message
    message=$(jq -r '.result // empty' "$out" 2>/dev/null)
    SESSION_ERROR=${message:-$(tail -n 5 "$out.err")}
    return "$AGENT_DOWN"
  fi
  signature=$(agent_field signature)
  [[ $SIGNATURES == *"$signature"* ]] || SIGNATURES+=$signature$'\n'
}

# wait_quota <quota.mjs arguments...>: in the background, so that the trap runs.
wait_quota() {
  local status
  node "$QUOTA_TOOL" "$@" > >(while IFS= read -r line; do log "$line"; done) 2>"$RUN_DIR/cota.err" &
  AGENT_PID=$!
  wait "$AGENT_PID"
  status=$?
  AGENT_PID=''
  return "$status"
}

# choose_agent <id>: says it when it is not the same one.
choose_agent() {
  [[ $1 != "$RALPH_PROVIDER" ]] || return 0
  use_agent "$1"
  announce_agent
}

# The same arguments, without the model. When the agent stops, by quota or by an
# error, another one runs the same step, or it waits for the quota: it is
# neither an attempt nor a failure.
run_agent() {
  local out=$1 role=$2 attempt=$3 prompt=$4 stream model cuts=0 code action id
  shift 4
  stream=${out%.json}.stream.jsonl
  # Only here: the one that takes over goes on until the end of the step.
  id=$(node "$CHOICE_TOOL" next "${AGENT_IDS[@]}") || id=$RALPH_PROVIDER
  choose_agent "$id"
  while :; do
    model=$RALPH_MODEL
    [[ $role != review ]] || model=$RALPH_REVIEW_MODEL
    wait_quota before || log "aviso: não consegui conferir o uso da cota."
    code=0
    run_session "$out" "$role" "$attempt" "$prompt" "$model" "$@" || code=$?
    ((code != 0)) || return 0
    read -r action id < <(node "$CHOICE_TOOL" failed "$stream" "$model" "${AGENT_IDS[@]}")
    [[ $action == switch || $action == wait ]] || fatal "o agente encerrou com erro (API ou limite): $SESSION_ERROR"
    # The wait is long: the computer may be turned off.
    save_work
    if [[ $action == switch ]]; then
      if ((code == NO_QUOTA)); then log "$(agent_field label) sem cota. O outro agente continua."
      else log "$(agent_field label) parou com erro: ${SESSION_ERROR%%$'\n'*}. O outro agente continua."; fi
      choose_agent "$id"
    else
      choose_agent "$id"
      model=$RALPH_MODEL
      [[ $role != review ]] || model=$RALPH_REVIEW_MODEL
      wait_quota recover "$stream" "$model" || fatal "$(cat "$RUN_DIR/cota.err")"
    fi
    cuts=$((cuts + 1))
    mv "$stream" "${stream%.stream.jsonl}.sem-cota-$cuts.jsonl"
    if [[ $role == implement && $cuts == 1 ]]; then
      prompt+="

A sessão anterior desta fase foi cortada por falta de cota ou por uma falha do serviço. O trabalho dela continua nos arquivos: confira o que já existe antes de escrever."
    fi
    wait_if_paused
    log "Fase $PHASE_N, tentativa $attempt: continuando a etapa interrompida."
  done
}

is_last_phase() {
  [[ $1 == "${PHASES[-1]}" ]]
}

has_versioned_documents() {
  [[ -n $(git ls-files -- "$(doc_file)" "$ROADMAP") ]]
}

# Status in the phases document and the roadmap, and the delivery summary.
record_delivery() {
  local phase=$1 done=0 p cost=''
  for p in "${PHASES[@]}"; do
    if [[ $p == "$phase" ]] || phase_done "$p"; then done=$((done + 1)); fi
  done
  ((done < ${#PHASES[@]})) || cost=$(node "$COSTS_TOOL" "$DOC")
  node "$DELIVERY_TOOL" --doc "$DOC" --roadmap "$ROADMAP" --phase "$phase" \
    --done "$done" --total "${#PHASES[@]}" --branch "$branch" \
    --report "$RUN_DIR/fase-$phase-relatorio.md" ${cost:+--cost "$cost"} ||
    die "não consegui registrar a entrega da fase $phase."
}

# has_change_in <when> <paths as JSON>: no path means always. A check of the
# last phase looks at the whole branch.
has_change_in() {
  local -a paths
  mapfile -t paths < <(jq -r '.[]' <<<"$2")
  ((${#paths[@]} > 0)) || return 0
  [[ -z $(git --literal-pathspecs status --porcelain -- "${paths[@]}") ]] || return 0
  [[ $1 == last-phase ]] && ! git --literal-pathspecs diff --quiet "$BASE_BRANCH...HEAD" -- "${paths[@]}"
}

# The checks of the last phase are the slow ones: they run once, after the review.
has_final_checks() {
  local i
  for ((i = 0; i < ${#CHECKS[@]}; i += 4)); do
    [[ ${CHECKS[i + 1]} != last-phase ]] || ! has_change_in last-phase "${CHECKS[i + 2]}" || return 0
  done
  return 1
}

# run_checks <phase> <report> <always|last-phase>
run_checks() {
  local phase=$1 report=$2 when=$3 failed=0 i command
  : >"$report"
  wait_if_paused
  # check <panel name> <command shown> <command...>
  check() {
    local name=$1 shown=$2 output
    shift 2
    check_event "$phase" "$name" run
    if output=$("$@" 2>&1); then
      check_event "$phase" "$name" pass
    else
      failed=1
      check_event "$phase" "$name" fail
      printf '### Falhou: %s\n%s\n' "$shown" "$(tail -n "$FEEDBACK_LINES" <<<"$output")" >>"$report"
    fi
  }
  # A manual edit of package.json leaves the lock behind, and an upgrade may
  # leave a peer out of range: both only show up on the deploy.
  if [[ $when == always && -f package-lock.json && -n $(git status --porcelain -- package.json package-lock.json) ]]; then
    check dependencias 'npm ls e npm ci --dry-run' check_dependencies
  fi
  [[ $when != always ]] || check libs-sem-uso 'libs sem uso' node "$DEPS_TOOL" unused "$RUN_DIR/unused-before.txt"
  for ((i = 0; i < ${#CHECKS[@]}; i += 4)); do
    command=${CHECKS[i + 3]}
    if [[ ${CHECKS[i + 1]} == "$when" ]] && has_change_in "$when" "${CHECKS[i + 2]}"; then
      check "${CHECKS[i]}" "$command" run_command "$command"
    fi
  done
  return "$failed"
}

# What the reviewer does not have to run again. Read from the same rules as
# run_checks, so it also holds for a review that was resumed.
checks_summary() {
  local phase=$1 i command passed='' skipped='' later=''
  for ((i = 0; i < ${#CHECKS[@]}; i += 4)); do
    command=${CHECKS[i + 3]}
    if ! has_change_in "${CHECKS[i + 1]}" "${CHECKS[i + 2]}"; then
      skipped+="- \`$command\`"$'\n'
    elif [[ ${CHECKS[i + 1]} == always ]]; then
      passed+="- \`$command\`"$'\n'
    elif is_last_phase "$phase"; then
      later+="- \`$command\`"$'\n'
    else
      skipped+="- \`$command\`"$'\n'
    fi
  done
  [[ -z $passed ]] || printf '\n\nChecagens que já passaram neste mesmo código:\n\n%s' "${passed%$'\n'}"
  [[ -z $skipped ]] || printf '\n\nChecagens que não rodaram nesta fase:\n\n%s' "${skipped%$'\n'}"
  [[ -z $later ]] || printf '\n\nChecagens que rodam depois da sua aprovação:\n\n%s' "${later%$'\n'}"
  [[ -n $passed$skipped$later ]] || printf '\n\nO projeto não tem checagens: rode os testes da fase.'
}

check_dependencies() {
  npm ls --depth=0 && npm ci --dry-run --ignore-scripts --no-audit --no-fund
}

has_new_test() {
  if phase_section "$1" | grep -q 'Exceção aprovada'; then
    [[ -n $(git status --porcelain) ]]
  else
    git status --porcelain --untracked-files=all | grep -qE '\.(spec|e2e-spec|test)\.([cm]?[jt]s|[jt]sx)$'
  fi
}

phase_done() {
  phase_on HEAD "$1"
}

# What the user wrote in the menu, after the phase failed.
guidance_for() {
  [[ -n ${RALPH_GUIDANCE:-} && $1 == "$NEXT_PHASE" ]] || return 0
  printf '\n\nOrientação do usuário para esta fase, dada depois do documento. Onde os dois divergem, vale a orientação:\n\n%s' "$RALPH_GUIDANCE"
}

# implement_phase <phase> <attempt> <feedback>
implement_phase() {
  local n=$1 attempt=$2 feedback=$3 prompt result unconfirmed
  log "Fase $n, tentativa $attempt de $LAST_ATTEMPT: implementando."
  prompt="$RULES_PROMPT

Documento de fases: $DOC
Fase a implementar: $n"
  if ((resumed)); then
    prompt+="

Esta fase foi interrompida e está sendo retomada. O trabalho feito até aqui continua nos arquivos: confira o que já existe antes de escrever."
    [[ $(resume_field isSpecChanged) != true ]] || prompt+=" A fase mudou no documento depois disso: vale o texto atual."
  fi
  prompt+=$(guidance_for "$n")
  [[ -z $feedback ]] || prompt+="

A tentativa anterior foi reprovada. O trabalho dela continua nos arquivos. Corrija:

$feedback"
  unconfirmed=$(node "$RESUME_TOOL" unconfirmed "$DOC" "$n" 2>/dev/null)
  [[ -z $unconfirmed ]] || prompt+="

Tarefas a confirmar. Foram dadas como prontas, mas a fase não foi aprovada. Confira cada uma:

$unconfirmed"

  result=$RUN_DIR/fase-$n-tentativa-$attempt.json
  run_agent "$result" implement "$attempt" "$prompt" ${allowed[@]+"${allowed[@]}"}
  jq -r '.result // empty' "$result" >"$RUN_DIR/fase-$n-relatorio.md"
  if grep -q '^RALPH_BLOCKED:' "$RUN_DIR/fase-$n-relatorio.md"; then
    die "fase $n bloqueada: $(grep -m1 '^RALPH_BLOCKED:' "$RUN_DIR/fase-$n-relatorio.md")"
  fi
  # Kept out of the commit, and here so that a resumed loop can describe the
  # work of earlier runs.
  mkdir -p .ralph/reports
  grep -v '^RALPH-TASK' "$RUN_DIR/fase-$n-relatorio.md" >"$(report_file "$n")"
  check_guards
}

# commit_phase <phase>
commit_phase() {
  local n=$1 recorded=0
  adopt_checks
  # Versioned documents go in the commit of the phase; written after it, they
  # would leave changes behind and stop the next feature.
  if has_versioned_documents; then
    record_delivery "$n"
    recorded=1
  fi
  hold_interrupt
  git add -A && git commit -q -m "$(commit_subject "$n")" || die "o commit da fase $n falhou."
  printf '%s#%s\t%s\n' "$DOC" "$n" "$(git log -1 --format='%at %s')" >>"$LEDGER"
  RESUME_STEP=''
  ((recorded)) || record_delivery "$n"
  freeze_document
  mark_installed
  log "Fase $n: commitada."
  phase_event "$n" done
  node "$RESUME_TOOL" forget "$DOC" "$n"
  PHASE_N=''
  release_interrupt
}

run_phase() {
  local n=$1 attempt used first=1 step=implement feedback='' result verdict command resumed=0
  local -a allowed
  PHASE_N=$n
  DEPS=$(listed_deps "$n" aprovadas)
  REMOVABLE=$(listed_deps "$n" removidas)
  allowed=()
  [[ -z $DEPS ]] || allowed+=('npm install')
  [[ -z $REMOVABLE ]] || allowed+=('npm uninstall')
  while read -r command; do
    [[ -z $command ]] || allowed+=("$command")
  done <<<"$(approved_evals "$n")"

  if [[ $n == "$NEXT_PHASE" && -n $(resume_field step) ]]; then
    resumed=1
    step=$(resume_field step)
    feedback=$(resume_field feedback)
    first=$(resume_field attempt)
    # The user ran it again: the phase gets all its attempts.
    ((first <= MAX_ATTEMPTS)) || first=1
    cp .ralph/baseline/{deps,unused}-before.txt "$RUN_DIR/"
    phase_report "$n" >"$RUN_DIR/fase-$n-relatorio.md"
  else
    snapshot_dependencies "$RUN_DIR"
  fi
  LAST_ATTEMPT=$MAX_ATTEMPTS
  # Tried again in the same run, from the menu: it gets all the attempts, and the count goes on.
  used=$(node "$RESUME_TOOL" used "$DOC" "$n" 2>/dev/null)
  if ((${used:-0} > 0)); then
    first=$((used + 1))
    LAST_ATTEMPT=$((used + MAX_ATTEMPTS))
  fi
  HARNESS_HASH=$(harness_hash)
  PROTECTED_HASH=$(protected_hash)

  for ((attempt = first; attempt <= LAST_ATTEMPT; attempt++)); do
    wait_if_paused
    phase_event "$n" running "$attempt" "$(spec_hash "$n")"
    RESUME_STEP=$step
    save_work

    if [[ $step == implement ]]; then
      implement_phase "$n" "$attempt" "$feedback"
      step=checks RESUME_STEP=checks
      save_work
    else
      # A rule may have changed since the work was saved.
      check_guards
    fi

    find_new_checks
    if [[ $step == checks ]]; then
      log "Fase $n: conferindo."
      if ! run_checks "$n" "$RUN_DIR/fase-$n-checagens-$attempt.md" always; then
        feedback=$(cat "$RUN_DIR/fase-$n-checagens-$attempt.md")
        rejected_event "$n" checks "$RUN_DIR/fase-$n-checagens-$attempt.md"
        log "Fase $n: checagens falharam."
        step=implement
        continue
      fi
      if ! has_new_test "$n"; then
        feedback='Não há teste novo ou alterado que comprove a fase.'
        rejected_event "$n" no-test
        log "Fase $n: sem teste."
        step=implement
        continue
      fi
      RESUME_STEP=review
      step=review
      save_work
    fi

    if [[ $step == review ]]; then
      wait_if_paused
      log "Fase $n: revisando."
      result=$RUN_DIR/fase-$n-revisao-$attempt.json
      check_event "$n" revisor run
      run_agent "$result" review "$attempt" "Revise a fase $n do documento $DOC.$(checks_summary "$n")$(guidance_for "$n")"
      check_guards
      verdict=$(jq -r '.result // empty' "$result" | grep -m1 -v '^[[:space:]]*$')
      if [[ $verdict != APROVADO ]]; then
        check_event "$n" revisor fail
        feedback=$(jq -r '.result // empty' "$result")
        rejected_event "$n" review "$result"
        log "Fase $n: reprovada pelo reviewer."
        step=implement
        continue
      fi
      check_event "$n" revisor pass
    fi

    if is_last_phase "$n"; then
      if has_final_checks; then
        RESUME_STEP=final
        save_work
        log "Fase $n: checagens finais."
        if ! run_checks "$n" "$RUN_DIR/fase-$n-checagens-finais-$attempt.md" last-phase; then
          feedback=$(cat "$RUN_DIR/fase-$n-checagens-finais-$attempt.md")
          rejected_event "$n" checks "$RUN_DIR/fase-$n-checagens-finais-$attempt.md"
          log "Fase $n: checagens finais falharam."
          step=implement
          continue
        fi
        check_guards
      fi
      LAST_CHECKS_DONE=1
    fi

    commit_phase "$n"
    # After the last one comes the end of the feature.
    is_last_phase "$n" || notify phase.completed
    return 0
  done
  die "a fase $n falhou $MAX_ATTEMPTS vezes. O código ficou guardado."
}

# --- description and pull request -----------------------------------------------

phase_title() {
  grep -m1 -E "^## Fase $1([^0-9]|$)" "$(doc_file)" | sed -E "s/^## Fase $1[: ]*//"
}

report_file() {
  printf '.ralph/reports/%s-%s.md\n' "$(feature_name)" "$1"
}

phase_report() {
  [[ ! -f $(report_file "$1") ]] || cat "$(report_file "$1")"
}

# commit_subject <phase>: the "Commit:" line of the phase.
commit_subject() {
  local subject
  subject=$(phase_section "$1" | grep -m1 '^Commit:' | grep -oE '`[^`]+`' | tr -d '`' || true)
  printf '%s\n' "${subject:-feat($(feature_name)): $(phase_title "$1")}"
}

# Title and description of what the branch delivers: kept in the local branch
# description and used by the pull request.
describe_branch() {
  local title n items new_deps migrations variables
  title=$(grep -m1 '^# ' "$(doc_file)" | sed -E 's/^# (Fases: )?//')
  PR_TITLE="feat: ${title:-$(basename "$DOC" .md)}"

  new_deps=$(comm -13 <(node "$DEPS_TOOL" snapshot "$BASE_BRANCH" | sort) \
    <(node "$DEPS_TOOL" snapshot | sort) | sed -E 's/^package\.json //; s/\t/ /')
  migrations=$(git diff --name-only --diff-filter=A "$BASE_BRANCH...HEAD" -- supabase/migrations prisma/migrations | awk -F/ '{print $3}' | sort -u)
  variables=$(git diff "$BASE_BRANCH...HEAD" -- .env.example | sed -nE 's/^\+([A-Z][A-Z0-9_]*)=.*/\1/p')

  {
    printf '## O que foi feito\n'
    for n in "${PHASES[@]}"; do
      printf '\n### %s\n\n' "$(phase_title "$n")"
      phase_report "$n" | awk '/^#+ /{ on = /O que foi feito/; next } on'
    done

    printf '\n## Dependências\n\n'
    [[ -z $new_deps ]] || sed 's/^/- lib nova ou atualizada: /' <<<"$new_deps"
    [[ -z $migrations ]] || sed 's/^/- migration a aplicar: /' <<<"$migrations"
    [[ -z $variables ]] || sed 's/^/- variável de ambiente nova: /' <<<"$variables"
    [[ -n $new_deps$migrations$variables ]] || printf -- '- Nenhuma lib, migration ou variável nova.\n'

    printf '\n## Pontos de atenção\n\n'
    items=$(for n in "${PHASES[@]}"; do
      ! phase_section "$n" | grep -q 'Exceção aprovada' || printf -- '- %s: sem teste automatizado, confira à mão.\n' "$(phase_title "$n")"
      phase_report "$n" | awk '/^#+ /{ on = /Pontos de atenção/; next } on && NF'
    done)
    printf '%s\n' "${items:-- Nenhum registrado.}"

    # Resumed only to open the pull request, no agent ran.
    printf '\n%s\n' "${SIGNATURES:-$(agent_field signature)}"
  } >"$RUN_DIR/pr.md"

  git config "branch.$branch.description" "$PR_TITLE

$(cat "$RUN_DIR/pr.md")"
  log "Título e descrição da branch em $RUN_DIR/pr.md"
}

open_pull_request() {
  local diff url secret='(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY)'
  diff=$(git diff "$BASE_BRANCH...HEAD") || die "não consegui comparar com $BASE_BRANCH."
  if grep -qE "^\+(.*[^A-Za-z0-9])?$secret" <<<"$diff" || grep -qE "(^|[^A-Za-z0-9])$secret" "$RUN_DIR/pr.md"; then
    die "o diff ou a descrição parece conter um segredo: push cancelado."
  fi
  if git diff --name-only "$BASE_BRANCH...HEAD" | grep -qE '(^|/)\.env($|\.(local|production)$)'; then
    die "o diff contém um arquivo .env: push cancelado."
  fi
  git push -u origin "$branch" || die "o push falhou."
  url=$(gh pr create --base "$BASE_BRANCH" --head "$branch" \
    --title "$PR_TITLE" --body-file "$RUN_DIR/pr.md") || die "não consegui abrir o PR."
  printf '%s\n' "$url"
  # For the notification, which in a roadmap comes from another process.
  url=$(grep -oE 'https://[^[:space:]]+/pull/[0-9]+' <<<"$url" | tail -n 1)
  [[ -z $url ]] || git config "branch.$branch.ralphPr" "$url" || log "aviso: não consegui guardar o link do PR."
}

# --- main -----------------------------------------------------------------------

printf '%s\n' "$RUN_DIR" >.ralph/current
# The roadmap says it once, for every feature.
if [[ ${RALPH_IN_ROADMAP:-} != 1 ]]; then
  warning=$(node "$WEBHOOK_TOOL")
  [[ -z $warning ]] || log "aviso: $warning"
fi
phases=$(node "$DOCUMENT_TOOL" "$(doc_file)") || die "não consegui ler as fases do documento."
freeze_document
event run --arg doc "$DOC" --argjson max "$MAX_ATTEMPTS" --argjson phases "$phases" \
  '{doc: $doc, maxAttempts: $max, phases: $phases}'

[[ -z $NEXT_PHASE ]] || notify run.started '' "$DOC"

LAST_CHECKS_DONE=0
for n in "${PHASES[@]}"; do
  if phase_done "$n"; then
    log "Fase $n: já commitada, pulando."
    phase_event "$n" skipped
    continue
  fi
  run_phase "$n"
done

# The last phase came from an earlier run: its checks run again on the final code.
if ((LAST_CHECKS_DONE == 0)); then
  for ((i = 0; i < ${#CHECKS[@]}; i += 4)); do
    [[ ${CHECKS[i + 1]} == last-phase ]] && has_change_in last-phase "${CHECKS[i + 2]}" || continue
    log "Checagem final: ${CHECKS[i]}."
    run_command "${CHECKS[i + 3]}" >>"$RUN_DIR/checagens-finais.log" 2>&1 ||
      die "a checagem ${CHECKS[i]} falhou no fim. Nenhum PR foi aberto."
  done
fi

PHASE_N=''
finish_run success "Concluído: ${#PHASES[@]} fases."
describe_branch
((OPEN_PR == 0)) || open_pull_request

log "Concluído: ${#PHASES[@]} fases."
notify run.completed '' "$DOC"
