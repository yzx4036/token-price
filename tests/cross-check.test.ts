import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  indexRecords,
  parseLitellmPrices,
  parseOpenRouterModels,
  runCrossCheckCommand,
} from '../scripts/data/lib/cross-check.mjs';

/**
 * cross-check 的纪律与 drift 相同：只读、默认不联网、渠道价永不进 official。
 * 测试重点是解析口径、单位换算与「同名歧义不硬判」。
 */

const openrouterPayload = {
  data: [
    {
      id: 'openai/gpt-6-sol',
      name: 'OpenAI: GPT-6 Sol',
      context_length: 1050000,
      pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000002' },
    },
    {
      id: 'openai/gpt-image-2',
      name: 'OpenAI: GPT Image 2',
      pricing: { prompt: '0.000005', completion: '0.00003' },
    },
    {
      id: 'free/model',
      name: 'Free: Model',
      pricing: { prompt: '0', completion: '0' },
    },
  ],
};

const litellmPayload = {
  sample_spec: { input_cost_per_token: 1 },
  'openai/gpt-6-sol': {
    mode: 'chat',
    input_cost_per_token: 2e-6,
    output_cost_per_token: 1e-5,
    cache_read_input_token_cost: 2e-7,
    max_input_tokens: 1050000,
  },
  'openai/text-embedding-3': {
    mode: 'embedding',
    input_cost_per_token: 2e-8,
    output_cost_per_token: 0,
  },
};

function entry(overrides: Record<string, unknown>) {
  return {
    id: 'x',
    providerId: 'openai',
    provider: 'OpenAI',
    model: 'x',
    billingCurrency: 'USD',
    reportedCurrency: 'USD',
    unit: 'per_1m_tokens',
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
    contextTokens: null,
    sourceUrl: 'https://example.com/pricing',
    provenance: 'official',
    aggregateSource: null,
    aggregateFetchedAt: null,
    verifiedAt: '2026-12-01',
    status: 'verified',
    pricingCondition: '标准',
    notes: '',
    ...overrides,
  };
}

describe('cross-check：解析与单位换算', () => {
  it('OpenRouter 每 token 字符串换算成每 1M，过滤非对话与全 0', () => {
    const records = parseOpenRouterModels(openrouterPayload);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ sourceModelId: 'openai/gpt-6-sol', input: 2, output: 10, cacheRead: 0.2 });
    expect(records[0].names).toContain('gpt-6-sol');
    expect(records[0].names).toContain('GPT-6 Sol');
  });

  it('LiteLLM 只收 chat 模式并换算成每 1M', () => {
    const records = parseLitellmPrices(litellmPayload);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ sourceModelId: 'openai/gpt-6-sol', input: 2, output: 10, cacheRead: 0.2 });
  });

  it('同名索引把多个来源记录归到同一归一化键', () => {
    const records = parseOpenRouterModels(openrouterPayload);
    const index = indexRecords(records);
    expect(index.get('gpt6sol')).toHaveLength(1);
  });
});

describe('cross-check：对拍判定', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tp-cross-'));
    writeFileSync(join(dir, 'openrouter.json'), JSON.stringify(openrouterPayload), 'utf8');
    writeFileSync(join(dir, 'litellm.json'), JSON.stringify(litellmPayload), 'utf8');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function run(entries: unknown[]) {
    return runCrossCheckCommand({
      entries,
      fx: null,
      sourceFiles: { openrouter: join(dir, 'openrouter.json'), litellm: join(dir, 'litellm.json') },
    });
  }

  it('价格一致时不报差异，并计入匹配', async () => {
    const result = await run([entry({ id: 'openai-gpt-6-sol', model: 'gpt-6-sol', inputPrice: 2, outputPrice: 10 })]);
    for (const source of result.sources) {
      expect(source.diffs).toHaveLength(0);
      expect(source.matched).toBe(1);
    }
  });

  it('超过 5% 阈值才报差异', async () => {
    const result = await run([entry({ id: 'openai-gpt-6-sol', model: 'gpt-6-sol', inputPrice: 3, outputPrice: 10 })]);
    const diffs = result.sources.flatMap((source) => source.diffs);
    expect(diffs.some((diff) => diff.field === 'input' && diff.diffPercent === 50)).toBe(true);
    expect(diffs.some((diff) => diff.field === 'output')).toBe(false);
  });

  it('聚合条目不参与对拍', async () => {
    const result = await run([entry({ id: 'agg', model: 'gpt-6-sol', provenance: 'aggregate', aggregateSource: 'models.dev' })]);
    expect(result.officialEntries).toBe(0);
    for (const source of result.sources) expect(source.matched).toBe(0);
  });

  it('同名候选价格不一致时标歧义，不硬判差异', async () => {
    writeFileSync(
      join(dir, 'openrouter.json'),
      JSON.stringify({
        data: [
          { id: 'openai/gpt-6-sol', name: 'OpenAI: GPT-6 Sol', pricing: { prompt: '0.000002', completion: '0.00001' } },
          { id: 'azure/gpt-6-sol', name: 'Azure: GPT-6 Sol', pricing: { prompt: '0.000004', completion: '0.00002' } },
        ],
      }),
      'utf8',
    );
    const result = await run([entry({ id: 'openai-gpt-6-sol', model: 'gpt-6-sol', inputPrice: 2, outputPrice: 10 })]);
    const openrouter = result.sources.find((source) => source.id === 'openrouter');
    expect(openrouter?.diffs).toHaveLength(0);
    expect(openrouter?.ambiguous).toHaveLength(1);
  });

  it('找不到同名模型时进未匹配清单', async () => {
    const result = await run([entry({ id: 'zzz', model: 'no-such-model-xyz', inputPrice: 1 })]);
    for (const source of result.sources) {
      expect(source.unmatched.map((item) => item.id)).toContain('zzz');
    }
  });

  it('人民币条目按注入的汇率折算后对拍', async () => {
    const result = await runCrossCheckCommand({
      entries: [entry({ id: 'cn', model: 'gpt-6-sol', billingCurrency: 'CNY', inputPrice: 13.42066, outputPrice: 67.1033 })],
      fx: { rate: 6.71033 },
      sourceFiles: { openrouter: join(dir, 'openrouter.json'), litellm: join(dir, 'litellm.json') },
    });
    for (const source of result.sources) expect(source.diffs).toHaveLength(0);
  });

  it('同厂商同名多档（峰谷/阶梯）不硬比，单独计数', async () => {
    const result = await run([
      entry({ id: 'tier-a', model: 'gpt-6-sol（≤32K）', inputPrice: 2, outputPrice: 10 }),
      entry({ id: 'tier-b', model: 'gpt-6-sol（≥32K）', inputPrice: 4, outputPrice: 20 }),
    ]);
    expect(result.multiTier.map((item: { id: string }) => item.id).sort()).toEqual(['tier-a', 'tier-b']);
    for (const source of result.sources) {
      expect(source.diffs).toHaveLength(0);
      expect(source.matched).toBe(0);
    }
  });
});
