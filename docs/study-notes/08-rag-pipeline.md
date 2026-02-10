# 第五层：RAG 管线编排

> 把前四层串在一起，形成完整的"提问→回答"通路。
> 核心问题：怎么把检索到的内容喂给 LLM，让它给出有依据、不编造的回答。

## 1. 完整 6 步流程

**代码位置**：`src/rag.ts`

```
用户提问："page cache 和 buffer cache 有什么区别"
  │
  ├─① 记忆召回（autoRecall）
  │   embed(问题) → searchMemories(limit=3, minScore=0.3)
  │   → 找到 "我在看 Linux 内核源码" 等相关记忆
  │
  ├─② 文档检索（hybridSearch）
  │   → 第四层的混合搜索 → 命中相关 chunks
  │
  ├─③ 上下文拼装
  │   system prompt + <relevant-memories> + <knowledge-base> + 对话历史 + 当前问题
  │
  ├─④ 流式生成
  │   LM Studio chat completion (stream: true)
  │
  ├─⑤ 历史追加
  │   conversationHistory.push(user, assistant)
  │   保留最近 20 条消息（10 轮）
  │
  └─⑥ 记忆捕获（autoCapture）
      tryCapture(用户消息)
      触发规则匹配 → embed + 去重 → 存入 memories 表
```

## 2. 上下文拼装——消息排列顺序

```typescript
// rag.ts:52-67
messages = [
  { role: "system", content: SYSTEM_PROMPT },           // ① 角色定义
  { role: "system", content: memories + documents },    // ② 检索上下文
  ...recentHistory,                                     // ③ 对话历史
  { role: "user", content: userMessage },               // ④ 当前问题
]
```

### 排列逻辑

```
① system prompt 最先 → LLM 最重视的指令（system 权重最高）
② 检索上下文紧随 → 作为 system 消息，LLM 视为"背景知识"
③ 对话历史在中间 → 提供多轮连贯性
④ 当前问题最后 → 离生成位置最近，LLM 有"近因效应"
```

### 为什么上下文放在历史之前

```
上下文在历史之后：LLM 可能把 context 当成新一轮对话的一部分
上下文在历史之前：context 作为 system 消息 = "背景知识"
                  history + question = "交互过程"
→ 确保 LLM 优先参考知识库而非对话记忆
```

## 3. System Prompt 设计

```
You are a knowledgeable personal assistant powered by a local knowledge base.
You answer questions using the provided context from the user's documents and memories.
If the context doesn't contain enough information to answer, say so honestly.
Always cite the source file and line numbers when referencing specific documents.
Respond in the same language as the user's question.
```

五句话对应 **RAG 四大质量准则**：

| 准则 | 对应句子 | 防止的失败模式 |
|------|---------|--------------|
| 忠实性（Faithfulness） | "using the provided context" | 用训练知识编造 |
| 诚实性（Honesty） | "say so honestly" | 没依据时硬编 |
| 可追溯性（Traceability） | "cite the source file and line numbers" | 无法验证 |
| 自然性（Naturalness） | "same language as the user's question" | 语言不匹配 |

**面试怎么说**：RAG 的 prompt 工程不是调花活，是在设置防线。每条规则防止一种具体的失败模式。

## 4. 检索上下文的格式

```typescript
// rag.ts:98-104
`<knowledge-base>
Relevant documents:

[1] linux/memory.md:45-68 (score: 85%)
Page cache 是 Linux 用来缓存文件数据的...

[2] linux/buffer.md:12-30 (score: 72%)
Buffer cache 是对块设备的缓存...
</knowledge-base>`
```

### 设计要素

| 要素 | 目的 |
|------|------|
| 序号 `[1] [2]` | LLM 能引用（"根据 [1]，..."） |
| 位置 `path:line-line` | 用户能去原文验证 |
| 分数 `(score: 85%)` | LLM 知道可信度高低，优先参考高分 |
| XML 标签 | 明确边界，区分知识库 vs 对话 vs 记忆 |
| snippet（前 200 字符） | 上下文窗口经济学：多放几条摘要优于一条全文 |

## 5. 对话历史管理

```typescript
const recentHistory = this.conversationHistory.slice(-20); // 10 轮
```

### 为什么限制 20 条

```
上下文窗口预算：

  system prompt:      ~200 tokens
  memories:           ~300 tokens
  documents:          ~2000 tokens
  conversation:       ???
  current question:   ~50 tokens

  不限制 → 聊 50 轮后历史占 10000+ tokens
  → 挤掉文档上下文 → RAG 退化成普通聊天
```

```
太少（4 条）：LLM 忘记 2 轮前的内容，追问体验差
太多（100 条）：历史挤占知识库空间
20 条（10 轮）：覆盖大多数连续追问，又不过度占用窗口
```

## 6. 记忆系统

### 自动捕获触发规则

**代码位置**：`src/memory.ts:9-38`

```
触发正则（MEMORY_TRIGGERS）：
  /remember/i         → "请记住..."
  /prefer|like|love/i → "我喜欢用 Vim"
  /decided|will use/i → "决定用 PostgreSQL"
  /\+\d{10,}/         → 电话号码
  /[\w.-]+@[\w.-]+/   → 邮箱
  /my\s+\w+\s+is/i    → "my name is..."
  /always|never/i      → "I always use..."

五道过滤（shouldCapture）：
  ① 长度 10-500 → 太短无意义，太长可能是粘贴代码
  ② 不含 <relevant-memories> → 排除系统标签
  ③ 不含 XML 标签对 → 排除系统消息
  ④ 不含 Markdown 格式 → 排除 LLM 格式化回复
  ⑤ emoji ≤ 3 → 排除纯表情
```

**设计意图**：只捕获用户主动表达的个人信息和偏好，过滤掉系统消息、LLM 回复、噪声。

**为什么过滤很重要**：不过滤可能把 LLM 回复误存为用户记忆。比如 LLM 说"你可以用 PostgreSQL"被存为记忆，下次错误地告诉用户"你说过要用 PostgreSQL"。

### 记忆分类

```typescript
// memory.ts:40-55
preference → "我喜欢用 Vim"          → 推荐时优先考虑
decision   → "项目决定用 Go"          → 技术讨论以此为前提
entity     → 电话/邮箱/名字           → 身份信息
fact       → "服务器有 32GB 内存"      → 事实性约束
other      → 无法分类
```

分类帮助 LLM 理解记忆性质——偏好可灵活处理，决定应尊重，事实必须遵循。

### 向量去重（95% 阈值）

```typescript
// memory.ts:89-97
const existing = await this.storage.searchMemories(
  vector, 1, this.config.duplicateThreshold  // 0.95
);
if (existing.length > 0) return null;
```

```
"我喜欢用 Vim" 和 "我喜欢用 Vim 编辑器" → 相似度 ~97% → 视为重复
"我喜欢用 Vim" 和 "我喜欢用 Emacs" → 相似度 ~85% → 不重复
```

95% 是经验值——捕获表述略不同的重复，又不误杀语义不同的内容。

### 记忆召回对回答的影响

```
已存记忆：
  [preference] "我喜欢用 TypeScript"
  [fact] "我的项目用 LanceDB"

用户提问："帮我设计数据处理模块"

召回命中 → 拼装到上下文：
  <relevant-memories>
  - [preference] 我喜欢用 TypeScript
  - [fact] 我的项目用 LanceDB
  </relevant-memories>

LLM 回答自然使用 TypeScript + LanceDB
→ 不需要用户每次重复背景信息
```

minScore=0.3（比文档搜索的 0.1 更高）——低分记忆插入上下文反而干扰 LLM，不如不召回。

## 7. 6 个步骤的执行顺序

```
① 记忆召回  →  需要用户消息
② 文档检索  →  需要用户消息（可与 ① 并行，当前串行）
③ 上下文拼装 →  依赖 ①② 结果
④ 流式生成  →  依赖 ③
⑤ 历史追加  →  依赖 ④ 的 LLM 回复
⑥ 记忆捕获  →  只依赖用户消息，但放最后
```

### ⑥ 为什么放最后

```
放在 ② 之前 → 新记忆可能在 ① 被召回（刚存就自我召回）
放在 ④ 之前 → embed + 去重 = 额外延迟，用户等更久
放在 ⑥     → 先回答（④ 流式输出，用户已在看）→ 再静默捕获
```

### ① 和 ② 可以并行

都只依赖 userMessage。代码里串行是为了简单——并行需 Promise.all 增加错误处理复杂度，当前规模性能提升不明显。

## 8. 流式生成

```typescript
const response = await this.lm.chat(messages, {
  stream: opts?.stream, onChunk: opts?.onChunk,
});
```

```
非流式：[等 5 秒空白] → [突然出现 500 字]
流式：  Page [0.1s] cache [0.1s] 是 [0.1s] Linux...
```

总时间没变，但感知延迟（perceived latency）完全不同。LLM 应用中流式输出是标配。

## 9. 五层完整串联

```
用户问："page cache 和 buffer cache 有什么区别"
  │
  │  ┌─────────── 第五层：RAG 编排 ───────────┐
  │  │                                        │
  ├─►│ ① 记忆召回                              │
  │  │   embed() ◄─── 第一层                   │
  │  │   searchMemories() ◄─── 第二层          │
  │  │                                        │
  ├─►│ ② 文档检索                              │
  │  │   hybridSearch() ◄─── 第四层            │
  │  │     ├ vectorSearch ◄─── 第一层+第二层    │
  │  │     ├ ftsSearch ◄─── 第二层             │
  │  │     └ merge                            │
  │  │       chunks ◄─── 第三层产出            │
  │  │                                        │
  │  │ ③ 拼装 → ④ 生成 → ⑤ 存历史 → ⑥ 捕获     │
  │  └────────────────────────────────────────┘
  ▼
  "根据 linux/memory.md:45-68，Page cache 和 buffer cache 的区别在于..."
```

每层的产出是上层的输入：
- 第一层（Embedding）→ 给第二、四层提供向量化能力
- 第二层（存储）→ 给第三、四、五层提供持久化和检索接口
- 第三层（预处理）→ 产出可检索的 chunks
- 第四层（混合搜索）→ 产出排序好的检索结果
- 第五层（RAG 编排）→ 串联所有层产出最终回答

## 面试级总结

> RAG 管线通过 6 步流程将用户问题转化为有依据的回答：记忆召回、文档检索、上下文拼装、流式生成、历史追加、记忆捕获。上下文以 XML 标签区分记忆和知识库，作为 system 消息置于对话历史之前，确保 LLM 优先参考检索到的知识。System prompt 设定四大准则——忠实性、诚实性、可追溯性、语言匹配——防止幻觉和过度自信。记忆系统通过正则触发 + 五道过滤实现自动捕获，95% 向量相似度去重防止语义重复。对话历史限制 20 条消息平衡连贯性和上下文窗口预算。记忆捕获置于末位避免增加响应延迟。

## 五层总面试级总结

> **完整 RAG 架构**：底层 Embedding 将文本映射到高维向量空间，L2 归一化统一距离度量。存储层基于 LanceDB 嵌入式向量数据库，双表设计分离文档和记忆，Sentinel Row 初始化 schema，两级缓存最小化重复计算。预处理层通过行累积分块算法将文档切分为可检索的 chunk，增量索引借助文件哈希和 Embedding 缓存实现高效更新。检索层采用向量 + BM25 混合搜索，按 chunk ID 做 outer join 加权融合，FTS 不可用时自动降级。应用层通过 6 步 RAG 管线串联所有层，XML 标签区分上下文类型，System prompt 设定忠实性和可追溯性准则，记忆系统自动捕获用户偏好和决策。整个系统全本地运行，零外部 API 调用。
