import { expect, it } from 'vitest';
import { socketAdmission } from '../../packages/execution-client/src/socket-budget';
const empty = () => ({ leases: [], connects: [], messages: [], posts: [] });
const now = 1_800_000_000_000;
it('connection leases and reconnect attempts are shared, bounded, and recover after crashes', () => {
  let s = empty() as ReturnType<typeof socketAdmission>;
  for (let n = 0; n < 8; n++) s = socketAdmission(s, { type: 'connect', id: String(n) }, now);
  expect(() => socketAdmission(s, { type: 'connect', id: '9' }, now)).toThrow(
    'WS_CONNECTION_BUDGET',
  );
  s = socketAdmission(s, { type: 'close', id: '0' }, now);
  s = socketAdmission(s, { type: 'connect', id: '9' }, now);
  expect(s.leases).toHaveLength(8);
  expect(socketAdmission(s, { type: 'connect', id: 'new' }, now + 45001).leases).toHaveLength(1);
  expect(() => socketAdmission(s, { type: 'renew', id: '1' }, now + 45001)).toThrow(
    'WS_LEASE_EXPIRED',
  );
  expect(() =>
    socketAdmission(
      { ...empty(), connects: Array(24).fill(now) },
      { type: 'connect', id: 'x' },
      now,
    ),
  ).toThrow('WS_CONNECTION_BUDGET');
});
it('counts every message and POST across connections, retaining uncertain POSTs on close', () => {
  let s = socketAdmission(empty(), { type: 'connect', id: 'a' }, now);
  s = socketAdmission(s, { type: 'connect', id: 'b' }, now);
  for (let n = 0; n < 80; n++)
    s = socketAdmission(
      s,
      { type: 'send', id: n % 2 ? 'a' : 'b', message: { method: 'post', id: n } },
      now,
    );
  expect(() =>
    socketAdmission(s, { type: 'send', id: 'a', message: { method: 'post', id: 81 } }, now),
  ).toThrow('WS_POST_BUDGET');
  s = socketAdmission(s, { type: 'close', id: 'b' }, now);
  expect(s.posts).toHaveLength(80);
  s = socketAdmission(s, { type: 'reply', id: 'a', requestId: 1 }, now);
  expect(s.posts).toHaveLength(79);
  expect(
    socketAdmission(s, { type: 'send', id: 'a', message: { method: 'post', id: 81 } }, now).posts,
  ).toHaveLength(80);
  expect(() =>
    socketAdmission(
      { ...s, messages: Array(1800).fill(now) },
      { type: 'send', id: 'a', message: { method: 'ping' } },
      now,
    ),
  ).toThrow('WS_MESSAGE_BUDGET');
  expect(
    socketAdmission(s, { type: 'send', id: 'a', message: { method: 'post', id: 81 } }, now + 15001)
      .posts,
  ).toHaveLength(1);
});
it('bounds account subscriptions, rejects duplicate subscriptions and never mutates rejected state', () => {
  let s = socketAdmission(empty(), { type: 'connect', id: 'a' }, now);
  for (let n = 0; n < 8; n++)
    s = socketAdmission(
      s,
      {
        type: 'send',
        id: 'a',
        message: { method: 'subscribe', subscription: { user: String(n) } },
      },
      now,
    );
  const before = JSON.stringify(s);
  expect(() =>
    socketAdmission(
      s,
      { type: 'send', id: 'a', message: { method: 'subscribe', subscription: { user: '9' } } },
      now,
    ),
  ).toThrow('WS_USER_BUDGET');
  expect(() =>
    socketAdmission(
      s,
      { type: 'send', id: 'a', message: { method: 'subscribe', subscription: { user: '1' } } },
      now,
    ),
  ).toThrow('WS_DUPLICATE_SUBSCRIPTION');
  expect(JSON.stringify(s)).toBe(before);
});
