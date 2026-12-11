import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkQueue } from '../src/queue.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
test('queue is bounded, cancellations release slots and errors do not block later work', async () => {
  let finish; let drops = 0; let errors = 0;
  const order = [];
  const queue = new WorkQueue({ max: 3, onError: () => { errors += 1; } });
  queue.add(() => new Promise(resolve => { finish = resolve; }), { key: 'running' });
  queue.add(() => order.push('cancelled'), { key: 'opt-out', onDrop: () => { drops += 1; } });
  queue.add(() => { throw new Error('test'); });
  assert.equal(queue.add(() => {}, { onDrop: () => { drops += 1; } }), false);
  queue.cancel('opt-out');
  assert.equal(drops, 2);
  queue.add(() => order.push('survived'));
  await tick(); finish();
  await tick(); await tick();
  assert.equal(errors, 1);
  assert.deepEqual(order, ['survived']);
  assert.equal(queue.size, 0);
  queue.close();
  assert.equal(queue.add(() => {}), false);
});
