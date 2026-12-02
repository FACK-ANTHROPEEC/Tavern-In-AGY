import { afterAll, beforeAll } from 'vitest';
import { disposeEjsSandbox, initEjsSandbox } from '../src/core/ejs-engine.js';

beforeAll(async () => {
  await initEjsSandbox();
});

afterAll(() => {
  disposeEjsSandbox();
});
