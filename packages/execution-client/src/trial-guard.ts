import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import {
  addExact,
  assertTrialNotional,
  assertTrialWindow,
  assertWriteAccess,
  compareExact,
  executionActionSchema,
  multiplyExact,
} from '@stockperp/execution-domain';
import type { ExecutionWork } from './execution-work';

function runOrders(rows: readonly ExecutionWork[], account: string) {
  return rows.filter(
    (w) =>
      w.scope.network === 'mainnet' &&
      w.scope.account === account &&
      w.coin === 'BTC' &&
      w.kind === 'order' &&
      w.trial?.run === EXECUTION_PROFILE.trial!.id,
  );
}
export function assertOwnedTrialOrders(
  rows: readonly ExecutionWork[],
  account: string,
  oids: readonly (number | null)[],
) {
  const owned = runOrders(rows, account);
  if (oids.some((oid) => oid === null || !owned.some((w) => w.oid === oid && !w.trial!.closed)))
    throw new Error('TRIAL_FOREIGN_ORDER');
}
export function assertTrialCapacity(
  rows: readonly ExecutionWork[],
  amount: string,
  account: string,
  except?: string,
  now = Date.now(),
) {
  assertWriteAccess(account);
  assertTrialWindow(now);
  assertTrialNotional(amount);
  const orders = runOrders(rows, account);
  if (
    rows.some(
      (w) =>
        w.scope.account === account &&
        w.trial?.run === EXECUTION_PROFILE.trial!.id &&
        (w.trial.paused ||
          (w.id !== except && (w.state === 'unknown' || (w.trial.sent && w.state === 'sending')))),
    )
  )
    throw new Error('TRIAL_PAUSED');
  const active = orders.filter((w) => !w.trial!.closed && w.id !== except);
  if (
    active.length >= 2 ||
    compareExact(
      active.reduce((sum, w) => addExact(sum, w.trial!.notional), amount),
      '30',
    ) > 0
  )
    throw new Error('TRIAL_CAPACITY');
}

/** Bind the signed wire fields to the exact account-wide durable reservation. */
export function trialActionRows(
  rows: ExecutionWork[],
  account: string,
  input: unknown,
  nonce: number,
  expiry: number | undefined,
  sending: boolean,
) {
  assertWriteAccess(account);
  const action = executionActionSchema.parse(input);
  const trial = EXECUTION_PROFILE.trial!;
  const now = Date.now();
  if (!expiry || expiry <= now) throw new Error('TRIAL_WINDOW');
  const tasks = rows.filter(
    (w) =>
      w.scope.account === account &&
      w.scope.network === 'mainnet' &&
      w.coin === 'BTC' &&
      w.trial?.run === trial.id &&
      w.trial.nonce === nonce &&
      !w.trial.sent &&
      w.state === (sending ? 'sending' : 'checking') &&
      Math.min(w.expiresAt, w.activeUntil) > now,
  );
  if (action.type === 'order') {
    const [order] = action.orders;
    const [task] = tasks;
    if (
      !order ||
      !task ||
      tasks.length !== 1 ||
      task.kind !== 'order' ||
      action.orders.length !== 1 ||
      order.r ||
      task.trial!.asset !== order.a ||
      task.trial!.cloid !== order.c ||
      task.trial!.buy !== order.b ||
      task.trial!.price !== order.p ||
      task.trial!.size !== order.s ||
      expiry > trial.endsAt
    )
      throw new Error('TRIAL_SCOPE');
    assertTrialCapacity(rows, multiplyExact(order.p, order.s), account, task.id, now);
  } else {
    if (
      action.type !== 'cancel' ||
      tasks.length !== action.cancels.length ||
      action.cancels.some(
        (c) => !tasks.some((w) => w.kind === 'cancel' && w.oid === c.o && w.trial!.asset === c.a),
      )
    )
      throw new Error('TRIAL_FOREIGN_ORDER');
    assertOwnedTrialOrders(
      rows,
      account,
      action.cancels.map((c) => c.o),
    );
  }
  return tasks;
}
