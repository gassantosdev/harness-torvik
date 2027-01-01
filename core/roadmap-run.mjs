// The execution of a roadmap, one feature at a time.
//
// Each feature gets its own branch. A new branch starts from the last feature
// delivered and not merged yet (or from the base branch), so the roadmap with
// the status of the previous ones travels along. Merge in roadmap order.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { stopOrphanAgent } from './agent-process.mjs';
import { loadConfig, toMs } from './config.mjs';
import { isApproved, originalOf, specPaths } from './document.mjs';
import { featureReason, saveFeatureStatus, savePlan } from './history.mjs';
import { isolate } from './isolation.mjs';
import { deliveredText, LeftOut } from './left-out.mjs';
import { nameFromFile } from './names.mjs';
import { notify } from './notifications.mjs';
import { ask } from './questions.mjs';
import { collect, unfinishedMigrations } from './resume.mjs';
import { chooseParent, committedPhases, inspect, loadRoadmap, namesInView, planOf, statusTable } from './roadmap-index.mjs';
import { announceStart } from './run-start.mjs';
import { claimRun, endRun, STOPPED_BY_USER } from './runs.mjs';
import { notificationWarning } from './webhook.mjs';
import { clean, committedSince, git, isDirty, saveWork, setAside, tryGit, uncommitted } from './workpoint.mjs';

const LOOP = path.join(import.meta.dirname, 'loop.sh');
/** Specifications for the next branch. loop.sh copies them there and deletes this folder. */
const CARRIED = '.ralph/specs';
/** Exit code of loop.sh for errors that stop every feature: quota, budget. */
const FATAL = 3;

const log = (text) => console.log(`[roadmap] ${text}`);
const nextPhaseOf = (row) => row.phases.find((n) => !committedPhases('HEAD', row.doc)(n));

/** Git knows what was delivered: without the database the roadmap goes on. */
function tryToSave(action) {
  try {
    return action();
  } catch (error) {
    console.error(`[roadmap] aviso: o banco não registrou esta etapa: ${error.message}`);
    return null;
  }
}

class RoadmapRun {
  /** Name of each feature already handled: delivered, failed, blocked or unapproved. */
  settled = new Map();
  /** Branch of each delivered feature that is not in the base yet. */
  unmerged = new Map();
  /** Names in the panel. One that is delivered during the run stays until its end. */
  shown = new Set();
  /** The branch in the folder, when its feature was left without being delivered. */
  left = null;
  failedInRow = 0;
  isOver = false;
  isInterrupted = false;
  budgetId = `roadmap-${Date.now()}`;
  base = process.env.RALPH_BASE_BRANCH;
  tip = this.base;
  // From the menu at the end of the previous run: { name: { action, guidance } }.
  decisions = JSON.parse(process.env.RALPH_DECISIONS || '{}');

  leftOut = new LeftOut();

  constructor(roadmap, extraArgs, runId) {
    Object.assign(this, { roadmap, extraArgs, runId });
    const { onFailure } = loadConfig();
    this.countdownMs = toMs(onFailure.countdown);
    this.maxFailedInRow = onFailure.maxFailedInRow;
  }

  async run() {
    isolate(loadConfig());
    const warning = notificationWarning();
    if (warning) log(`aviso: ${warning}`);
    this.rows = loadRoadmap(this.roadmap);
    this.collectLeftovers();
    mkdirSync('.ralph', { recursive: true });
    this.savePlan();
    await announceStart(this);
    for (let row = this.nextRow(); row && !this.isOver; row = this.nextRow()) await this.handle(row);

    const failed = this.namesOf('failed');
    const blocked = this.namesOf('blocked');
    console.log(`\n${statusTable(this.roadmap, this.rows, this.base, { failed, blocked, shown: this.shown })}`);
    if (this.isOver) log('Execução interrompida. Rode de novo para continuar.');
    return this.problem();
  }

  namesOf(...states) {
    return [...this.settled].filter(([, state]) => states.includes(state)).map(([name]) => name);
  }

  savePlan() {
    const plan = planOf(this.rows, this.base);
    const delivered = new Set(plan.filter(({ status }) => status === 'done').map(({ name }) => name));
    for (const name of namesInView(this.rows, (row) => delivered.has(row.name))) this.shown.add(name);
    const inView = plan.filter(({ name }) => this.shown.has(name));
    tryToSave(() => savePlan(this.runId, inView, Number(process.env.RALPH_MAX_ATTEMPTS)));
  }

  saveStatus(row, status, reason) {
    tryToSave(() => saveFeatureStatus(this.runId, originalOf(row.doc), status, reason));
  }

  /** A run that was killed, or a document run on its own, leaves its files behind. */
  collectLeftovers() {
    stopOrphanAgent();
    if (!isDirty(specPaths(this.roadmap))) return;
    const doc = tryGit('config', '--get', `branch.${git(['branch', '--show-current'])}.ralphDoc`);
    const row = this.rows.find((item) => originalOf(item.doc) === doc);
    const phase = row && nextPhaseOf(row);
    if (!phase || process.env.RALPH_RESTART === '1')
      throw new Error('há mudanças não commitadas. Commite, guarde ou descarte antes.');
    collect(this.runId, doc, phase);
  }

  /** Reads the roadmap again: the user may have changed what comes next. */
  nextRow() {
    try {
      const rows = loadRoadmap(this.roadmap);
      const indexOf = (list) => JSON.stringify(list.map(({ number, name, deps }) => [number, name, deps]));
      const isChanged = indexOf(rows) !== indexOf(this.rows);
      this.rows = rows;
      if (isChanged) {
        log('O roadmap mudou: seguindo a lista nova.');
        this.savePlan();
        for (const row of rows) {
          const state = this.settled.get(row.name);
          if (state === 'failed') this.saveStatus(row, 'failed');
          else if (state && state !== 'delivered') this.saveStatus(row, 'blocked');
        }
      }
    } catch (error) {
      log(`aviso: não consegui ler o roadmap de novo, seguindo a lista anterior: ${error.message}`);
    }
    return this.rows.find(({ name }) => !this.settled.has(name));
  }

  depsOf(row) {
    return row.deps.map((dep) => this.rows.find(({ number }) => number === dep).name);
  }

  async handle(row) {
    const info = inspect(row, this.base);
    if (info.state === 'merged' || info.state === 'delivered') {
      if (info.state === 'delivered') this.keepBranch(row, info.branch);
      this.settled.set(row.name, 'delivered');
      log(`${row.title}: já entregue, pulando.`);
      return;
    }
    const missing = this.depsOf(row).filter((name) => this.settled.get(name) !== 'delivered');
    if (missing.length > 0) {
      this.leftOut.follow(row, missing);
      this.block(row, `bloqueada, depende de ${row.deps.join(', ')}.`);
      return;
    }
    const parent = this.parentOf(row, info);
    if (!parent) {
      this.block(row, 'faça o merge das dependências antes.');
      return;
    }
    if (!(await this.waitApproval(row))) return;
    await this.deliver(row, parent);
  }

  block(row, reason, state = 'blocked') {
    this.settled.set(row.name, state);
    this.saveStatus(row, 'blocked', reason);
    log(`${row.title}: ${reason}`);
  }

  keepBranch(row, branch) {
    this.tip = branch;
    this.unmerged.set(row.name, branch);
  }

  /** A resumed branch keeps the parent it was created from. */
  parentOf(row, { branch }) {
    return (
      (branch && tryGit('config', '--get', `branch.${branch}.ralphBase`)) ||
      chooseParent(this.tip, this.depsOf(row).map((name) => this.unmerged.get(name)).filter(Boolean))
    );
  }

  async ask(row, question, isSettled) {
    const doc = originalOf(row.doc);
    const message = tryToSave(() => featureReason(this.runId, doc));
    // Not awaited: the countdown and the keys must not wait for the network.
    const notified = notify(this.runId, 'answer.waiting', { doc, kind: question.kind, message, until: Date.now() + this.countdownMs });
    try {
      return await ask(
        this.runId,
        { doc, countdownMs: this.countdownMs, ...question },
        { isSettled, isInterrupted: () => this.isInterrupted },
      );
    } catch (error) {
      log(`aviso: não consegui perguntar, seguindo sem resposta: ${error.message}`);
      return { answer: 'none' };
    } finally {
      await notified;
    }
  }

  async waitApproval(row) {
    const isReady = () => existsSync(row.doc) && isApproved(readFileSync(row.doc, 'utf8'));
    if (isReady()) return true;
    if (this.leftOut.take(row)) {
      this.block(row, 'ficou de fora, ainda sem a sua aprovação.', 'unapproved');
      return false;
    }
    const reason = `não está aprovada. Escreva "**Status:** aprovada" no topo de ${row.doc}.`;
    this.saveStatus(row, 'blocked', reason);
    log(`${row.title}: ${reason}`);
    const { answer } = await this.ask(row, { kind: 'approval' }, isReady);
    if (answer === 'continue') {
      log(`${row.title}: aprovada.`);
      return true;
    }
    this.block(row, reason, 'unapproved');
    this.isOver = answer === 'exit';
    return false;
  }

  async deliver(row, parent) {
    let decision = this.decisions[row.name] ?? { action: process.env.RALPH_RESTART === '1' ? 'restart' : 'continue' };
    if (decision.action === 'skip') {
      this.settled.set(row.name, 'failed');
      this.saveStatus(row, 'failed');
      log(`${row.title}: pulada a seu pedido.`);
      return;
    }
    this.carrySpecs(parent);
    for (;;) {
      log(`${row.number}/${this.rows.length} ${row.title}: a partir de ${parent}.`);
      this.saveStatus(row, 'running');
      const { status, signal } = this.runLoop(row, parent, decision);
      if (status === 0) {
        this.settled.set(row.name, 'delivered');
        this.saveStatus(row, 'done');
        this.keepBranch(row, git(['branch', '--show-current']));
        this.failedInRow = 0;
        await notify(this.runId, 'feature.completed', { doc: originalOf(row.doc) });
        return;
      }
      // Everything is saved before anybody is asked.
      this.settled.set(row.name, 'failed');
      this.saveStatus(row, 'failed');
      const phase = nextPhaseOf(row);
      this.putAway(row, phase);
      decision = await this.decide(row, phase, status === FATAL || Boolean(signal));
      if (!decision) {
        this.left = originalOf(row.doc);
        return;
      }
    }
  }

  /** What the user wrote while a feature failed must not stay in the branch of that feature. */
  carrySpecs(parent) {
    rmSync(CARRIED, { recursive: true, force: true });
    if (!this.left) return;
    const paths = specPaths(this.roadmap);
    const files = new Set([...committedSince(parent, paths).filter((file) => file !== this.left), ...uncommitted(paths)]);
    for (const file of files) {
      if (!existsSync(file)) continue;
      mkdirSync(path.dirname(path.join(CARRIED, file)), { recursive: true });
      copyFileSync(file, path.join(CARRIED, file));
    }
    this.left = null;
  }

  runLoop(row, parent, { action, guidance }) {
    return spawnSync('bash', [LOOP, row.doc, ...this.extraArgs], {
      stdio: 'inherit',
      env: {
        ...process.env,
        RALPH_IN_ROADMAP: '1',
        TORVIK_RUN_ID: String(this.runId),
        RALPH_BASE_BRANCH: parent,
        RALPH_BRANCH: 'base',
        RALPH_ROADMAP: this.roadmap,
        RALPH_BUDGET_ID: this.budgetId,
        RALPH_RESTART: action === 'restart' ? '1' : '',
        RALPH_GUIDANCE: guidance ?? '',
      },
    });
  }

  /** How to try the feature again, or null to leave it. */
  async decide(row, phase, isFatal) {
    this.failedInRow += 1;
    if (isFatal || this.failedInRow >= this.maxFailedInRow) {
      if (!isFatal && this.maxFailedInRow > 1) log(`${this.failedInRow} falhas seguidas: encerrando.`);
      this.isOver = true;
      return null;
    }
    // With nothing else to run there is no reason to wait: the panel asks at the end.
    if (!this.hasIndependent()) return null;
    const migrations = tryToSave(() => unfinishedMigrations(this.runId, originalOf(row.doc), phase)) ?? [];
    const notice = migrations.length > 0 ? `A fase criou migration, que pode já estar no banco local:\n${migrations.join('\n')}` : null;
    log(`${row.title}: esperando a sua decisão no painel (tvk watch).`);
    const { answer, guidance } = await this.ask(row, { kind: 'failure', notice });
    if (answer === 'exit') {
      if (this.isInterrupted) this.saveStatus(row, 'failed', STOPPED_BY_USER);
      this.isOver = true;
    }
    if (['exit', 'skip', 'none'].includes(answer)) {
      log(answer === 'none' ? 'Sem resposta: seguindo adiante.' : `Resposta: ${answer === 'exit' ? 'sair' : 'pular'}.`);
      return null;
    }
    // The user took care of this failure.
    this.failedInRow -= 1;
    return { action: answer, guidance };
  }

  hasIndependent() {
    const lost = new Set(this.namesOf('failed', 'blocked', 'unapproved'));
    return this.rows.some((row) => {
      if (lost.has(row.name) || this.settled.has(row.name)) return false;
      if (!this.leftOut.isExpected(row) && !this.depsOf(row).some((name) => lost.has(name))) return !['merged', 'delivered'].includes(inspect(row, this.base).state);
      lost.add(row.name);
      return false;
    });
  }

  /** The unfinished work must not mix with the next feature. The next run resumes it. */
  putAway(row, phase) {
    // What the user wrote in the specifications meanwhile is for the next feature.
    const giveBack = setAside(specPaths(this.roadmap));
    try {
      if (!isDirty()) return;
      collect(this.runId, originalOf(row.doc), phase);
      log(`${row.title}: trabalho incompleto guardado. A próxima execução continua dele.`);
    } catch {
      // It broke a rule, or the database failed: kept, but not resumed.
      const ref = `refs/torvik/${row.name}/parado-${Date.now()}`;
      clean(saveWork(ref));
      log(`${row.title}: trabalho incompleto guardado em ${ref}, sem retomada automática.`);
    } finally {
      giveBack();
    }
  }

  /** Its row may have been taken out during the run. */
  titleOf(name) {
    return this.rows.find((row) => row.name === name)?.title ?? nameFromFile(name);
  }

  /** Null when everything was delivered. `text` is for the screen, and `notice` for the notification. */
  problem() {
    const failed = this.namesOf('failed');
    const name = failed.at(-1) ?? this.leftOut.except(this.namesOf('unapproved'))[0];
    if (!name) {
      const text = 'O roadmap terminou com pendências.';
      return this.leftOut.except(this.namesOf('blocked')).length > 0 ? { text, notice: { message: text } } : null;
    }
    const row = this.rows.find((item) => item.name === name);
    const doc = row ? originalOf(row.doc) : null;
    const message = (doc && tryToSave(() => featureReason(this.runId, doc))) ?? 'não foi entregue.';
    const note = failed.length > 1 ? `Falharam: ${failed.map((item) => this.titleOf(item)).join(', ')}.` : null;
    return { text: note ?? `${this.titleOf(name)}: ${message}`, notice: { doc, message, note } };
  }

  /** Null before the roadmap was read. */
  delivered() {
    if (!this.rows) return null;
    const rows = this.rows.filter(({ name }) => this.shown.has(name));
    return { done: rows.filter(({ name }) => this.settled.get(name) === 'delivered').length, total: rows.length };
  }
}

/** `tvk` registers the run before calling the script. */
export async function runRegistered(roadmap, extraArgs) {
  const runId = Number(process.env.TORVIK_RUN_ID) || claimRun(process.cwd(), roadmap, process.pid);
  let end = ['failure', 'O roadmap parou com um erro.'];
  let notice = null;
  let run = null;
  try {
    run = new RoadmapRun(roadmap, extraArgs, runId);
    // It reaches loop.sh too: wait for it, so that the summary is still printed.
    process.on('SIGINT', () => (run.isInterrupted = true));
    const problem = await run.run();
    end = problem ? ['failure', problem.text] : ['success', run.leftOut.endText()];
    notice = problem?.notice ?? { message: deliveredText(run) };
    return problem ? 1 : 0;
  } catch (error) {
    end = ['failure', error.message];
    throw error;
  } finally {
    tryToSave(() => endRun(runId, ...end));
    // The signal may still be waiting behind the loop: the message also tells.
    if (!run?.isInterrupted && !end[1].includes(STOPPED_BY_USER)) {
      const type = end[0] === 'success' ? 'run.completed' : 'run.failed';
      await notify(runId, type, { ...(notice ?? { message: end[1] }), delivered: run?.delivered() ?? null });
    }
  }
}
