import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fetchJson } from './http.mjs';
import { CliError, PATHS, ROOT, readJson, readJsonIfExists, relative } from './io.mjs';
import { normalizeModelName } from '../../../src/lib/schema.ts';

/**
 * 多源交叉核对：只读，不改任何数据文件。
 *
 * 定位与 drift 相同：拿「渠道/网关」的挂牌价对拍本站的 official 条目，用来发现
 * 「官方涨价了但站点还没更新」，以及新模型上线的信号。
 * 与 official 定价链路的边界：这些源永远不能写进 api.json，
 * 它们的价格是渠道价（可能有加价、折扣、汇率折算），不是厂商目录价。
 */

export const CROSS_CHECK_SOURCES = Object.freeze([
  Object.freeze({
    id: 'openrouter',
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/models',
    cacheFile: resolve(ROOT, '.cache/openrouter-models.json'),
  }),
  Object.freeze({
    id: 'litellm',
    label: 'LiteLLM',
    url: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json',
    cacheFile: resolve(ROOT, '.cache/litellm-prices.json'),
  }),
]);

export const CROSS_CHECK_THRESHOLD = 0.05;
export const DEFAULT_CROSS_CHECK_TIMEOUT_MS = 60000;

// 只收文本生成类；向量/图像/语音/视频/审核不是可比的 token 单价。
const NON_CHAT_MODEL = /embed|image|tts|whisper|rerank|moderation|audio|video|transcri|ocr|guard|dall|sora|lyria/i;

const PRICE_FIELDS = ['input', 'output', 'cacheRead'];

function positive(value) {
  const amount = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return amount;
}

/** 每 token 的美元价 -> 每 1M tokens；缺失或非法返回 null。 */
function toPerMillion(value) {
  const amount = positive(value);
  // 浮点误差（2e-7 * 1e6 = 0.19999999999999998）会污染对拍，统一收敛到 6 位小数。
  return amount === null ? null : Number((amount * 1_000_000).toFixed(6));
}

/** OpenRouter：pricing 全是「USD/Token」字符串，另带上下文与模态。 */
export function parseOpenRouterModels(payload) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  const records = [];
  for (const model of list) {
    const id = String(model?.id ?? '');
    if (!id || NON_CHAT_MODEL.test(id)) continue;
    const input = toPerMillion(model?.pricing?.prompt);
    const output = toPerMillion(model?.pricing?.completion);
    if (input === null || output === null) continue;
    if (input === 0 && output === 0) continue; // 免费档对横向比较无意义
    const shortId = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
    const displayName = String(model?.name ?? '').split(': ').pop() || shortId;
    records.push({
      sourceModelId: id,
      names: [shortId, displayName],
      input,
      output,
      cacheRead: toPerMillion(model?.pricing?.input_cache_read),
      contextTokens: Number.isInteger(model?.context_length) && model.context_length > 0 ? model.context_length : null,
    });
  }
  return records;
}

/** LiteLLM：字典 key 是 provider/model，值是每 token 成本字段。 */
export function parseLitellmPrices(payload) {
  const records = [];
  for (const [key, value] of Object.entries(payload ?? {})) {
    if (key === 'sample_spec') continue;
    // 只收对话模型：embedding / image / audio / rerank 等口径不同，不能混进 token 单价对拍。
    if (value?.mode !== undefined && value.mode !== 'chat') continue;
    if (NON_CHAT_MODEL.test(key)) continue;
    const input = toPerMillion(value?.input_cost_per_token);
    const output = toPerMillion(value?.output_cost_per_token);
    if (input === null || output === null) continue;
    if (input === 0 && output === 0) continue;
    const shortId = key.includes('/') ? key.slice(key.lastIndexOf('/') + 1) : key;
    records.push({
      sourceModelId: key,
      names: [shortId],
      input,
      output,
      cacheRead: toPerMillion(value?.cache_read_input_token_cost),
      contextTokens: Number.isInteger(value?.max_input_tokens) && value.max_input_tokens > 0 ? value.max_input_tokens : null,
    });
  }
  return records;
}

const PARSERS = {
  openrouter: parseOpenRouterModels,
  litellm: parseLitellmPrices,
};

/** 同名索引：一个归一化名字可能对应多条记录（不同渠道、不同版本）。 */
export function indexRecords(records) {
  const index = new Map();
  for (const record of records) {
    for (const name of record.names) {
      const key = normalizeModelName(name);
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      const bucket = index.get(key);
      if (!bucket.includes(record)) bucket.push(record);
    }
  }
  return index;
}

function toUsd(amount, currency, fx) {
  if (amount === null || amount === undefined) return null;
  if (currency === 'USD') return amount;
  if (!fx || !Number.isFinite(fx.rate) || fx.rate <= 0) return null;
  return amount / fx.rate;
}

function percent(local, remote) {
  if (remote === 0) return local === 0 ? 0 : Number.POSITIVE_INFINITY;
  return ((local - remote) / remote) * 100;
}

/** 多条同名记录在同一字段上是否一致（相对差 <= 1% 视为一致）。 */
function agreedValue(candidates, field) {
  const values = candidates.map((record) => record[field]).filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (values.length === 0) return { value: null, ambiguous: false };
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === 0 ? max !== 0 : (max - min) / Math.max(min, max) > 0.01) return { value: null, ambiguous: true };
  return { value: values[0], ambiguous: false };
}

/**
 * @param {object} options
 * @param {string} [options.entriesFile]
 * @param {Array}  [options.entries]      直接给条目（测试用），给了就不读文件
 * @param {boolean}[options.fetchSources] 允许联网抓取（默认只读本地缓存）
 * @param {Record<string,string>} [options.sourceFiles] 覆盖各源的缓存文件路径
 * @param {number} [options.timeoutMs]
 * @param {Function}[options.fetchJsonFn] 注入抓取函数（测试用）
 */
export async function runCrossCheckCommand({
  entriesFile = PATHS.apiEntries,
  entries = null,
  fetchSources = false,
  sourceFiles = {},
  timeoutMs = DEFAULT_CROSS_CHECK_TIMEOUT_MS,
  fx: injectedFx,
  fetchJsonFn = fetchJson,
} = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 1800000) {
    throw new CliError('参数 --timeout-ms 必须为 1..1800000 的整数', { code: 'BAD_ARGUMENT' });
  }
  const localEntries = entries ?? readJson(entriesFile);
  const official = localEntries.filter((entry) => entry.provenance === 'official');
  // 同一厂商同一模型名有多个档位（峰谷、阶梯、批量）时，渠道源通常只给一个价，
  // 拿它逐档比会制造假差异；这类条目一律跳过，单独计数。
  const tierCounts = new Map();
  for (const entry of official) {
    const key = `${entry.providerId}::${normalizeModelName(entry.model)}`;
    tierCounts.set(key, (tierCounts.get(key) ?? 0) + 1);
  }
  const multiTier = official
    .filter((entry) => (tierCounts.get(`${entry.providerId}::${normalizeModelName(entry.model)}`) ?? 0) > 1)
    .map((entry) => ({ id: entry.id, model: entry.model }));
  const multiTierIds = new Set(multiTier.map((item) => item.id));
  // fx 可注入（测试用）；不传则读仓库生成物，读了但没有就按「无法折算」处理。
  const fx = injectedFx !== undefined ? injectedFx : readJsonIfExists(PATHS.fx);

  const sources = [];
  for (const source of CROSS_CHECK_SOURCES) {
    const cacheFile = sourceFiles[source.id] ? resolve(process.cwd(), sourceFiles[source.id]) : source.cacheFile;
    let payload;
    let fetched = false;
    if (fetchSources) {
      payload = await fetchJsonFn(source.url, { timeoutMs });
      fetched = true;
    } else if (existsSync(cacheFile)) {
      payload = readJson(cacheFile);
    } else {
      throw new CliError(
        `本地缓存不存在：${cacheFile}\n` +
          `cross-check 默认不联网。先运行带 --fetch 的命令抓一次，或用 --${source.id}-file 指定已有快照。`,
        { code: 'SNAPSHOT_MISSING' },
      );
    }

    const records = PARSERS[source.id](payload);
    const index = indexRecords(records);
    const diffs = [];
    const unmatched = [];
    const ambiguous = [];
    let matched = 0;

    for (const entry of official) {
      if (multiTierIds.has(entry.id)) continue;
      const candidates = index.get(normalizeModelName(entry.model)) ?? [];
      if (candidates.length === 0) {
        unmatched.push({ id: entry.id, provider: entry.provider, model: entry.model });
        continue;
      }
      let entryMatched = false;
      let entryAmbiguous = false;
      for (const field of PRICE_FIELDS) {
        const { value: remote, ambiguous: isAmbiguous } = agreedValue(candidates, field);
        if (isAmbiguous) {
          entryAmbiguous = true;
          continue;
        }
        if (remote === null) continue;
        const localRaw = entry[`${field}Price`] ?? null;
        const local = toUsd(localRaw, entry.billingCurrency, fx);
        if (local === null) continue;
        entryMatched = true;
        const diff = percent(local, remote);
        if (Math.abs(diff) < CROSS_CHECK_THRESHOLD * 100) continue;
        diffs.push({
          id: entry.id,
          provider: entry.provider,
          model: entry.model,
          field,
          local: Number(local.toFixed(4)),
          localCurrency: entry.billingCurrency,
          localRaw,
          remote: Number(remote.toFixed(4)),
          diffPercent: Math.round(diff * 10) / 10,
          sourceModelId: candidates[0].sourceModelId,
        });
      }
      if (entryAmbiguous) ambiguous.push({ id: entry.id, model: entry.model, sourceModelId: candidates.map((c) => c.sourceModelId) });
      else if (entryMatched) matched += 1;
      else unmatched.push({ id: entry.id, provider: entry.provider, model: entry.model });
    }

    sources.push({
      id: source.id,
      label: source.label,
      url: source.url,
      cacheFile,
      fetched,
      records: records.length,
      matched,
      unmatched,
      ambiguous,
      diffs,
    });
  }

  return {
    ok: true,
    readOnly: true,
    entriesFile,
    officialEntries: official.length,
    multiTier,
    fxRate: fx?.rate ?? null,
    thresholdPercent: CROSS_CHECK_THRESHOLD * 100,
    sources,
  };
}

export function formatCrossCheckReport(result) {
  const lines = ['== 多源交叉核对（只报告，不改数据） =='];
  lines.push(`对拍条目：${result.officialEntries} 条 official · 阈值 ${result.thresholdPercent}%`);
  lines.push(`跳过：本地同名多档 ${result.multiTier.length} 条（峰谷/阶梯/批量，渠道源只有单档价，不硬比）`);
  if (result.fxRate) lines.push(`折算汇率：1 USD = ${result.fxRate} CNY（仅用于把人民币价折成 USD 对拍）`);
  for (const source of result.sources) {
    lines.push('');
    lines.push(`== ${source.label} ==`);
    lines.push(`源：${source.url}${source.fetched ? '（本次已联网抓取）' : `（本地缓存 ${relative(source.cacheFile)}）`}`);
    lines.push(`可计价对话模型 ${source.records} 个 · 匹配条目 ${source.matched} 条 · 未匹配 ${source.unmatched.length} 条 · 同名歧义 ${source.ambiguous.length} 条`);
    if (source.diffs.length === 0) {
      lines.push('差异清单：无');
    } else {
      lines.push('差异清单（local 已折算为 USD）：');
      lines.push('  厂商 | 模型 | 字段 | 本地(USD) | 该源(USD) | 差异');
      for (const diff of source.diffs) {
        lines.push(`  ${diff.provider} | ${diff.model} | ${diff.field} | ${diff.local} | ${diff.remote} | ${diff.diffPercent > 0 ? '+' : ''}${diff.diffPercent}%`);
      }
    }
    if (source.unmatched.length > 0) {
      lines.push(`未匹配条目（该源没有同名模型，属正常缺口）：${source.unmatched.length} 条`);
      for (const item of source.unmatched.slice(0, 10)) lines.push(`  - ${item.id}（${item.model}）`);
      if (source.unmatched.length > 10) lines.push(`  …… 其余 ${source.unmatched.length - 10} 条省略`);
    }
  }
  lines.push('');
  lines.push('本报告不写任何文件；这些源是渠道挂牌价，永远不能写进 official 条目。');
  return lines.join('\n');
}
