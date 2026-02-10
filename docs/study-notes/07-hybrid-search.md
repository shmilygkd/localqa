# 第四层：混合搜索策略

> 为什么需要两种搜索、怎么融合、权重怎么选。

## 1. 为什么要混合搜索

向量搜索和全文搜索各有盲区：

```
用户查询："page cache"

向量搜索（语义）：
  ✅ "Linux 的页面缓存机制" → 语义匹配，即使没有 "page cache" 这个词
  ❌ "page cache 的 /proc/meminfo 参数" → 有原词但向量距离不一定近

全文搜索（关键词）：
  ✅ "page cache 的 /proc/meminfo 参数" → 精确匹配
  ❌ "Linux 的页面缓存机制" → 不包含 "page cache"，搜不到
```

| 场景 | 向量搜索 | 全文搜索 |
|------|---------|---------|
| 同义词/换种说法 | 强 | 弱 |
| 精确术语/专有名词 | 弱 | 强 |
| 代码搜索（函数名） | 弱 | 强 |
| 自然语言提问 | 强 | 弱 |
| 跨语言 | 有可能 | 不行 |

**核心思想**：让语义理解和关键词匹配互补，取两者并集，加权排序。

## 2. 完整搜索流程

**代码位置**：`src/search.ts:14-80`

```
用户输入 "page cache"
  │
  ├─① embed("page cache") → 768 维查询向量
  │
  ├─② 向量搜索 vectorSearchChunks(vector, limit=20)
  │   → 按 L2 距离排序，每个有 score（0-1）
  │
  ├─③ 构建 FTS 查询 buildFtsQuery("page cache")
  │   → '"page" AND "cache"'
  │
  ├─④ 全文搜索 ftsSearchChunks(query, limit=20)
  │   → 按 BM25 排序，每个有 rank（0,1,2...）
  │
  ├─⑤ 降级检查：FTS 结果为空 → 直接用向量搜索结果
  │
  ├─⑥ 合并 mergeHybridResults()
  │   → chunk ID outer join → 0.7×vectorScore + 0.3×textScore → 排序
  │
  └─⑦ 过滤 score < minScore(0.1) + 截断 top maxResults(10)
```

**limit = maxResults × 2**：向两个引擎各要 20 条（最终只需 10 条），因为合并后有些会被 minScore 过滤。

## 3. FTS Query 构建

**代码位置**：`src/utils/hybrid-merge.ts:35-46`

```typescript
export function buildFtsQuery(raw: string): string | null {
  const tokens = raw.match(/[A-Za-z0-9_\u4e00-\u9fff]+/g)
    ?.map((t) => t.trim()).filter(Boolean) ?? [];
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t.replaceAll('"', "")}"`).join(" AND ");
}
```

```
输入："page cache 的原理"
分词：["page", "cache", "的", "原理"]
加引号：['"page"', '"cache"', '"的"', '"原理"']
连接：'"page" AND "cache" AND "的" AND "原理"'
```

### 为什么用 AND

AND 要求文档包含所有关键词 → 结果少但精确。漏掉的由向量搜索补上。

### 为什么加双引号

LanceDB Native FTS 中双引号表示精确匹配（不做词干提取）。中文场景下尤其重要——中文没有词干变化。

### `\u4e00-\u9fff`

CJK 统一汉字区间。每个汉字作为独立 token——在 LanceDB 不支持中文分词时的权宜之计。

## 4. BM25 Rank 转 Score

```typescript
// hybrid-merge.ts:51-54
export function bm25RankToScore(rank: number): number {
  return 1 / (1 + Math.max(0, rank));
}
```

```
rank=0  → 1.0    最佳
rank=1  → 0.5
rank=2  → 0.33
rank=9  → 0.1
rank=19 → 0.05
```

**和 L2 距离转 score 的公式一模一样**（`1/(1+x)`），刻意统一。让两个通道的分数在同一尺度上（0 到 1），否则加权合并没有意义。

**为什么不用 BM25 原始分数？** BM25 分数绝对值依赖文档集合（总数、平均长度），跨数据集不可比。排名是相对的，转换后归一化到 0-1 更稳定。

## 5. Outer Join 合并

**代码位置**：`src/utils/hybrid-merge.ts:59-124`

```
向量搜索返回：{A: 0.8, B: 0.6, C: 0.5, D: 0.4}
全文搜索返回：{B: 1.0, C: 0.5, E: 0.33}

按 chunk ID outer join：

ID │ vectorScore │ textScore │ 来源
───┼─────────────┼───────────┼──────
A  │    0.8      │    0      │ 仅向量
B  │    0.6      │    1.0    │ 两者都有  ← 双重验证
C  │    0.5      │    0.5    │ 两者都有
D  │    0.4      │    0      │ 仅向量
E  │    0        │    0.33   │ 仅全文

加权（0.7 × vector + 0.3 × text）：
A: 0.56    B: 0.72    C: 0.50    D: 0.28    E: 0.10

排序：B > A > C > D > E
```

**关键洞察**：同时被两个通道命中的 chunk 最终得分更高。**双重验证提升置信度**。

## 6. 权重选择：0.7 和 0.3

知识库搜索中用户更多"提问"而非"搜关键词"，语义权重更高。

| 场景 | 推荐权重 | 原因 |
|------|---------|------|
| 通用知识库（当前） | 0.7 / 0.3 | 自然语言查询居多 |
| 代码搜索 | 0.4 / 0.6 | 函数名需精确匹配 |
| 法律/医疗文档 | 0.5 / 0.5 | 术语精确性和语义同等重要 |
| 纯中文知识库 | 0.8 / 0.2 | LanceDB 中文 FTS 效果差 |

**科学调参**：准备测试查询 + 预期结果（ground truth），不同权重跑，计算 MRR 或 NDCG，选最优。

## 7. 加权合并 vs RRF

| 特性 | 加权合并（本项目） | RRF |
|------|------------------|-----|
| 公式 | `0.7×vecScore + 0.3×textScore` | `1/(K+rank_vec) + 1/(K+rank_text)` |
| 基于 | 分数（受分数分布影响） | 排名（不看分数绝对值） |
| 需要归一化 | 是 | 否 |
| 需要调权重 | 是 | 否（K=60 通常不调） |
| 优势 | 可控制通道重要性 | 更鲁棒，不受分数分布影响 |

当前规模两者差别不大。大规模场景可考虑换 RRF。

## 8. 降级策略

```typescript
// search.ts:42-53
if (keywordResults.length === 0) {
  return vectorResults.filter(r => r.score >= config.minScore)...
}
```

FTS 无结果时（索引未建、查询分词为空、无匹配）降级为纯向量搜索。

```
混合搜索（最佳）→ FTS 不可用 → 纯向量搜索（次佳）→ 也失败 → 空结果
```

每层降级不需用户干预。这是 graceful degradation（优雅降级），高可用系统标配。

## 9. minScore 过滤

```typescript
.filter((r) => r.score >= config.minScore)  // 0.1
```

```
场景：搜 "量子计算"，知识库全是 Linux 运维文档

没有过滤：返回 10 条"最不离谱"的结果，LLM 可能编造关联
有过滤：所有结果 < 0.1 → 返回空 → LLM 诚实说"无相关信息"
```

**宁可返回 0 条也不返回垃圾。** 直接影响 RAG 系统可信度。

## 面试级总结

> 混合搜索结合向量检索（语义匹配）和全文检索（关键词匹配），取两者并集按 chunk ID 做 outer join。加权合并（0.7 语义 + 0.3 关键词）让双通道命中的结果获得更高置信度。BM25 排名通过 1/(1+rank) 转换为 0-1 分数，与向量搜索的分数在同一尺度上才能加权。FTS 不可用时自动降级为纯向量搜索。minScore 过滤确保不向 LLM 提供不相关的上下文，维护 RAG 系统的可信度。权重选择取决于查询模式——自然语言提问偏向量，精确术语搜索偏关键词。
