# Lance 格式深度解析

> Lance 是 AI 时代的数据格式，LanceDB 是建在其上的数据库。
> 本文解析 Lance 格式的内部结构和设计原理。

## 1. Lance 是什么

```
Lance   → 数据文件格式（类比 Parquet、ORC）
LanceDB → 建在 Lance 之上的数据库（类比 DuckDB 建在 Parquet 之上）
```

### 为什么需要新格式

Parquet 为全表扫描优化，AI 场景需要随机访问：

```
大数据：SELECT AVG(price) FROM orders WHERE date > '2024-01'
        → 全表扫描，Parquet 擅长

AI：    找最相似的 10 条记录 → 取出原文
        → 先搜索（随机访问）→ 再取数据（点查）
        → Parquet 很慢
```

Lance 论文（arXiv:2504.15247）：**随机访问比 Parquet 快最多 2000 倍**。

| 特性 | Parquet | Lance |
|------|---------|-------|
| 优化目标 | 全表扫描 | 随机访问 + 全表扫描都快 |
| 读一条记录 | 3+ 次 IO | 1-2 次 IO |
| 向量存储 | 非设计目标 | 原生支持 |
| 数据版本 | 无 | 内置 MVCC |
| 追加写入 | 重写 Row Group | 新建 fragment，O(新数据) |

## 2. Lance 与 Arrow 的血缘关系

```
Apache Arrow → 内存中列式数据格式标准（"数据的通用语言"）
Arrow IPC    → 零反序列化但无压缩、随机访问差
Parquet      → 压缩好、扫描快，但读回 Arrow 需解码、随机访问极慢
Lance        → 兼容 Arrow 内存表示 + 压缩接近 Parquet + 随机访问远超 Parquet
```

LanceDB 查询返回的数据可直接被 Arrow 生态工具消费（DuckDB、Polars、PyTorch DataLoader），无需格式转换。

## 3. Lance 在表格式生态中的位置

```
Delta Lake（Databricks）┐
Apache Iceberg（Netflix）├── 建在 Parquet 之上的表格式
Apache Hudi（Uber）     ┘

Lance → 同时替换了底层（数据文件）和上层（元数据管理），合二为一
```

| 能力 | Delta Lake | Iceberg | Lance |
|------|-----------|---------|-------|
| ACID 事务 | 有 | 有 | 有（MVCC） |
| Schema 演进 | 有 | 最好 | 有 |
| 时间旅行 | 有 | 有 | 有 |
| 向量索引 | 无 | 无 | 原生 |
| 随机访问 | 慢 | 慢 | 快 |
| 多模态 | 不擅长 | 不擅长 | 原生 |

## 4. 物理目录结构

```
your_table.lance/
├── data/
│   ├── 0001.lance              ← Fragment（数据文件）
│   ├── 0002.lance
│   └── 0003.lance
├── _versions/
│   ├── 00000001.manifest       ← 版本 1 元数据快照
│   ├── 00000002.manifest
│   └── 00000003.manifest
├── _indices/
│   └── {UUID}/index.idx        ← 向量索引文件
├── _deletions/
│   └── 1-3-{random}.bin        ← 删除记录
└── _transactions/
    └── {version}.txn           ← 事务日志（冲突检测）
```

## 5. Fragment：基本数据单元

```
Parquet Row Group：
  - 必须选大小（64MB? 128MB?），选错影响性能
  - 一个文件里多个 Row Group
  - 读一行可能扫整个 Row Group

Lance Fragment：
  - 每个 Fragment 是独立的 .lance 文件
  - 追加数据 = 新建 Fragment，不动旧文件
  - 每行有全局唯一 Row ID = (fragment_id, local_offset)
```

**关键设计**：数据文件**不可变（immutable）**。好处：
1. 读写不冲突
2. 天然适合 S3（不可变对象）
3. 版本控制只需记录"这个版本包含哪些 Fragment"

## 6. .lance 文件内部布局

```
┌─────────────────────────────┐
│  Data Pages                 │  ← 实际数据，按列存储
├─────────────────────────────┤
│  Column Metadatas           │  ← 每列编码信息、页描述符
├─────────────────────────────┤
│  Column Metadata Offset     │
├─────────────────────────────┤
│  Global Buffers Offset      │
├─────────────────────────────┤
│  Footer                     │  ← 偏移量 + 版本号 + "LANC" 魔数
└─────────────────────────────┘
```

## 7. 自适应编码

根据数据类型大小自动选择编码，这是随机访问快的根因。

### Full Zip 编码（大值 >= 128 字节，如向量 embedding）

```
传统列式：向量数据一块、validity bitmap 另一块、offset 第三块
  → 读一条 3+ 次 IO

Full Zip：一条记录的所有 buffer 交织，按行排列
  → 读一条只需 1 次 IO
```

### Miniblock 编码（小值，如整数、短字符串）

```
数据切成 4-8 KB 小块（一个 NVMe 扇区）
每个小块自包含，用 2 字节 search cache 做二分查找
→ 读一条 1-2 次 IO
```

Parquet 读嵌套类型 `List<String>` 需要 5+ 次 IO。Lance 不论嵌套多深最多 2 次。

## 8. Manifest：版本的"快照"

```
Manifest {
  schema:         完整表 schema
  fragments:      [Fragment 1, Fragment 2, ...]
  version:        3
  timestamp:      2025-06-15T10:30:00Z
  index_metadata: 索引位置
  writer_version: "0.23.0"
}
```

每个版本只是不同的 manifest 指向不同的 Fragment 集合。Fragment 本身不变。
创建新版本只需写一个新 manifest 文件，代价很小。

## 9. 删除的实现：Deletion Vector

```
删除不修改数据文件，而是写删除标记文件：

_deletions/1-3-abc123.bin
  → Fragment 1 中，version 3 时标记为已删除的行

存储方式：
  - 小量删除：Arrow 文件（行号列表）
  - 大量删除：Roaring Bitmap（压缩位图）

查询时：读数据 + 读删除标记 → 过滤掉已删除行
```

频繁删除后需 compaction——删除标记越积越多，查询越慢。

## 10. MVCC 版本控制

### 写操作产生新版本

```
Version 1：manifest → [frag_0001, frag_0002]    共 1000 行
Version 2：追加 200 行，写 frag_0003
           manifest → [frag_0001, frag_0002, frag_0003]
Version 3：删除 50 行，写删除标记
           manifest → [frag_0001(del:50), frag_0002, frag_0003]

各版本 manifest 共存，正在读旧版本的不受影响。
```

### 时间旅行

```python
ds = lance.dataset("table.lance")               # 最新版本
ds_v1 = lance.dataset("table.lance", version=1)  # 历史版本
ds.checkout(4)   # 回滚，毫秒级，不管数据量
```

### 并发写入与冲突解决

```
1. Writer A 写完数据 → 创建事务文件
2. Writer B 写完数据 → 创建事务文件
3. A 原子提交 manifest_v3 → 成功
4. B 提交 manifest_v3 → 失败（已存在）
5. B 读 A 的事务文件检查冲突
6. 不冲突 → B 重建 manifest_v4 提交
7. 冲突 → 报错

原子提交保证：
  本地：rename-if-not-exists
  S3/GCS/Azure：put-if-not-exists
  S3（旧版）：DynamoDB 辅助锁
```

### Compaction 与 Cleanup

```
Compaction：
  1. 合并小 fragment 为大 fragment
  2. 物理删除标记为已删除的行
  3. 清理已 drop 的列
  → 产生新版本

cleanup_old_versions()：
  删除旧 manifest + 只被旧版本引用的数据文件
  → 回收磁盘空间

重要：compaction 后必须重建向量索引（row address 变了）
```

## 11. Schema 演进

Lance 支持高效 schema 演进，不需重写全部数据：

- **加列**：通过 SQL 表达式或 UDF
- **删列**：仅元数据操作（数据留到 compaction 时清理）
- **重命名列**：包括嵌套列
- **类型转换**：只重写该列（如 float32 → float16 压缩 embedding）

## 12. 文件格式版本

| 版本 | 说明 |
|------|------|
| 0.1 | 初始格式 |
| 2.0（stable） | 移除 row groups，改进 null 支持 |
| 2.1（unstable） | 更好的整数/字符串压缩，FSST、Bitpacking |

## 参考资料

- 论文：arXiv:2504.15247 "Lance: Efficient Random Access in Columnar Storage through Adaptive Structural Encodings"
- 格式仓库：github.com/lance-format
- 社区治理：2025 年 11 月成立，Apache 风格三级治理
