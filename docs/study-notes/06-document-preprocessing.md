# 第三层：文档预处理管线

> 原始文档怎么变成向量数据库里可以搜索的 chunk。

## 整体流程

```
原始文件（.md, .pdf, .py, ...）
  │
  ├─① 文件发现 ─── 递归扫描目录，过滤扩展名和忽略目录
  ├─② 变更检测 ─── File Index 比对 SHA256 hash，跳过未变文件
  ├─③ 内容提取 ─── 文本文件直接读，PDF 用 pdfjs-dist 解析
  ├─④ 文本分块 ─── 行累积 + 滑动窗口 + 重叠
  ├─⑤ 向量化 ─── Embedding Cache 命中则跳过，否则调模型
  ├─⑥ 批量写入 ─── 一次性 addChunks 到 LanceDB
  └─⑦ 索引维护 ─── 更新 File Index、Embedding Cache、FTS 索引
```

## 1. 为什么要分块

**模型上下文窗口有限。** Embedding 模型有效输入通常 512-8192 token，几千行的文件远超限制。

**检索粒度问题。** 1000 行文件讲 10 个话题，整文件只有一个向量，任何话题都匹配同一个文件且全部塞进上下文浪费 token。分块后每个 chunk 只覆盖一小段，检索更精确。

```
整文件 embed："page cache 原理" → 命中 1000 行文件 → LLM 要从中找答案
分块 embed：  "page cache 原理" → 命中第 200-240 行 chunk → LLM 直接看到相关段落
```

## 2. 分块算法

**代码位置**：`src/utils/chunking.ts:18-101`

核心：**行累积 + 滑动窗口**。

```
参数：
  tokens = 400     → maxChars = 400 × 4 = 1600 字符
  overlap = 80     → overlapChars = 80 × 4 = 320 字符

处理过程：
  逐行累积字符数
  累积超过 maxChars → flush 生成一个 chunk
  → carryOverlap: 保留尾部 320 字符的行作为下一个 chunk 开头
  → 继续累积
```

### tokens × 4 的估算

英文平均 1 token ≈ 4 字符（含空格），中文 1 token ≈ 1-2 字符。
`× 4` 是粗略但实用的估算，避免引入 tokenizer 依赖。

### 超长行处理

```typescript
// chunking.ts:84-88
for (let start = 0; start < line.length; start += maxChars) {
  segments.push(line.slice(start, start + maxChars));
}
```

单行超过 1600 字符（minified JSON、base64 等）按 maxChars 强制切割。防御性设计——不让超长行撑爆 chunk。

### 重叠（Overlap）的意义

```
没有重叠：
  Chunk 1: [Line 1 ─── Line 20]
  Chunk 2: [Line 21 ── Line 40]
  → 跨 Line 20-21 边界的查询两个 chunk 各只有一半上下文

有重叠（320 字符）：
  Chunk 1: [Line 1 ─── Line 20]
  Chunk 2: [Line 18 ── Line 40]
             ↑ Line 18-20 同时出现在两个 chunk 里
  → 边界查询至少有一个 chunk 能命中完整上下文
```

`carryOverlap()` 从当前 chunk 尾部反向累积行到 overlapChars，作为下一个 chunk 开头。

## 3. Chunk ID 设计

```typescript
// document-processor.ts:172
id: sha256(`${relPath}:${chunk.startLine}:${chunk.endLine}:${chunk.hash}`)
```

四要素：文件路径 + 起始行 + 结束行 + 内容 hash。

- **为什么不直接用内容 hash？** 相同内容可能出现在不同文件，只用内容 hash 会 ID 冲突。
- **为什么要包含内容 hash？** 同一位置修改后内容变了但行号可能没变，加内容 hash 确保修改后 ID 也变。
- **幂等性**：相同文件、相同位置、相同内容 → 永远相同 ID。增量索引重复运行不产生重复数据。

## 4. 文件发现的过滤策略

**代码位置**：`src/document-processor.ts`

**扩展名白名单**（52 种）：只处理已知文本文件。白名单比黑名单安全——不会意外索引二进制文件。

**目录黑名单**：`node_modules`、`.git`、`dist`、`__pycache__` 等。文件量巨大但对知识库无价值。

**三层大小限制**：
```
MAX_FILE_SIZE = 5MB          单文件上限
MAX_CONTENT_CHARS = 200,000  内容字符上限
MAX_PDF_PAGES = 4            PDF 页数上限
```

防止异常大文件拖慢索引或耗尽内存。**防御性设计**：处理用户任意文件时必须做边界限制。

## 5. 增量索引流程

**代码位置**：`src/file-watcher.ts:108-240`

```
1. 扫描所有配置路径 → allFiles 集合

2. 检查删除：
   File Index 中已索引但不在 allFiles 中
   → deleteChunksByPath() + removeFileEntry()

3. 检查新增/变更：
   每个文件 getFileInfo() 取 SHA256
   和 File Index 中的 hash 比较
   相同 → 跳过；不同或不存在 → 加入待处理列表

4. 批量处理（每批 10 个文件）：
   删旧 chunks → processFile() 分块 → 检查 Embedding Cache
   → embedBatch() 批量 embed 未命中的 → addChunks() 写入
   → 更新 File Index

5. 持久化 File Index + Embedding Cache + 重建 FTS 索引
```

### 每批 10 个文件

不是全部一次处理，也不是逐个处理。10 个一批：
- **内存控制**：不把所有 chunks 同时放内存
- **进度反馈**：每批打印日志
- **错误隔离**：一批出错不影响其他

类似大数据的 micro-batch——既非完全流式（开销大）也非完全批处理（占内存）。

### 批量 Embedding 调用

```typescript
// 收集未命中缓存的 chunks
for (chunk of chunks) {
  if (!storage.getCachedEmbedding(chunk.hash)) {
    textsToEmbed.push(chunk.text);
  }
}
// 一次性批量 embed
newEmbeddings = await lm.embedBatch(textsToEmbed);
```

把多个文本收集起来一次调 API，而非逐个调。每次请求有固定开销（TCP 握手、模型加载），批量调用只付一次。即使本地模型也比逐个快很多。

### "更新"为什么是 delete + add

更新文件时先删旧 chunks 再重新分块插入，而非 diff 更新：

```
Diff 更新的复杂度：
  新旧 chunks 数量可能不同
  一行修改可能导致后续所有 chunk 行号偏移
  重叠机制导致修改影响相邻 2-3 个 chunk
  → 逻辑复杂，容易出错

Delete + Add：
  一次 delete + 重新分块（CPU 快）+ Embedding Cache 大部分命中
  → 简单正确 + 缓存优化 = 实际性能损失很小
```

**简单正确的方案 + 缓存优化，胜过复杂精确的方案。**

## 6. 文件监控的 Debounce 机制

**代码位置**：`src/file-watcher.ts:16-101`

```
用户保存文件
  │
  ├─ chokidar 事件（一次保存可能触发多个事件）
  ├─ markDirty() → dirty = true
  ├─ scheduleSync() → setTimeout(1500ms)
  │   如果 timer 已存在 → 不重复设置
  ├─ 1500ms 后...
  ├─ dirty=true 且不在同步中 → incrementalSync()
  └─ 调用 indexFiles() 做增量索引
```

### 为什么要 Debounce

IDE 保存文件在 OS 层面不是原子的：

```
创建 .file.tmp → 写入 → 删除原文件 → rename
chokidar 可能收到 4 个事件，但逻辑上只有 1 次修改
```

Debounce 等事件平静后（1500ms）才执行一次同步，避免重复索引和读取不完整文件。

### 双重保障

`awaitWriteFinish`（chokidar 层面等文件写完）+ Debounce（应用层面等事件平静）。

### syncing 锁

防止上一次同步未完成时触发新同步。同步期间文件又改了（dirty 重设为 true），当前同步完成后再触发一次。

## 面试级总结

> 文档预处理管线将原始文件转化为可检索的向量 chunk。分块算法采用行累积加滑动窗口，以 token×4 估算字符上限，重叠区保证边界查询不丢失上下文。Chunk ID 由文件路径、行号范围和内容 hash 四要素组成，确保幂等性。增量索引通过两级缓存（文件级 hash + chunk 级 embedding cache）最小化重复计算，更新策略采用 delete + add 而非 diff 更新，借助 Embedding Cache 将性能损失降到最低。文件监控使用 Debounce 合并高频文件系统事件，避免重复索引和读取不完整文件。
