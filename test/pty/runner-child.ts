// Helper process for runner.int.test.ts: wraps bash with the meter on and ticks the bar.
import { runInPty } from '../../src/pty/runner.js';

const meter = process.argv[2] !== 'nometer';
const handle = runInPty({ cmd: '/bin/bash', args: ['--norc', '--noprofile'], cwd: process.cwd(), meter });
let n = 0;
const tick = setInterval(() => handle.setMeter(` METER ${++n} `), 200);
handle.setMeter(' METER 0 ');
handle.exited.then(({ exitCode }) => {
  clearInterval(tick);
  process.stdout.write(`CHILD_EXIT=${exitCode}\n`);
  process.exit(exitCode);
});
