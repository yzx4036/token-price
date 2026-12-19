# AI 厂商 / 模型 / 价格数据源预研

> 预研日期 2026-12-19 · 全部数字为本机实测（Windows，国内直连，无代理）
> 关联：`scripts/data/lib/pull.mjs`（聚合主源）、`discover.mjs`（候选发现）、`drift.mjs`（对拍）、`.github/workflows/data-refresh.yml`（定时刷新）

## 0. 结论先行

1. **主聚合源仍用 models.dev**：MIT 数据许可、provider 字典结构与本站 schema 最贴合、国内外厂商都覆盖。但本机到 `models.dev/api.json` 的下载速度只有约 6–17 KB/s，7 MB 文件多次 60–180 秒都下不完，**`pull` 的 60 秒超时在慢网络下必然失败**，需要可配置超时与「已有快照可离线重建」的入口。
2. **补位与对拍首选 OpenRouter 与 LiteLLM 价格表**：都无需 API key，本机直连快（1–4 秒），含上下文长度、模态、发布日、缓存价等字段。但它们是**渠道挂牌价**（转售加价、折扣、汇率折算都可能存在），只能用于交叉核对与候选发现，**不得写进 official 条目**。
3. **模型元数据以 OpenRouter + Hugging Face Hub 最全**；智能/基准仍以 Artificial Analysis 为主（页面可抓，v2 API 要 key），LMArena 返回 403 不可抓。
4. **不引入需要 API key 的源**（Groq / Together / Fireworks / 厂商自家 `/v1/models`）：本机实测多为 000 超时或 401，且只是同一批大模型的转售视图，信息增量低。
5. 新增源一律走「只读对拍 / 候选发现」，不进入 official 定价链路；改价仍由人工确认。

## 1. 当前仓库的数据来源

| 用途 | 来源 | 落点 |
|---|---|---|
| 聚合 token 单价 | `https://models.dev/api.json` | `src/data/generated/aggregate.generated.json`（白名单 `AGGREGATE_LIMITS`） |
| 官方 token 单价 | 16 家厂商官方定价页（`providers.json` 的 `pricingUrl`） | `src/data/entries/api.json`（人工核验） |
| 汇率 | `open.er-api.com`，回落 `api.frankfurter.app` | `src/data/generated/fx.generated.json` |
| 智能/基准 | Artificial Analysis 榜单页（手写映射表） | `src/data/generated/benchmarks.generated.json` |
| 订阅套餐 | 各家官方套餐页 | `src/data/entries/plans.json` |

## 2. 数据源实测（2026-12-19）

### 2.1 官方定价页（唯一可进 official）

`providers.json` 里已登记 16 家。经验：文档站常提供 Markdown 原文（URL 加 `.md`，或先读 `llms.txt` 索引），
JS 渲染的价格表用这个方法能拿到纯文本。已实测可直接取价的有：

| 厂商 | 官方源 | 币种 |
|---|---|---|
| 智谱 GLM | `https://docs.bigmodel.cn/cn/guide/start/pricing.md` | CNY |
| OpenAI | `https://platform.openai.com/docs/pricing.md` | USD |
| xAI | `https://docs.x.ai/docs/pricing.md` | USD |
| Anthropic | `https://platform.claude.com/docs/en/about-claude/pricing` | USD |
| Google | `https://ai.google.dev/gemini-api/docs/pricing` | USD |
| DeepSeek | `https://api-docs.deepseek.com/zh-cn/quick_start/pricing` | CNY |
| MiniMax | `https://platform.minimax.cn/docs/pricing/overview` | CNY |
| Mistral | `https://docs.mistral.ai/inference/pricing/` | USD |

官方页是唯一有权写 `provenance: official` 的来源；币种照页面原样记录，不用汇率反推。

### 2.2 聚合与网关（只做补位 / 对拍）

| 源 | 端点 | HTTP / 体积 / 耗时 | 结构 | 关键字段 | 鉴权 | 定位 |
|---|---|---|---|---|---|---|
| models.dev | `https://models.dev/api.json` | 200 / ~7.09 MB / **6–17 KB/s，本机常下不完** | provider 字典 | `models[].cost{input,output,cache_read,cache_write}`、`limit.context`、`release_date` | 无 | **主聚合源** |
| OpenRouter | `https://openrouter.ai/api/v1/models` | 200 / 953,340 B / 1.4 s | `{data:[475]}`，58 个厂商标识 | `pricing{prompt,completion,input_cache_read,...}`（USD/Token 字符串）、`context_length`、`architecture`、`created`、`canonical_slug` | 无 | 对拍 + 元数据 |
| LiteLLM 价格表 | `https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json` | 200 / 6,160,474 B / 4.0 s | 字典 7,631 键 / 167 个 `litellm_provider` | `input_cost_per_token`、`output_cost_per_token`、`cache_read_input_token_cost`、`max_input_tokens`、`mode` | 无 | 对拍 |
| Vercel AI Gateway | `https://ai-gateway.vercel.sh/v1/models` | 200 / 663,855 B / 1.8 s | `{object:'list',data:[553]}` / 60 个 owner | 每家 `pricing`（文本、图像、视频分别计价）、`context_window`、`type`、`modalities` | 无 | 元数据 + 对拍 |
| DeepInfra | `https://api.deepinfra.com/v1/openai/models` | 200 / 112,033 B / 2.4 s | `{object:'list',data:[163]}` | 模型清单（OpenAI 兼容） | 无 | 托管方清单 |
| SiliconFlow 定价页 | `https://siliconflow.cn/pricing` | 200 / 491,218 B / 2.2 s | HTML | 页面表格 | 无 | 国内渠道参考 |

注意：models.dev 上游仓库 `sst/models.dev` 里的 `models.json` 与 OpenRouter 目录同形，
说明两者存在同步关系。**不要把它们当完全独立的证据源**，对拍只能发现「某一方滞后」，
不能三选二投票定真值。

### 2.3 模型元数据 / 榜单 / 其他

| 源 | 端点 | 实测 | 说明 |
|---|---|---|---|
| Hugging Face Hub | `https://huggingface.co/api/models` | 200 | 模型卡、参数量、标签；无商业价格 |
| ModelScope | `https://www.modelscope.cn/` | 200 / 1.0 s | 国内模型镜像与模型卡 |
| Artificial Analysis | `https://artificialanalysis.ai/` | 200 HTML / 900,887 B / 16.8 s | 智能指数与分项基准；`/api/v2/data/...` 实测 21 s 无响应，需 key |
| Epoch AI | `https://epoch.ai/data/ai-models` | 200 / 152,017 B / 10.8 s | 模型数据库（发布日、训练算力、参数） |
| llm-stats.com | `https://llm-stats.com/` | 200 / 86 KB / 15 s | 榜单聚合 |
| LMArena | `https://lmarena.ai/leaderboard` | **403** | 不可抓；只能人工参考 |
| llm-prices.com | 页面 200，`/api/v1/prices` 000 | API 不可用 | 只作参考链接 |
| pricepertoken.com | 200 / 200,307 B / 20 s | HTML 慢 | 只作参考链接 |
| 厂商 `/v1/models` | DeepSeek 401、Moonshot 401、Groq/Together 超时、Fireworks 401 | 需 key | 不引入 |

### 2.4 未收录厂商候选（本地三源样本实测）

把三份样本的厂商标识与 `providers.json` 对照（已收录的不提），出现频次如下。
注意：三源命名不统一（`qwen` = 阿里，`z-ai` = 智谱），这里是原始计数，只作候选信号：

| 厂商 | OpenRouter | Vercel | LiteLLM | 判断 |
|---|---:|---:|---:|---|
| NVIDIA（Nemotron） | 10 | 7 | 0 | 开放权重模型方，可考察 |
| Amazon（Nova） | 7 | 6 | 4 | 自有 API，可考察 |
| inclusionai（蚂蚁百灵） | 5 | 6 | 0 | 国内厂商，优先考察 |
| Microsoft（MAI/Phi） | 1 | 13 | 0 | 自有 API，可考察 |
| Perplexity（Sonar） | 5 | 7 | 106 | 自有 API，可考察 |
| Sakana | 4 | 4 | 0 | 日本厂商，可选 |
| Liquid AI | 3 | 4 | 0 | 开放权重，可选 |
| Upstage（Solar） | 3 | 0 | 0 | 韩国厂商，可选 |
| Thinking Machines | 6 | 4 | 0 | 新公司，可选 |
| Morph | 3 | 2 | 10 | 需确认是否自有模型 |
| Reka | 2 | 0 | 0 | 可选 |
| AI21（Jamba） | 0 | 0 | 12 | 可选 |
| Sarvam | 0 | 0 | 9 | 印度厂商，可选 |
| 华为云 MaaS | 0 | 0 | 4 | 国内厂商，优先考察 |
| 美团 LongCat | 0 | 1 | 0 | 国内厂商，优先考察 |

这些只是「值得人看一眼」的清单，入库前仍要逐家核官方定价页并补 `providers.json` 元数据。

## 3. 分类与取舍

### 3.1 能进 official 的

只有厂商官方定价/计费文档。判定标准沿用仓库纪律：页面 URL 是厂商自有域名，
数字能在页面上原文找到，`sourceUrl` + `verifiedAt` 随条目记录，币种照页面原样。

### 3.2 只能进 aggregate / 对拍的

OpenRouter、LiteLLM、Vercel AI Gateway、DeepInfra、SiliconFlow。原因：

- 它们是渠道或托管平台的挂牌价，不等于厂商目录价（可能存在加价、折扣、批量价）；
- 币种与计量单位各异，统一换算会引入汇率误差；
- 缓存价、阶梯价的语义各家不同，直接合并会把不同口径当同一列比较。

价值在别处：**发现新厂商/新模型、发现官方价滞后、补上下文长度与模态**。

### 3.3 元数据来源

上下文长度、模态、发布日优先 OpenRouter（字段全、无需 key），
模型卡信息补 Hugging Face / ModelScope，历史信息参考 Epoch AI。
元数据只用于展示与筛选，不参与价格计算。

### 3.4 智能与基准

维持 Artificial Analysis 单源（已交付 v0.5.0）。LMArena 403 不可抓；
SWE-bench 等专项榜各自结构不同，收益低于维护成本，暂不引入。

## 4. 接入建议（按优先级）

| 优先级 | 动作 | 理由 |
|---|---|---|
| P0 | `pull` 支持 `--timeout-ms`，并在已有快照时支持 `--cache-file` 离线重建 | 本机实测慢网络必挂；CI 快不代表本地能用（已实现） |
| P1 | 新增只读 `cross-check` 命令：OpenRouter + LiteLLM 对 official 条目做三方对拍，输出差异表；每周 workflow 摘要展示 | 两源免费、快、无需 key，能发现官方价滞后与新模型（已实现） |
| P2 | `discover` 增加第二来源的候选厂商（OpenRouter vendor 前缀 + LiteLLM provider） | 减少「只在 models.dev 缺席」的漏收 |
| P3 | 官方 Markdown 漂移从 3 家扩到智谱 / OpenAI / xAI / Anthropic / Google / Mistral / MiniMax | 每家要独立解析器与测试，按需推进 |
| 不做 | 接入需 key 的厂商 API、LMArena、已死的 llm-prices API | 鉴权成本高、信息增量低或不可达 |

## 5. 复现命令

```bash
# 聚合主源
curl -sS -L -m 30 -o /dev/null -w '%{http_code} %{size_download}B %{time_total}s\n' https://models.dev/api.json
# 备选对拍源
curl -sS -L -m 30 -o /dev/null -w '%{http_code} %{size_download}B %{time_total}s\n' https://openrouter.ai/api/v1/models
curl -sS -L -m 30 -o /dev/null -w '%{http_code} %{size_download}B %{time_total}s\n' https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json
curl -sS -L -m 30 -o /dev/null -w '%{http_code} %{size_download}B %{time_total}s\n' https://ai-gateway.vercel.sh/v1/models
```

## 6. 风险与边界

- **速率与条款**：OpenRouter / Vercel / DeepInfra 的公开端点仍受各自 ToS 与限频约束，按每周一次、单次全量拉取使用，不做高频轮询。
- **数据许可**：models.dev 明确 MIT；LiteLLM 仓库为混合许可（企业目录除外），价格表再分发前需再确认；OpenRouter / Vercel 未声明数据许可，只作内部参考，不随站点产物再分发。
- **口径差异**：聚合源的缓存价、阶梯价、音频/图像价与本站「每 1M tokens 文本单价」不是同一口径，对拍时只比较 input/output/cache_read 三个字段，且以 USD 折算。
- **网络差异**：本机到 models.dev 极慢，GitHub / Cloudflare 快；CI（ubuntu-latest）通常都快。排障时先分清是源站慢还是本地网络慢。
- **不替代官方**：聚合源永远标「未核官方页」，页面展示层由 `src/lib/copy.ts` 统一措辞，`tests/copy.test.ts` 守卫旧词回流。
