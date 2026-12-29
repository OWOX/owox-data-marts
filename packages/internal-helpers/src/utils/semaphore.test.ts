import { Semaphore } from './semaphore.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

describe('Semaphore', () => {
  it('gives a released slot to the waiting job, not to a job that arrives at that moment', async () => {
    const semaphore = new Semaphore(1);
    let active = 0;
    let maxActive = 0;
    const job = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await tick();
      active--;
    };
    let release = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));

    const first = semaphore.run(() => gate);
    const waiting = semaphore.run(job);
    const arriving = gate.then(() => semaphore.run(job));
    release();
    await Promise.all([first, waiting, arriving]);

    expect(maxActive).toBe(1);
    expect(active).toBe(0);
  });

  it('releases the slot of a job that fails', async () => {
    const semaphore = new Semaphore(1);

    await expect(semaphore.run(() => Promise.reject(new Error('failed')))).rejects.toThrow(
      'failed'
    );
    await expect(semaphore.run(() => Promise.resolve('next'))).resolves.toBe('next');
  });
});
