# merge-on-commit

[English](README.md) · **简体中文**

[![CI](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml/badge.svg)](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![git](https://img.shields.io/badge/git-%3E%3D2.40-orange.svg)](https://git-scm.com/)

**多个 agent（或 agent 加人）共用一个 git 工作区时，git 不会提醒你"这次提交的内容已经落后了"：后提交的人用自己那份旧内容，把别人刚提交的改动整份覆盖——不报错、不冲突、无声无息。**

merge-on-commit 是一个装一次就生效的 git 钩子。每次 `git commit` 前，它检查暂存内容是否基于旧版本；是，就自动三方合并再提交；合不上，就把冲突标记写进文件并照常提交，交给提交的人自己解——不阻塞任何人。

不建分支、不建 worktree、不改工作流。

> 核心约 600 行 · 零依赖 · 只要求 git >= 2.40

**给谁用**

- 一个仓库里同时跑多个 agent 的团队
- agent 和人在同一个 checkout 里协作的团队
- 有后台脚本（格式化、代码生成、迁移）会和人在同一目录里改文件的项目

**不给谁用**

- 已经用 `git worktree` 给每个 agent 隔离了目录的团队——你们没有这个问题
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
| 基于旧版本，冲突 | 提交冲突标记，信息里记 `Merge-Conflict: <id>` |
| 内容是最新的 | 什么都不做 |

## 为什么并发有价值

**两个 agent 同时改同一个文件是常态，不该需要轮流。**

没有提交时合并的话，每个 agent 各读一遍、各改一遍、各提交一次；后提交的那次会静默覆盖前一次写进去的内容。不报错、不冲突、没有提示。

有了 merge-on-commit，第二次提交基于旧版本时，pre-commit 钩子会做一次三方合并——`base` 是两个写者共同开始的版本，`ours` 是暂存内容，`theirs` 是另一个 agent 已提交的内容——然后提交合并结果。两边改到不同区域时，两份改动都保留。

如果两边改到同一区域，提交照样落地，冲突标记原样保留，提交信息里记下冲突 id（见[冲突](#冲突)）。标记长这样：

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
- 改到同一处 → 真冲突，标出来等人或 agent 决定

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

## agent：跨过暂存区提交

普通 `git commit` 只能提交磁盘上的内容。agent 改的是私有副本、或者不能惊动别人写到一半的文件时，需要提交**不在工作区里**的内容，这就是 `moc commit`：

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

谁提交谁解，解决后正常提交即可：钩子发现 HEAD 还带着标记，就不再合并、原样提交，并自动补一行 `Resolve: 6195547c6ba1`。查看未解决的：

```bash
moc status
moc status --json
```

## 限制

- **钩子可以被绕过**：IDE 提交（libgit2）、`git commit --no-verify`、改掉 `core.hooksPath` 都不会跑。用 `moc doctor` 和 `status` 审计。
- **删除、改名、二进制文件跳过**，原样保留。
- **工作区会落后于 HEAD**：合并后提交比磁盘新，这是故意的（工具从不写别人可能正在写的文件）。需要时自己 `git checkout -- <path>`。
- **共享工作区无法隔离测试**：同一棵树里测试看得到彼此。重测试循环建议用 worktree。
- **要求 git >= 2.40**（`merge-tree --write-tree --merge-base`）。

## 常见问题

**和 `git worktree` 的区别？** worktree 是空间隔离（一人一目录），本工具是时间隔离（一目录，提交时合并）。重任务仍值得开 worktree，小改动不值得。

**和 jj 的区别？** jj 每个 workspace 一个目录，冲突可以提交；本工具坚持一个目录，只借用冲突处理方式。

**会重写历史吗？** 不会。它只决定"这次提交的内容"，已有提交一概不动。

**会动工作区吗？** 钩子和 `moc commit` 都不动；只有你自己 `git checkout` 时 git 才会动。

**两个 agent 同时提交会怎样？** `update-ref <new> <old>` 是 CAS，输的一方合并后重试。没有锁文件、没有守护进程。

## 开发

```bash
git clone https://github.com/d86e/merge-on-commit
cd merge-on-commit
npm test          # node:test，零依赖
```

## 许可

MIT
