#!/usr/bin/env node
import { runUpdateWorkerCli } from '../lib/update-manager.mjs';

const major = Number(String(process.versions.node || '0').split('.')[0]);
if (!Number.isFinite(major) || major < 20) {
  process.exitCode = 1;
} else {
  await runUpdateWorkerCli();
}
