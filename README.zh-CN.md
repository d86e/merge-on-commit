# merge-on-commit

[English](README.md) · **简体中文**

[![CI](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml/badge.svg)](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![git](https://img.shields.io/badge/git-%3E%3D2.40-orange.svg)](https://git-scm.com/)

**多个智能体（或智能体加人）共用一个 git 工作区时，git 不会提醒你"这次提交的内容已经落后了"：后提交的人用自己那份旧内容，把别人刚提交的改动整份覆盖——不报错、不冲突、无声无息。**

merge-on-commit 是一个装一次就生效的 git 钩子。每次 `git commit` 前，它先拒绝脏提交（暂存内容里的冲突标记、工作区里未跟踪的垃圾——见[提交前脏检查](#提交前脏检查)），再检查暂存内容是否基于旧版本；是，就自动三方合并再提交；合不上，先自动重试机械性冲突（import 并集 + 仓库自带格式化器，见[机械性冲突的自动回收](#机械性冲突的自动回收)）；仍冲突的部分才把标记写进文件并照常提交，交给提交的人自己解——不阻塞任何人。

不建分支、不建 worktree、不改工作流。

> 核心约 900 行 · 零依赖 · 只要求 git >= 2.40

**给谁用**

- 一个仓库里同时跑多个智能体的团队
- 智能体和人同在同一个 checkout 里协作的团队
- 有后台脚本（格式化、代码生成、迁移）会和人在同一目录里改文件的项目

**不给谁用**

- 已经用 `git worktree` 给每个智能体隔离了目录的团队——你们没有这个问题
- 想阻止两个进程同时写同一个文件的人——那是操作系统的事；本工具在提交时把两次写合并好

---

## 问题

```bash
# 终端 A：开始改 index.js

# 终端 B：改了同一个文件并提交
git commit -am "B: 第 3 行"

# 终端 A：提交它读到的旧内容
git commit -am "A: 第 1 行"     # B 的改动没了，无任何提示
```

git 只在"合并两条历史"时报冲突。对"两个写者共用一个工作区"，它完全没有概念：后提交的人，提交的是自己读到的整份内容。

## 为什么 git 自己解决不了

- `git commit` 只是打包暂存区。它不知道你从哪一版开始改的，也就没有"另一个版本"可比。
- 唯一能报冲突的时机是 merge / rebase，而它们的前提是**先分叉**（分支或 worktree）。
- `git worktree` 能隔离目录，但一份目录要装一份依赖；对"就想在一个目录里干活"的人来说太重。
- 自己写脚本？你要先回答"我提交的内容是不是基于旧版本"——这正是本工具做的。

## 它做什么

| 情况 | 行为 |
| --- | --- |
| 基于旧版本，能合 | 提交三方合并的结果 |
| 基于旧版本，冲突 | 先自动回收机械性冲突（格式化 / import），仍冲突的部分带标记提交并记 `Merge-Conflict: <id>` |
| 内容是最新的 | 什么都不做 |

## 为什么并发有价值

**两个智能体同时改同一个文件是常态，不该需要轮流。**

没有提交时合并的话，每个智能体各读一遍、各改一遍、各提交一次；后提交的那次会静默覆盖前一次写进去的内容。不报错、不冲突、没有提示。

有了 merge-on-commit，第二次提交基于旧版本时，pre-commit 钩子会做一次三方合并——`base` 是两个写者共同开始的版本，`ours` 是暂存内容，`theirs` 是另一个智能体已提交的内容——然后提交合并结果。两边改到不同区域时，两份改动都保留。

如果两边改到同一区域，提交照样落地；写标记之前钩子会先对冲突路径重试一次机械性回收，只有仍然冲突的片段保留标记，提交信息里记下 `Merge-Conflict` id（见[冲突](#冲突)）。标记长这样：

```
<<<<<<< HEAD
const timeout = 30;
=======
const timeout = 60;
>>>>>>> staged
```

解决的办法：把文件改成你想要的组合（通常是两边都要），删掉标记，`git add` 后再提交一次。没有任何改动会被悄悄丢掉：别人的改动要么已经合进来，要么以标记的形式摆在眼前。

## 什么叫"三方"合并

```
            起点 base            两个写者共同的那一版
          /          \
       ours         theirs       各自写出来的版本
          \          /
           合并结果
```

只有两份"改完的"文件，你只知道它们不一样，不知道谁动了哪一行，只能整份二选一。加上共同起点，就能算 `base -> ours` 和 `base -> theirs`：

- 改的位置不重叠 → 自动合起来（甲改第 1 行、乙改第 3 行，结果两处都在）
- 改到同一处 → 真冲突，标出来等人或智能体决定

## 30 秒体验

```bash
npx merge-on-commit init

# 终端 A
vi index.js            # 改第 1 行

# 终端 B
vi index.js            # 改第 3 行
git commit -am "agent: 第 3 行"

# 终端 A
git commit -am "A: 第 1 行"   # 两处改动都在
```

## 安装

```bash
npx merge-on-commit init       # 安装 .git/hooks/{pre-commit,prepare-commit-msg}
npx merge-on-commit doctor     # 检查 git 版本与钩子状态
```

也可以全局安装：

```bash
npm install -g merge-on-commit
cd /path/to/repo && moc init
```

不用 npm（直接用源码）：

```bash
git clone https://github.com/d86e/merge-on-commit
cd /path/to/repo && node /path/to/merge-on-commit/bin/moc.js init
```

已存在的 `pre-commit` / `prepare-commit-msg` 会被保留并自动链式调用。

装出来的钩子不含任何机器路径。提交时按顺序解析 `moc`：仓库自己的 `node_modules/.bin`
（正常 npm 安装）、`PATH`、`npx --yes merge-on-commit@latest`；都解析不到就打印一行提示，
放行提交。钩子不绑定执行 `init` 的 node 或 checkout。只有 `moc init --pin` 会在
`.git/merge-on-commit/config.json` 里记录绝对钩子目录（该文件从此只对本机有效）；默认配置
只记录工具名、版本与安装时间。

## 智能体：跨过暂存区提交

普通 `git commit` 只能提交磁盘上的内容。智能体改的是私有副本、或者不能惊动别人写到一半的文件时，需要提交**不在工作区里**的内容，这就是 `moc commit`：

```bash
moc commit -m "agent: index.js" --set index.js=/tmp/agent-index.js
moc commit -m "fix" src/app.ts          # 提交 src/app.ts 的工作区版本
```

它只写对象、基于 `HEAD` 造一棵树、用 `update-ref <new> <old>` 推进分支——索引、其他暂存路径、磁盘上的每个文件都原封不动。如果 `HEAD` 期间前进了，它会合并而不是覆盖。

## 合并起点怎么来

起点是"写者当时看到的那一版"，没有任何东西能直接观测。钩子用文件 mtime 反推：文件最后一次写入之前的那次提交。

两个保护让猜测偏安全（起点偏旧 → 冲突可见；起点偏新 → 静默丢改动）：

1. 如果推出来就是 `HEAD`，说明 `HEAD` 在最后一次写入前就已存在——退回一个提交；
2. `moc commit --base <path>=<sha>` 与 `bases.json` 可以让调用方钉死起点。

这是本工具诚实的弱点。

## 冲突

冲突不阻塞提交：标记进文件，信息里记 id。

```
Merge-Conflict: 6195547c6ba1
Conflicted-Paths: index.js
```

自动重试把所有冲突路径都回收时，不写标记：提交记为 `Merged-Stale: <paths>`，不留给人工。
仍有冲突片段时才写入上面的标记；谁提交谁解，解决后正常提交即可：钩子发现 HEAD 还带着标记，就不再合并、原样提交，并自动补一行 `Resolve: 6195547c6ba1`。查看未解决的：

```bash
moc status
moc status --json
```

### 机械性冲突的自动回收

这是从直接三方合并升级为自动回收：以前冲突文件会直接带着标记提交；现在写标记之前，钩子只对**真正冲突的路径**重试一次：

1. **import 并集**：若一个冲突块两侧只有单行 `import`、`export ... from` 或 `require`
   语句（允许注释与空行），则替换为去重并集。保留注释、顺序稳定（当前侧在前，另一侧
   独有的语句追加在后）、不删除任何一行，因此副作用 import 的顺序不变。含其它代码的
   冲突块原样保留。
2. **重新规范化后再合并**：如果仓库配置并安装了格式化器（`.prettierrc*`、
   `prettier.config.*`、`package.json#prettier`，其次 `.eslintrc*`、
   `eslint.config.*`、`package.json#eslintConfig`），先用它格式化 base/ours/theirs，
   再用 `git merge-file` 重新合并。没有可用格式化器时退化为**保守的空白规范化**：
   CRLF/CR 归一为 LF（写回时恢复原行尾）、去掉行尾空白、只保留一个结尾换行。
3. 仍然冲突的部分保留标记，照旧以 `Merge-Conflict:` 提交；重试把所有冲突路径都回收时
   提交是干净的，记为 `Merged-Stale: <paths>`，不再需要人工。格式化器报错、崩溃或超时都
   按 fail-open 处理：提交结果与没有重试时完全一致。

限制：import 并集只处理单行 import——多行 import 留给人工；冲突块里只要还有其它代码
就原样保留；没有冲突的路径永远不会被格式化或改写。预算：单个冲突文件 5 秒，整轮 15 秒。
不新增依赖——只有仓库自己已安装格式化器时才会调用。逃生口：
`MOC_RENORMALIZE_DISABLE=1 git commit ...` 直接提交原始标记。

### 为什么暂不做 AST merge

把两边解析成语法树、合并后再打印出来，看起来是机械回收之后的自然下一步，但钩子刻意不这么做：

- **研究级。** 正确的 AST merge 要覆盖每种语言的每种构造，以及周边生成代码；这个方向的已知
  做法仍是研究原型，不适合放进 `git commit` 的关键路径。
- **静默的语义错误。** 语法合法的树仍可能丢掉副作用、或只取一边的语义，提交会成功，却是看似
  合理的错代码。冲突标记会显式失败，这才是合并工具该有的行为。
- **语言与格式成本。** 每种语言、格式化器和文件类型都要解析器与打印器；不支持的文件终究要
  兜底，而打印器会重写作者没碰过的行。
- **依赖与钩子延迟成本。** 解析器对一个目前零依赖的工具来说太重，而且放进 pre-commit 钩子会
  给每次提交增加延迟。

所以现在只回收机械冲突：import 并集、一次用仓库自己的格式化器做的重规范化、用于落分支的分层
合并列车，以及其余仍冲突部分的标记。语义合并要先有自己的分阶段设计；等它落地后这节会重新校对。

## 提交前脏检查

在三方合并动任何东西之前，钩子会先拒绝一个已经脏了的提交。两项检查都零依赖、毫秒级：

1. 暂存文件里的残留冲突标记会拒绝提交（exit 1），stderr 打印 git 的原始报告和受影响文件。
   尾随空白只提示、不再拒绝提交——真实文档经常带尾随空格，首次基线提交不能被它卡死。
2. 未跟踪且未被忽略、看起来像垃圾的文件：`*.log`、`*.tmp`、`temp.*`、`test.log`、
   `temp.json`、`*.orig`、`*.rej`、`*.bak`、`.DS_Store`。它们会被逐条列出并拒绝提交——
   脏工作区不该留给下一个智能体继承。

**从不检查**（两项检查都不看）：`.hive/`、`.claude/`、`.codex/`、`.dsh/`、`.zsh/`、
`.agents/`、`.cursor/`、`.vscode/`、`.idea/`。这些是工具与宿主的状态目录：里面文件可能含
任意文本（lesson 可能引用冲突标记），绝不能因此让所有 agent 的提交罢工。用
`MOC_CHECK_IGNORE="custom/**,**/*.snap"` 追加（逗号分隔或 JSON 数组）。

例外：`MOC_JUNK_ALLOW="keep.log,generated/*.log"`（逗号分隔或 JSON 数组，支持 glob），
`MOC_CHECK_DISABLE=1` 关闭两项检查。检查内部异常按 fail-open 处理：提交继续进入合并步骤。

钩子内顺序：脏检查 → 三方合并 → 机械回收。若同时安装了 hive-consensus，其可选的
任务 scope 校验属于同一条 pre-commit 钩子链。

## 合并列车

当一条长期分支需要落到已经前进的目标分支上时，`moc train` 会在临时 worktree 里重放
提交、跑受影响测试，只把通过的部分快进到目标分支。默认分层是 **module**：按 pnpm
workspace 包逐个验收、逐层落地（见[分层合并列车](#分层合并列车按模块局部验收)）。

```bash
moc train --onto main --range main..feature --test "pnpm --filter ...[HEAD] test"
moc train --onto main --range main..feature --layer module   # 有 workspace 时的默认值
# 别名：moc merge-train ...
```

- range 就是普通的 git range（`<base>..<head>`）；提交按从旧到新在临时 worktree 里以
  cherry-pick 重放，你运行命令的那个 checkout 永远不会进入 rebase 或冲突状态。
- `--layer commit` 时，每个提交后运行 `pnpm --filter "...[<parent>]" test`（parent 是该次
  cherry-pick 的基点，因此该过滤器选中被重放提交影响的包）。`--test "<命令>"` 可覆盖，
  命令在 worktree 里用 `sh -c` 执行。没有 pnpm 时跳过测试，并在每条 merged 记录与报告
  中明确写 `tests: skipped: pnpm not found`，绝不默认"测试通过"。module 分层是每个 batch
  跑一次测试（见下一节）。
- `--layer commit` 时，冲突或测试失败的提交会被 **eject**：worktree 回滚到前一状态、该提交
  不落地、报告原因，列车继续处理下一个提交。range 里的 merge commit 会以原因 **skipped**。
  module 分层则是整批落地或整批回滚。
- 所有通过的内容在 worktree 中累积，最后快进到目标分支。目标分支若正被检出，就在那个
  worktree 里做 fast-forward，让索引与工作区一起前进；否则用 old-value CAS 更新 ref。
- 报告按提交（`--layer commit`）或按 batch+包名（`--layer module`）逐行列出
  `merged` / `ejected` / `skipped` 及原因，最后给出汇总与快进结果。只要有内容被 eject，
  退出码为 1；否则为 0。
- 临时 worktree 与其临时 hooks 目录在任何情况下（含异常）都会清理；失败时主 checkout
  保持原样（不会留下 `CHERRY_PICK_HEAD` 或半合并状态）。

限制：`--onto` 必须是本地分支（只有分支才能快进）；merge commit 不会被重放；测试命令面对
的是原样仓库（不会自动安装依赖）；列车只做 fast-forward，从不 push。


### 分层合并列车（按模块局部验收）

默认分层就是 `module`：仓库是 pnpm workspace（`pnpm-workspace.yaml` + 各包的
`package.json` name）时，提交在重放前先按 workspace 包分组。

- 连续修改同一个包的提交归为一个 batch：整批先 cherry-pick，然后只跑该包的
  `pnpm --filter <pkg>... test`（`...` 后缀同时覆盖其 dependents）。整批通过才作为
  一个整体落地；整批失败则作为整体回滚，**不会拖累其它 batch**，报告会写明 batch 的包名与
  最后失败的提交。`--test "<command>"` 可覆盖每批测试命令（每批在 worktree 里跑一次）。
- 同时改动**多个包**的提交按跨包保守处理：单独成为一个 batch，并测试所有涉及的包
  （`pnpm --filter a... --filter b... test`），绝不会被悄悄归到某一个包。
- 不属于任何 workspace 包的提交（根 README、共享配置）成为 `(root)` batch：正常重放，
  但测试明确标注 `skipped: no workspace package`——对它跑任何包测试都没有意义。
- `--layer auto` 表示"有可用 workspace 就用 module，否则 commit"；`--layer module` 在
  没有可用 workspace 时回退到 `--layer commit`，报告里会有 `note:`；`--layer commit`
  保持原来的逐提交行为。

```bash
moc train --onto main --range main..feature            # 默认 layer: module
moc train --onto main --range main..feature --layer commit   # 退回逐提交
```

汇总按 batch 计数（`merged N batches, ejected M batches, ...`），每行都带包名，因此失败只
归因到某一层，而不是整趟列车。

## 限制

- **冲突自动回收是尽力而为**：只处理冲突路径，只有仓库已安装格式化器时才使用它，每个文件
  5 秒（总共 15 秒）；回收不了的仍保留普通冲突标记。
- **import 并集只支持单行语句**：多行 import（以及含其它代码的冲突块）留给人工处理；并集
  从不删除 import。
- **合并列车会跳过 merge commit，且只做快进**：它不能替代对测试覆盖不到部分的审查。
- **分层需要 pnpm workspace**：映射依据 `pnpm-workspace.yaml` 与包的 name；没有 workspace
  时回退到 `--layer commit`。跨包提交单独成批，根目录 batch 的测试会明确标注 skipped，
  而不是跑一个没有意义的测试。

- **钩子可以被绕过**：IDE 提交（libgit2）、`git commit --no-verify`、改掉 `core.hooksPath` 都不会跑。用 `moc doctor` 和 `status` 审计。
- **脏检查默认严格**：命中垃圾模式的未跟踪文件需要先删除、加进 `.gitignore`，或用 `MOC_JUNK_ALLOW` 放行；`MOC_CHECK_DISABLE=1` 是逃生口。
- **删除、改名、二进制文件跳过**，原样保留。
- **工作区会落后于 HEAD**：合并后提交比磁盘新，这是故意的（工具从不写别人可能正在写的文件）。需要时自己 `git checkout -- <path>`。
- **共享工作区无法隔离测试**：同一棵树里测试看得到彼此。重测试循环建议用 worktree。
- **要求 git >= 2.40**（`merge-tree --write-tree --merge-base`）。

## 常见问题

**和 `git worktree` 的区别？** worktree 是空间隔离（一人一目录），本工具是时间隔离（一目录，提交时合并）。重任务仍值得开 worktree，小改动不值得。

**和 jj 的区别？** jj 每个 workspace 一个目录，冲突可以提交；本工具坚持一个目录，只借用冲突处理方式。

**会重写历史吗？** 不会。它只决定"这次提交的内容"，已有提交一概不动。

**会动工作区吗？** 钩子和 `moc commit` 都不动；只有你自己 `git checkout` 时 git 才会动。

**两个智能体同时提交会怎样？** `update-ref <new> <old>` 是 CAS，输的一方合并后重试；没有守护进程，也不需要另外维护协调状态。

## 开发

```bash
git clone https://github.com/d86e/merge-on-commit
cd merge-on-commit
npm test          # node:test，零依赖
```

## 许可

MIT
