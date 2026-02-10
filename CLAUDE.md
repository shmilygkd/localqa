# LocalQA - 全本地个人知识助手

## 项目概述

基于 LM Studio（本地模型）+ LanceDB（向量数据库）构建的全本地个人知识助手。零外部 API 调用，CLI 交互，支持混合文件类型（Markdown、PDF、代码、文本）。

- **路径**: `/Users/shml/develop/projects/localqa`
- **运行时**: pnpm (Node.js)，首选 Bun 执行 TS
- **硬件**: MacBook Pro M2 Max 32GB
- **状态**: 核心功能已完成，可正常使用

## 快速开始

```bash
# 交互式初始化（推荐首次使用）
npx tsx src/index.ts init

# 或手动配置
npx tsx src/index.ts config set lmStudio.chatModel google/gemma-3-27b
npx tsx src/index.ts config set knowledgeBase.paths /Users/shml/Documents/Markdown

# 验证连接
npx tsx src/index.ts health

# 索引文档
npx tsx src/index.ts index --force

# 搜索
npx tsx src/index.ts search "page cache"

# 交互式聊天
npx tsx src/index.ts chat

# 恢复上次会话
npx tsx src/index.ts chat --resume
```

## 技术架构

```
用户查询
  │
  ├─① 记忆召回 ─── embed(问题) → memories 表 vectorSearch
  │
  ├─② 文档检索 ─── embed(问题) → document_chunks vectorSearch ──┐
  │                 buildFtsQuery → document_chunks FTS ──────┤
  │                 mergeHybridResults(0.7*vec + 0.3*text) ───┘
  │
  ├─③ 上下文拼装 ─ system + <memories> + <knowledge-base> + history
  │
  ├─④ 流式生成 ─── LM Studio /v1/chat/completions (stream)
  │
  ├─⑤ 历史追加 ─── conversationHistory.push([user, assistant])
  │
  └─⑥ 记忆捕获 ─── shouldCapture → detectCategory → 去重 → store
```

## 技术栈

| 层 | 技术 | 版本 |
|----|------|------|
| 运行时 | Node.js / pnpm | v24.12.0 / v10.7.0 |
| 推理 | LM Studio | localhost:1234 |
| SDK | openai | ^4.104.0 |
| 向量数据库 | LanceDB | ^0.23.0 |
| 文件监控 | chokidar | ^4.0.3 |
| PDF 解析 | pdfjs-dist | ^4.10.38 |
| CLI | Commander | ^12.1.0 |
| 测试 | Vitest | ^3.2.4 |

## 项目结构

```
src/
  index.ts              # CLI 入口
  types.ts              # 共享类型定义（含 Conversation 类型）
  config.ts             # 配置管理（~/.localqa/config.json）
  lm-client.ts          # LM Studio 客户端（chat + embedding）
  storage.ts            # LanceDB 存储层（chunks + memories）
  conversation-store.ts # 对话会话持久化（JSON 文件存储）
  document-processor.ts # 文件读取、分块、类型检测
  search.ts             # 混合搜索（向量 + FTS）
  rag.ts                # RAG 管线编排
  file-watcher.ts       # chokidar 文件监控 + 增量索引
  memory.ts             # 对话记忆（自动捕获 + 召回）
  utils/
    hash.ts             # SHA256
    chunking.ts         # 文档分块算法（移植自 OpenClaw）
    hybrid-merge.ts     # 混合搜索评分合并（移植自 OpenClaw）
  cli/
    index.ts            # Commander CLI 入口 + health/config 命令
    init.ts             # 交互式初始化引导
    chat.ts             # 交互式聊天 REPL（含会话持久化）
    search.ts           # 搜索命令
    index-cmd.ts        # 索引/重建索引命令
    status.ts           # 状态/统计命令
    memory-cmd.ts       # 记忆管理命令

test/
  chunking.test.ts          # 分块算法单测
  hybrid-merge.test.ts      # 混合搜索评分单测
  memory.test.ts            # 记忆触发规则 + 分类单测
  conversation-store.test.ts # 会话持久化单测

docs/
  technical-design.md   # 完整技术设计文档（6 大章节）
```

## 核心模块说明

### 1. LMClient (`src/lm-client.ts`)

**关键修复**：OpenAI SDK v4 默认 `encoding_format: "base64"`，但 LM Studio 不支持 base64。必须显式指定 `encoding_format: "float"`，否则返回 192 维全零向量（正确应为 768 维）。

```typescript
// ✅ 正确
await this.client.embeddings.create({
  model: this.embeddingModel,
  input: text,
  encoding_format: "float",  // 强制 float，避免 SDK 默认 base64
});
```

**L2 归一化**：移植自 OpenClaw `src/memory/embeddings.ts:9-16`。归一化后 L2 距离与余弦相似度有直接数学关系，简化 LanceDB 的距离度量配置。

**维度自动检测**：`getEmbeddingDim()` 在启动时探测模型实际维度（nomic-embed-text-v1.5 支持多种维度，LM Studio 可能返回不同默认值），避免硬编码导致 schema 不匹配。

### 2. Storage (`src/storage.ts`)

**Lazy Init + Sentinel Row**：移植自 OpenClaw `extensions/memory-lancedb/index.ts:46-87`。LanceDB 需要至少一行数据来推断 schema，插入 `__schema__` 哨兵行后立即删除。

**两张表**：
- `document_chunks`：知识库向量索引（支持 FTS）
- `memories`：对话记忆向量索引

**辅助文件**（位于 `~/.localqa/data/`）：
- `file-index.json`：文件哈希/mtime，增量索引时对比
- `embedding-cache.json`：SHA256 → 向量缓存，跨文件共享

**L2 距离转相似度**：`score = 1 / (1 + distance)`，移植自 OpenClaw。

**重要**：`--force` 重建时调用 `resetChunksTable()` 彻底删除重建表，清除旧 schema。

### 3. 文档分块 (`src/utils/chunking.ts`)

**移植自**：OpenClaw `src/memory/internal.ts:166-247` 的 `chunkMarkdown()`。

**算法**：行累积 + 滑动窗口 + 重叠。
- maxChars = tokens * 4（400 token ≈ 1600 字符）
- overlapChars = overlap * 4（80 token ≈ 320 字符）
- 单行超长时按 maxChars 切割成多个 segment

**Chunk ID**：`sha256(path:startLine:endLine:contentHash)`，确保相同内容在相同位置产生相同 ID。

### 4. 混合搜索 (`src/search.ts` + `src/utils/hybrid-merge.ts`)

**移植自**：OpenClaw `src/memory/hybrid.ts`。

**流程**：
1. 向量搜索：embed(query) → vectorSearch → 转 score
2. 全文搜索：buildFtsQuery → FTS → BM25 rank → 转 score
3. 按 chunk ID 做 outer join，加权合并：`0.7 * vectorScore + 0.3 * textScore`
4. 排序、过滤 minScore、截取 maxResults

**FTS Query 构建**：tokenize → 每个 token 加双引号 → AND 连接。支持中文（`\u4e00-\u9fff`）。

**降级策略**：FTS 不可用时自动回退到纯向量搜索。

### 5. RAG 管线 (`src/rag.ts`)

**6 步流程**：
1. 记忆召回（autoRecall）：embed(问题) → searchMemories(limit=3, minScore=0.3)
2. 文档检索：hybridSearch
3. 上下文拼装：`<relevant-memories>` + `<knowledge-base>` + conversationHistory
4. 流式生成：LM Studio chat completion (stream: true)
5. 历史追加：保留最近 20 条消息（10 轮对话）
6. 记忆捕获（autoCapture）：tryCapture(用户消息)

**loadHistory()**：从持久化会话恢复对话历史到内存，供 `--resume` 使用。

**System Prompt**：强调诚实（不编造）、引用来源（标注文件+行号）、语言跟随。

### 8. 对话持久化 (`src/conversation-store.ts`)

独立的 JSON 文件存储，不依赖 Storage/LMClient。

**存储位置**：`~/.localqa/data/conversations/{id}.json`

**API**：
- `create(firstUserMessage)` — 创建内存对象，title 取前 50 字符
- `save(conv)` — 写 JSON 文件，自动更新 updatedAt
- `load(id)` / `loadLatest()` — 读取指定/最近会话
- `list(limit=20)` — 列出所有会话，按 updatedAt 降序
- `delete(id)` — 删除会话文件
- `appendExchange(conv, userMsg, assistantMsg)` — 追加消息并自动保存

**Chat 集成**：
- `--resume [id]`：恢复最近或指定会话
- 首条消息时 lazy 创建会话
- 每次 query 完成后自动 appendExchange
- `/sessions`：列出最近会话
- `/clear`：重置会话，下条消息开始新 session

### 9. Init 引导 (`src/cli/init.ts`)

交互式初始化向导，降低首次使用门槛。

**流程**：
1. 创建 `~/.localqa/` 目录
2. 检查 LM Studio 连接（不可用时 graceful degradation）
3. 列出可用模型，引导选择 Chat 模型
4. 确认 Embedding 模型（默认 nomic-embed-text-v1.5）
5. 添加知识库路径（带目录验证）
6. 保存配置，打印摘要
7. 可选首次索引

### 6. 对话记忆 (`src/memory.ts`)

**移植自**：OpenClaw `extensions/memory-lancedb/index.ts:172-223`。

**自动捕获触发规则**：
- 长度 10-500 字符
- 不含 `<relevant-memories>` 等系统标签
- 不含 Markdown 格式（`**` + `\n-`）
- emoji ≤ 3 个
- 匹配至少一个触发正则（remember、prefer、decided、电话、邮箱等）

**分类**：preference / decision / entity / fact / other（级联规则匹配）。

**向量去重**：存储前搜索已有记忆，相似度 >95% 视为重复。

### 7. 文件监控 (`src/file-watcher.ts`)

**移植自**：OpenClaw `src/memory/manager.ts:807-841`。

**Debounce 机制**：chokidar 事件 → markDirty → scheduleSync (1500ms)。`awaitWriteFinish` 确保文件写入完成才触发。

**增量索引**：对比 file-index.json 中的 SHA256 hash，只重新索引变更文件。删除文件时同步清理 LanceDB chunks。

**Embedding 缓存利用**：相同内容的 chunk 只嵌入一次，跨文件共享缓存。

## 开发命令

```bash
# 类型检查
npx tsc --noEmit

# 格式化/Lint（如有配置）
# pnpm check

# 运行测试
npx vitest run

# 测试覆盖率
npx vitest run --coverage

# 执行 CLI（开发模式）
npx tsx src/index.ts <command>
```

## 配置说明

**配置文件**：`~/.localqa/config.json`

**关键配置项**：

```json
{
  "lmStudio": {
    "baseUrl": "http://localhost:1234/v1",
    "chatModel": "google/gemma-3-27b",           // 必须配置
    "embeddingModel": "text-embedding-nomic-embed-text-v1.5@q8_0"
  },
  "knowledgeBase": {
    "paths": ["/Users/shml/Documents/Markdown"], // 必须配置
    "watchEnabled": true,
    "watchDebounceMs": 1500
  },
  "chunking": { "tokens": 400, "overlap": 80 },
  "search": {
    "vectorWeight": 0.7,    // 语义搜索占 70%
    "textWeight": 0.3,      // 关键词搜索占 30%
    "maxResults": 10,
    "minScore": 0.1
  },
  "memory": {
    "autoCapture": true,
    "autoRecall": true,
    "duplicateThreshold": 0.95
  }
}
```

**修改配置**：
```bash
npx tsx src/index.ts config set lmStudio.chatModel <模型名>
npx tsx src/index.ts config set knowledgeBase.paths /path/to/docs
```

## LM Studio 设置

1. 下载并加载两个模型：
   - **Chat 模型**：Gemma/Qwen/Llama 等（用户选择）
   - **Embedding 模型**：`nomic-embed-text-v1.5`（GGUF Q8_0，~300MB，768 维）

2. Developer 面板启动 Server（localhost:1234）。两个模型可以同时运行。

3. 确认模型名称：
   ```bash
   curl http://localhost:1234/v1/models | python3 -m json.tool
   ```

4. 配置到 LocalQA：
   ```bash
   npx tsx src/index.ts config set lmStudio.chatModel <实际模型名>
   ```

## 从 OpenClaw 移植的模式

| 模式 | OpenClaw 源文件 | LocalQA 文件 |
|------|----------------|-------------|
| 文档分块算法 | `src/memory/internal.ts:166-247` | `src/utils/chunking.ts` |
| Embedding 归一化 | `src/memory/embeddings.ts:9-16` | `src/lm-client.ts:9-18` |
| 混合搜索评分 | `src/memory/hybrid.ts` | `src/utils/hybrid-merge.ts` |
| Lazy Init + Sentinel | `extensions/memory-lancedb/index.ts:46-87` | `src/storage.ts:38-115` |
| L2 距离转相似度 | `extensions/memory-lancedb/index.ts:108-111` | `src/storage.ts:238-240` |
| 记忆触发规则 | `extensions/memory-lancedb/index.ts:172-206` | `src/memory.ts:9-38` |
| 记忆分类 | `extensions/memory-lancedb/index.ts:208-223` | `src/memory.ts:40-55` |
| 文件监控去抖 | `src/memory/manager.ts:807-841` | `src/file-watcher.ts` |

## 已知问题与解决方案

### 问题 1：向量全零 / 维度不匹配

**现象**：搜索返回全 100% 分数，或报错 "No vector column found to match dimension X"。

**原因**：OpenAI SDK 默认 `encoding_format: "base64"`，LM Studio 不支持导致解码出错。

**解决**：已在 `src/lm-client.ts` 中显式指定 `encoding_format: "float"`。如果重现，运行：
```bash
npx tsx src/index.ts index --force  # 重建索引
```

### 问题 2：Node 24 readline 类型问题

**现象**：`src/cli/chat.ts` 中 `rl.on()` 报类型错误。

**解决**：已用 EventEmitter 类型转换绕过：
```typescript
const emitter = rl as unknown as EventEmitter;
emitter.on("line", handleLine);
```

### 问题 3：切换到 Ollama

如需切换到 Ollama（兼容 OpenAI API）：
```bash
npx tsx src/index.ts config set lmStudio.baseUrl http://localhost:11434/v1
npx tsx src/index.ts config set lmStudio.embeddingModel nomic-embed-text
npx tsx src/index.ts config set lmStudio.chatModel <ollama模型名>
npx tsx src/index.ts index --force
```

`encoding_format: "float"` 对所有 OpenAI 兼容 API 都是安全的。

## 测试状态

**单元测试**：54 tests passing
- `test/chunking.test.ts`：7 tests（分块逻辑）
- `test/hybrid-merge.test.ts`：16 tests（混合搜索评分）
- `test/memory.test.ts`：19 tests（记忆触发规则 + 分类）
- `test/conversation-store.test.ts`：12 tests（会话持久化 CRUD）

**覆盖率目标**：无硬性要求，重点覆盖核心算法。

**运行测试**：
```bash
npx vitest run
```

## 存储布局

```
~/.localqa/
├── config.json              # 用户配置
└── data/
    ├── lancedb/             # LanceDB 数据目录
    │   ├── document_chunks.lance/   # 文档向量表（支持 FTS）
    │   └── memories.lance/          # 记忆向量表
    ├── conversations/       # 对话会话持久化
    │   └── {uuid}.json      # 单个会话（id, title, messages, timestamps）
    ├── file-index.json      # 文件哈希/mtime 索引
    └── embedding-cache.json # embedding 缓存（SHA256→向量）
```

## 命令速查

| 命令 | 功能 |
|------|------|
| `npx tsx src/index.ts init` | 交互式初始化引导 |
| `npx tsx src/index.ts health` | 检查 LM Studio 连接和模型 |
| `npx tsx src/index.ts config` | 查看当前配置 |
| `npx tsx src/index.ts config set <key> <val>` | 设置配置项 |
| `npx tsx src/index.ts index [--force]` | 索引/重建索引 |
| `npx tsx src/index.ts search <query>` | 搜索知识库 |
| `npx tsx src/index.ts chat` | 交互式 RAG 聊天 |
| `npx tsx src/index.ts chat --resume [id]` | 恢复上次/指定会话 |
| `npx tsx src/index.ts status` | 查看统计信息 |
| `npx tsx src/index.ts memory list` | 列出记忆 |
| `npx tsx src/index.ts memory search <query>` | 搜索记忆 |
| `npx tsx src/index.ts memory forget <id>` | 删除记忆 |

**Chat 内置命令**：

| 命令 | 功能 |
|------|------|
| `/quit` 或 `/exit` | 退出聊天 |
| `/clear` | 清空对话，下条消息开始新会话 |
| `/history` | 显示当前对话历史 |
| `/sessions` | 列出最近保存的会话 |

## 代码风格

- TypeScript strict mode
- ESM 模块
- 异步操作用 async/await
- 类型优先，避免 `any`
- 简洁注释说明非显而易见的逻辑
- 文件尽量保持在 ~500 LOC 以内

## 下一步可能的工作

- [x] 实现对话历史的持久化和恢复（v0.2.0）
- [x] 添加交互式 init 引导命令（v0.2.0）
- [ ] 添加 Web UI（可选）
- [ ] 支持更多文件类型（Office 文档、图片 OCR）
- [ ] 添加更多 CLI 配置命令（如设置 vectorWeight）
- [ ] 实现增量索引的进度显示
- [ ] 支持多个知识库（workspace 概念）

## 参考文档

- 完整技术设计：`docs/technical-design.md`（6 大章节，包含数学原理、算法伪代码、架构图）
- OpenClaw 源码：`/Users/shml/develop/projects/openclaw`（参考实现模式）

## Agent 协作提示

当前项目位于 `/Users/shml/develop/projects/localqa`，与 OpenClaw 项目（`/Users/shml/develop/projects/openclaw`）是独立的。所有核心功能已完成并可正常使用。

**重要提醒**：
1. 使用 `npx tsx src/index.ts` 执行 CLI，不要尝试直接运行 `bun`（bun 未在环境中）
2. 修改代码后运行 `npx tsc --noEmit` 类型检查 + `npx vitest run` 测试
3. `encoding_format: "float"` 是关键修复，不要移除
4. 向量维度由 `getEmbeddingDim()` 自动检测，不要硬编码
5. 所有从 OpenClaw 移植的代码都已标注来源，修改时参考原实现
