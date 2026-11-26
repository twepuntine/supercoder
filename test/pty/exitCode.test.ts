import { describe, expect, it } from 'vitest';
import { exitCodeOf } from '../../src/pty/runner.js';

describe('exitCodeOf', () => {
  it('passes a normal exit code through', () => {
    expect(exitCodeOf({ exitCode: 0 })).toBe(0);
    expect(exitCodeOf({ exitCode: 3 })).toBe(3);
    expect(exitCodeOf({ exitCode: 0, signal: 0 })).toBe(0);
  });
  it('reports a command killed by a signal as a failure, shell style', () => {
    expect(exitCodeOf({ exitCode: 0, signal: 2 })).toBe(130); // Ctrl-C
    expect(exitCodeOf({ exitCode: 0, signal: 15 })).toBe(143);
    expect(exitCodeOf({ exitCode: 0, signal: 9 })).toBe(137);
  });
});
