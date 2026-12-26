import { describe, expect, it } from 'vitest';
import { enqueueStoryWork } from '../src/agy/background-api-utils';
import {
  beginInProcessActivity,
  getInProcessActivityCounts,
  getInProcessActivityItems,
  runWithInProcessActivity,
} from '../src/agy/update-activity';

describe('in-process update activity counters', () => {
  it('reports one blocking item per active kind and releases exactly once', async () => {
    expect(getInProcessActivityItems()).toEqual([]);
    const releaseAnalyzer = beginInProcessActivity('analyzer');
    const releaseAgain = beginInProcessActivity('analyzer');
    await runWithInProcessActivity('table-db', async () => {
      expect(getInProcessActivityCounts()).toEqual({
        analyzer: 2,
        'table-db': 1,
        'plot-plan': 0,
        'background-api': 0,
      });
      expect(getInProcessActivityItems()).toEqual([
        { id: 'process:analyzer', level: 'block', label: '手动分析器任务正在执行', source: 'process' },
        { id: 'process:table-db', level: 'block', label: '表格数据库任务正在执行', source: 'process' },
      ]);
    });
    releaseAnalyzer();
    releaseAnalyzer();
    releaseAgain();
    expect(getInProcessActivityItems()).toEqual([]);
  });

  it('counts queued external-API work from enqueue time and releases it when the task settles', async () => {
    expect(getInProcessActivityItems()).toEqual([]);
    let finishFirst!: () => void;
    const first = enqueueStoryWork(
      'story-a',
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    // Visible to the update pre-check immediately, before the task has even started.
    expect(getInProcessActivityItems().map((item) => item.id)).toEqual(['process:background-api']);
    const failing = enqueueStoryWork('story-a', async () => {
      throw new Error('boom');
    });
    // A later task consumes the failing task's queue entry, so nothing is left unhandled.
    const third = enqueueStoryWork('story-a', async () => 'ok');
    expect(getInProcessActivityCounts()['background-api']).toBe(3);

    // Let the first task start (it is queued behind a resolved promise) before finishing it.
    await new Promise<void>((resolve) => setImmediate(resolve));
    finishFirst();
    await first;
    await expect(failing).rejects.toThrow('boom');
    await expect(third).resolves.toBe('ok');
    expect(getInProcessActivityItems()).toEqual([]);
  });
});
