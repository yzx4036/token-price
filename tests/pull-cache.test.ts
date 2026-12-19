import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runPullCommand } from '../scripts/data/lib/pull.mjs';

/**
 * --cache-file 是「离线重建」入口：不联网、不覆盖 .cache 快照、不碰真实生成物。
 * 测试一律把生成物指到临时目录，避免污染 src/data/generated/aggregate.generated.json。
 */

const FIXTURE = 'tests/fixtures/models-dev.drift.json';

describe('pull --cache-file：从已有快照离线重建', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tp-pull-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('读快照重建生成物，结构合法且全部为 aggregate 条目', async () => {
    const out = join(dir, 'aggregate.generated.json');
    const result = await runPullCommand({ cacheFile: FIXTURE, aggregateFile: out });

    expect(result.source).toBe('cache');
    expect(result.aggregateCount).toBeGreaterThan(0);
    expect(existsSync(out)).toBe(true);

    const file = JSON.parse(readFileSync(out, 'utf8'));
    expect(file.source).toBe('models.dev');
    expect(file.entries).toHaveLength(result.aggregateCount);
    expect(file.entries.every((entry: { provenance: string }) => entry.provenance === 'aggregate')).toBe(true);
  });

  it('快照不存在时报 SNAPSHOT_MISSING，且不写生成物', async () => {
    const out = join(dir, 'aggregate.generated.json');
    await expect(runPullCommand({ cacheFile: join(dir, 'missing.json'), aggregateFile: out }))
      .rejects.toMatchObject({ code: 'SNAPSHOT_MISSING' });
    expect(existsSync(out)).toBe(false);
  });
});
