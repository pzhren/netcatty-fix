/**
 * Supervisor snapshot serializer — turns a SupervisorSessionState into a
 * compact, token-bounded text block that any hub brain (Catty or external
 * CLI) can consume via `supervisor.get_state`. Pure function over the wire
 * types in `./supervisorTypes`; no imports from the Electron main process.
 *
 * Budget guards: tasks are capped, rounds are newest-first and capped, every
 * text field is truncated, and the whole output is clamped to `maxChars` with
 * an explicit truncation marker so the brain knows it saw a partial view.
 */

import type { SupervisorSessionState, SupervisorRound, SupervisorTask } from './supervisorTypes';

export interface SnapshotOptions {
  /** Hard character ceiling for the whole snapshot. Default 4000. */
  maxChars?: number;
  /** How many recent rounds to include (newest first). Default 8. */
  maxRounds?: number;
  /** How many tasks to include (pending first, then newest). Default 12. */
  maxTasks?: number;
}

const DEFAULT_MAX_CHARS = 4000;
const DEFAULT_MAX_ROUNDS = 8;
const DEFAULT_MAX_TASKS = 12;
const FIELD_MAX = 300;

function clampField(text: string | null | undefined, max = FIELD_MAX): string {
  if (!text) return '';
  const single = String(text).replace(/\s+/g, ' ').trim();
  return single.length > max ? `${single.slice(0, max)}…` : single;
}

function taskLine(task: SupervisorTask, index: number): string {
  return `${index + 1}. [${task.status}] ${task.id}: ${clampField(task.text, 160)}`;
}

function roundLine(round: SupervisorRound): string {
  const parts = [`#r${round.n}`];
  if (round.result) parts.push(`result=${round.result}`);
  if (round.digest) parts.push(clampField(round.digest, 160));
  else if (round.text) parts.push(`text=${clampField(round.text, 120)}`);
  return parts.join(' | ');
}

function statusLine(state: SupervisorSessionState): string {
  const parts = [`status=${state.status}`];
  if (state.halted) parts.push('halted');
  if (state.passive) parts.push('passive');
  if (state.stopReason) parts.push(`stop=${clampField(state.stopReason, 80)}`);
  return parts.join(' ');
}

function budgetLine(state: SupervisorSessionState): string {
  const roundsUsed = state.rounds.length;
  const secondsUsed = state.startedAt
    ? Math.max(0, Math.round(((state.finishedAt ?? Date.now()) - state.startedAt) / 1000))
    : 0;
  return `rounds ${roundsUsed}/${state.budget.maxRounds} · wall ${secondsUsed}/${state.budget.maxWallClockSec}s · stall ${state.budget.stallLimit} · error ${state.budget.errorLimit}`;
}

/**
 * Serialize the session state. Deterministic given the same inputs and a
 * fixed `now` (wall clock is only read when the run is still live, so tests
 * pass `finishedAt` or use archived states for stable output).
 */
export function serializeSupervisorSnapshot(
  state: SupervisorSessionState,
  options: SnapshotOptions = {},
): string {
  const maxChars = Math.max(400, options.maxChars ?? DEFAULT_MAX_CHARS);
  const maxRounds = Math.max(1, options.maxRounds ?? DEFAULT_MAX_ROUNDS);
  const maxTasks = Math.max(1, options.maxTasks ?? DEFAULT_MAX_TASKS);

  const lines: string[] = [];
  lines.push(`GOAL: ${clampField(state.goal, FIELD_MAX) || '(none)'}`);
  lines.push(`TARGET: ${clampField(state.targetLabel, 80) || '(none)'}`);
  lines.push(`STATE: ${statusLine(state)}`);
  lines.push(`BUDGET: ${budgetLine(state)}`);

  if (state.mode) lines.push(`MODE: ${state.mode}`);
  if (state.taskModel) lines.push(`TASK_MODEL: ${state.taskModel.modelId}`);

  const pending = state.tasks.filter((task) => task.status === 'pending');
  const settled = state.tasks.filter((task) => task.status !== 'pending').slice(-maxTasks);
  const tasks = [...pending.slice(0, maxTasks), ...settled];
  if (tasks.length > 0) {
    lines.push('TASKS:');
    for (const [index, task] of tasks.entries()) lines.push(taskLine(task, index));
    if (state.tasks.length > tasks.length) {
      lines.push(`(tasks truncated: showing ${tasks.length} of ${state.tasks.length})`);
    }
  } else {
    lines.push('TASKS: (empty)');
  }

  const rounds = state.rounds.slice(-maxRounds).reverse();
  if (rounds.length > 0) {
    lines.push('RECENT ROUNDS (newest first):');
    for (const round of rounds) lines.push(roundLine(round));
    if (state.rounds.length > rounds.length) {
      lines.push(`(rounds truncated: showing ${rounds.length} of ${state.rounds.length})`);
    }
  }

  const events = state.events.slice(-6);
  if (events.length > 0) {
    lines.push('RECENT EVENTS (oldest first):');
    for (const event of events) {
      lines.push(`${event.kind}/${event.actor}: ${clampField(event.text, 120)}`);
    }
  }

  const header = '=== SUPERVISOR SNAPSHOT ===';
  const body: string[] = [];
  let total = header.length + 2;
  for (const line of lines) {
    const cost = line.length + 1;
    if (total + cost > maxChars - 40) {
      body.push(`(snapshot truncated at ${maxChars} chars)`);
      break;
    }
    body.push(line);
    total += cost;
  }
  return [header, ...body].join('\n');
}

/** Count of characters a hub brain will actually receive — used by budget panels. */
export function snapshotSize(state: SupervisorSessionState, options: SnapshotOptions = {}): number {
  return serializeSupervisorSnapshot(state, options).length;
}
