# 第二层：存储层——向量数据库

> 向量和文本生成之后，怎么存、怎么建索引、怎么让后续检索又快又准。

## 1. Sentinel Row（哨兵行）模式

**代码位置**：`src/storage.ts:58-69`

```typescript
const sentinel = {
  id: "__schema__",
  text: "",
  vector: new Array(this.vectorDim).fill(0),
  path: "", startLine: 0, endLine: 0, hash: "", createdAt: 0,
};
this.chunksTable = await this.db.createTable(CHUNKS_TABLE, [sentinel]);
await this.chunksTable.delete('id = "__schema__"');
```

先插一行，再立刻删掉。

**原因**：LanceDB 是 schema-on-write 的——不支持先声明 schema 再插数据，只能从第一条数据推断 schema（字段名、类型、向量维度全部从第一行推导）。

**为什么删掉**：假数据（全零向量）会污染搜索结果。

**延伸**：这个模式不是 LanceDB 独有的。MongoDB 早期的 dynamic mapping、Elasticsearch 都有类似问题——第一条数据决定字段类型。LanceDB 对向量维度严格拒绝不匹配，所以哨兵行维度必须对。

`resetChunksTable()`（`storage.ts:98-115`）要 drop 再重建——embedding 模型换了维度变了，旧 schema 对不上，只能推倒重来。

## 2. 双表设计

```
document_chunks:  id, text, vector, path, startLine, endLine, hash, createdAt
memories:         id, text, vector, importance, category, createdAt
```

三个原因：

**Schema 不同**：chunks 有 path/startLine/endLine，memories 有 importance/category。合并意味着大量 nullable 字段。

**生命周期不同**：`resetChunksTable()` 清空 chunks 表。如果记忆也在里面，用户对话记忆全丢。

**搜索场景不同**：文档检索和记忆召回是独立步骤，各自有不同的 limit 和 minScore。分表后向量索引独立，性能更好。

**通用原则**：当两类数据的 schema、生命周期、访问模式三者中有任何一个显著不同，就应该分表。

## 3. 两级缓存：File Index + Embedding Cache

```
文件 A 内容改了
  │
  ├─ File Index（file-index.json）
  │   存：文件路径 → { hash, mtime }
  │   回答：这个文件需不需要重新处理？
  │   判断：比对文件 SHA256 hash
  │   hash 没变 → 跳过整个文件
  │
  └─ hash 变了 → 重新分块 → 对每个 chunk：
      │
      ├─ Embedding Cache（embedding-cache.json）
      │   存：chunk 内容 hash → 向量
      │   回答：这个 chunk 需不需要重新 embed？
      │   hash 命中 → 直接用缓存向量
      │
      └─ 没命中 → 调用 embedding 模型 → 存入缓存
```

- **File Index 是粗粒度过滤**（文件级）
- **Embedding Cache 是细粒度过滤**（chunk 级）
- 缓存 key 用**内容 SHA256**（非路径），相同文本不管出现在哪个文件都能命中

类似大数据中的分层过滤——Bloom Filter 先粗筛，再精确查找。

**延伸**：当前 JSON 缓存无大小限制。十万级 chunk 时可能达 600MB，届时需 LRU 淘汰或换 SQLite。当前规模 JSON 够用——不为没发生的问题过度设计。

## 4. FTS 索引

**代码位置**：`src/storage.ts:286-296`

FTS 对 text 列建立倒排索引——把每个词映射到包含它的文档列表。

**为什么不在 createTable 时就建**：FTS 索引需要数据才能构建。先灌数据再统一建索引效率更高。

**优雅降级**：`ftsSearchChunks` 中 try-catch 在 FTS 不可用时返回空结果，上层混合搜索自动降级为纯向量搜索。功能可以缺失，系统不能崩溃。

## 面试级总结

> 存储层采用双表设计（文档 chunks + 对话记忆），基于 schema 差异、生命周期差异和访问模式差异做分离。使用 Sentinel Row 模式解决 LanceDB schema-on-write 的约束。增量索引通过两级缓存（文件级 hash + chunk 级 embedding cache）最小化重复计算。FTS 倒排索引与向量索引并存，为上层混合搜索提供双通道检索能力，FTS 不可用时自动降级。
