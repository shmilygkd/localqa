# LocalQA 技术知识体系 - 学习笔记

> 基于 LocalQA 项目实践，系统梳理 RAG 系统背后的核心技术原理。
> 目标：不局限于项目代码细节，掌握可迁移的架构设计能力和技术决策能力。

## 知识架构总览

```
┌─────────────────────────────────────────────┐
│  第五层  应用层：RAG 管线编排                   │
│  上下文拼装 / Prompt 设计 / 流式生成 / 记忆     │
├─────────────────────────────────────────────┤
│  第四层  检索层：混合搜索策略                    │
│  向量检索 / 全文检索 / 加权融合 / 排序截断       │
├─────────────────────────────────────────────┤
│  第三层  处理层：文档预处理管线                   │
│  类型检测 / 分块策略 / 增量索引 / 缓存          │
├─────────────────────────────────────────────┤
│  第二层  存储层：向量数据库                      │
│  Embedding 存储 / FTS 索引 / Schema 设计      │
├─────────────────────────────────────────────┤
│  第一层  基础层：Embedding 与向量空间            │
│  向量化 / 归一化 / 距离度量 / 维度选择           │
└─────────────────────────────────────────────┘
```

五层自底向上，底层不通则上层全是空中楼阁。

## 文件索引

| 文件 | 内容 |
|------|------|
| [01-embedding-vector-space.md](./01-embedding-vector-space.md) | 第一层：Embedding 与向量空间 |
| [02-storage-layer.md](./02-storage-layer.md) | 第二层：存储层设计 |
| [03-lance-format-deep-dive.md](./03-lance-format-deep-dive.md) | Lance 格式内部结构与原理 |
| [04-lancedb-capabilities.md](./04-lancedb-capabilities.md) | LanceDB 完整能力：索引、搜索、多模态 |
| [05-lancedb-production.md](./05-lancedb-production.md) | 生产架构、成本模型、局限性、竞争格局 |
| [06-document-preprocessing.md](./06-document-preprocessing.md) | 第三层：文档预处理管线 |
| [07-hybrid-search.md](./07-hybrid-search.md) | 第四层：混合搜索策略 |
| [08-rag-pipeline.md](./08-rag-pipeline.md) | 第五层：RAG 管线编排 |

## 项目文件与知识点对应

| 项目文件 | 涉及的知识点 |
|---------|------------|
| `src/lm-client.ts` | Embedding、L2 归一化、维度检测、encoding_format 修复 |
| `src/storage.ts` | LanceDB 连接、Sentinel Row、双表设计、向量搜索、FTS、缓存 |
| `src/utils/hybrid-merge.ts` | 混合搜索评分融合（加权合并 vs RRF） |
| `src/utils/chunking.ts` | 文档分块算法 |
| `src/search.ts` | 混合搜索编排、FTS Query 构建、降级策略 |
| `src/rag.ts` | RAG 管线、上下文拼装、流式生成 |
| `src/memory.ts` | 对话记忆捕获与召回 |
| `src/document-processor.ts` | 文档预处理 |
| `src/file-watcher.ts` | 增量索引、文件监控 |
