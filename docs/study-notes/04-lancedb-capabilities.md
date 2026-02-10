# LanceDB 完整能力解析

> 索引体系、搜索能力、多模态、TypeScript SDK 能力边界。

## 1. LanceDB 定位

```
Pinecone  → 纯云服务，按向量收费，数据不在你手里
Milvus    → 分布式集群，需 etcd + MinIO + Kafka，运维重
Qdrant    → C/S 架构，需启动 server
Chroma    → 嵌入式但 Python-first，性能一般
LanceDB   → 嵌入式，无 server，Rust 实现，本地或直接读写 S3
```

生态位置（截至 2025）：
- 3000 万美元 A 轮（Theory Ventures 领投，Databricks Ventures 参投）
- 2000 万+ 下载量
- 生产用户：Runway、Midjourney、Character.ai、Netflix、Uber
- AWS 十亿级向量搜索参考架构基于 LanceDB + S3

## 2. 向量索引体系

### 索引类型全景

```
                    ┌─────────────┐
                    │  无索引      │  ← 暴力扫描，100% 召回率
                    │  <5 万条     │
                    └──────┬──────┘
              ┌────────────┼────────────┐
        ┌─────┴─────┐           ┌─────┴──────┐
        │  IVF 系列  │           │  组合索引    │
        │ 基于聚类   │           │ IVF + HNSW  │
        └─────┬─────┘           └─────┬──────┘
    ┌────┬───┴───┬────┐     ┌───────┬┴───────┐
  FLAT  PQ      SQ  FLAT   HNSW_SQ   HNSW_PQ
```

### IVF（倒排文件索引）

```
建索引：
  1. K-Means 聚类 → K 个质心
  2. 每个向量分配到最近质心的"桶"

搜索：
  1. 查询向量到所有质心的距离
  2. 选最近的 nprobes 个桶
  3. 只在这些桶内精确搜索

  nprobes=1 → 最快但可能漏
  nprobes=K → 等于暴力搜索
```

### PQ（乘积量化）

```
原始：768 维 float32 = 3072 字节

PQ：
  1. 768 维切成 96 个子空间（每个 8 维）
  2. 每个子空间用 256 质心聚类
  3. 只存质心编号（1 字节）

压缩后 = 96 字节（32:1 压缩比）
有误差，但速度快很多
```

### SQ（标量量化）

```
float32 → int8，每维 4 字节降到 1 字节
压缩比 4:1（不如 PQ，但精度更高）
```

### HNSW（分层可导航小世界图）

```
Layer 3:  A ──── D                      ← 最稀疏，快速粗定位
Layer 2:  A ── C ── D ── F             ← 中等密度
Layer 1:  A ─ B ─ C ─ D ─ E ─ F ─ G   ← 最密集
Layer 0:  A B C D E F G H I J K L M    ← 所有节点

搜索（类似跳表）：
  从最高层入口贪心遍历 → 逐层下降 → 底层精确结果
```

参数：
- `m`：每节点边数（16-64），越大召回越好、内存越大
- `ef_construction`：建图候选集（100-200），越大质量越好、越慢

### 组合索引 IVF_HNSW_SQ（推荐）

IVF 分区 → 每个分区内建 HNSW 图 → SQ 压缩向量

### 选型指南

| 数据量 | 推荐 | 备注 |
|--------|------|------|
| <5 万 | 不建索引 | LocalQA 当前 |
| 5-50 万 | IVF_PQ / IVF_SQ | 团队知识库 |
| >50 万 | IVF_HNSW_SQ | 企业级 |
| 极致压缩 | IVF_HNSW_PQ | 内存受限 |
| 二进制向量 | IVF_FLAT + hamming | 哈希检索 |

### 距离度量

| 度量 | 说明 |
|------|------|
| l2 | 欧氏距离（默认） |
| cosine | 余弦相似度 |
| dot | 点积 |
| hamming | 汉明距离（二进制） |

### 搜索调优参数

| 参数 | 增大效果 | 起始值 |
|------|---------|--------|
| `num_partitions` | 构建慢，高 nprobes 下更好 | 行数 / 8192 |
| `num_sub_vectors` | 更精确，查询慢 | 维度 / 8 |
| `nprobes` | 召回高，查询慢 | 分区数 5-10% |
| `refineFactor` | 精度高，更多 IO | 10-20 |
| `m` | 图更密，召回好，内存大 | 16-64 |
| `ef_construction` | 图质量好，构建慢 | 100-200 |

## 3. 标量索引

| 类型 | 适用 | 操作 |
|------|------|------|
| BTREE | 高基数列（ID、时间戳） | `<, >, =, IN, BETWEEN, IS NULL` |
| BITMAP | 低基数列（分类、状态） | 同上，位运算极快 |
| LABEL_LIST | 数组列（标签列表） | `array_has_any, array_has_all` |

### Prefilter vs Postfilter

```
Prefilter（默认）：先过滤 → 再向量搜索 → 结果一定满足条件
Postfilter：先向量搜索 → 再过滤 → 可能结果不足
```

标量索引加速 Prefilter 操作。

## 4. 全文搜索（FTS）

### 两套实现

| 特性 | Native FTS（TS SDK 用这个） | Tantivy FTS（仅 Python） |
|------|---------------------------|-------------------------|
| 增量索引 | 支持 | 不支持 |
| 对象存储 | 支持 | 不支持 |
| 布尔运算（AND/OR） | 不支持 | 支持 |
| CJK 分词 | 不支持 | 不支持 |
| Prefilter | 支持 | 仅 Postfilter |

### 分词

- 默认：按标点空格分割、小写化、过滤 >40 字符 token
- 词干提取：`en_stem`、`fr_stem` 等
- 语言：英法德西意葡俄阿丹荷芬希匈挪罗瑞典泰土...
- **中文（CJK）不支持**——Issue #2168（2025-03），未解决

### LocalQA 的绕行方案

手动按 `\u4e00-\u9fff` 切分 + 引号包裹。正确的做法。

## 5. 混合搜索与 Reranker

### 内置 Reranker（仅 Python）

| Reranker | 原理 |
|----------|------|
| RRFReranker（默认） | `1/(K+rank)`，基于排名融合 |
| LinearCombinationReranker | `w*vec + (1-w)*fts`（已废弃） |
| CohereReranker | Cohere API 重排 |
| CrossEncoderReranker | 交叉编码器本地模型 |
| ColBERTReranker | ColBERT late-interaction |
| JinaReranker | Jina API |
| VoyageAIReranker | VoyageAI API |

TypeScript SDK 无内置 hybrid search / reranker，LocalQA 手动实现 0.7/0.3 加权。

## 6. Embedding Function Registry

| 端 | 支持 |
|----|------|
| Python | sentence-transformers, huggingface, ollama, openai, gemini, cohere, jina, bedrock, watsonx, voyageai, OpenCLIP, ImageBind |
| TypeScript | openai + 自定义 EmbeddingFunction |

LocalQA 直接调 LM Studio API 做 embedding，更灵活。

## 7. 多模态能力

### Blob API（大二进制对象，仅 Python/Rust）

同一张表存向量 + 文本 + 图片/视频/音频。懒加载，不需全部读入内存。

### CLIP 式跨模态搜索

```python
# 文本搜图片
table.search("a dog in the park").limit(10)
# 图片搜图片
table.search(Image.open("query.jpg")).limit(10)
```

### MultiVector（ColBERT/ColPali）

一行多个向量，用 MaxSim 计算相似度（每个查询 token 找文档最相似 token，求和）。

## 8. 数据管理

### Merge Insert（Upsert）

```python
dataset.merge_insert("name") \
    .when_matched_update_all() \
    .when_not_matched_insert_all() \
    .execute(new_table)
```

支持批量更新、去重插入、Upsert、部分替换。（TypeScript 未文档化）

### Schema 演进

- 加列：SQL 表达式或 UDF
- 删列：仅元数据操作
- 重命名：包括嵌套列
- 类型转换：只重写该列

### SQL 查询

通过 DataFusion 支持：`>, >=, <, <=, =, AND, OR, NOT, IS NULL, IN, LIKE, regexp_match, CAST, BETWEEN`

嵌套字段：`note['email'] IS NOT NULL`

## 9. TypeScript SDK 能力边界

### 可用

| 能力 | 状态 |
|------|------|
| 连接（本地/S3） | 可用 |
| 建表/增删改查 | 可用 |
| 向量搜索（暴力 + ANN） | 可用 |
| FTS（Native） | 可用 |
| 向量索引（IVF_PQ, IVF_HNSW_SQ） | 可用 |
| 标量索引（BTREE, BITMAP） | 可用 |
| SQL 风格过滤 | 可用 |
| Prefilter / Postfilter | 可用 |
| optimize() / compaction | 可用 |
| 距离类型（L2/cosine/dot/hamming） | 可用 |
| Distance range search | 可用 |

### 不可用或受限

| 能力 | 状态 | 替代 |
|------|------|------|
| 内置 hybrid search | 不可用 | 手动实现 |
| 内置 reranker | 不可用 | 手动实现 |
| Tantivy FTS | 不可用 | Native FTS |
| 丰富的 Embedding registry | 仅 OpenAI | 自己调 API |
| Blob API | 不可用 | — |
| merge_insert | 未文档化 | delete + add |
| cleanup_old_versions | 未文档化 | — |
| 时间旅行 | 有限 | — |

## 10. 搜索质量衡量：Recall@K

```
定义：ANN 返回的 Top-K 中有多少是真正的 Top-K

例子：
  真实 Top-10: {A,B,C,D,E,F,G,H,I,J}
  ANN  Top-10: {A,B,C,D,E,F,G,H,X,Y}
  Recall@10 = 8/10 = 80%
```

暴力搜索 Recall 永远 100%。IVF_PQ 会下降，通过 nprobes/refineFactor 调回。

### 参数与 Recall 的关系

```
nprobes ↑      → Recall ↑, 延迟 ↑
refineFactor ↑ → Recall ↑, 延迟 ↑
num_partitions ↑ → 需要更高 nprobes 保持 Recall

经验值（目标 Recall@10 > 95%）：
  nprobes = 分区数的 5-10%
  refineFactor = 10-20
```

### 测 Recall 的方法

1. 暴力搜索拿 ground truth
2. 建索引后再跑拿 ANN 结果
3. 交集大小 / K
