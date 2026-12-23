#!/usr/bin/env node
// tools/patch-magic-context.js
//
// 给 @elvisw/dsh-magic-context 打「按会话排除项目记忆」的补丁。
//
// 为什么需要：Magic Context 的 project-memories 是按工作目录共享的，同一个
// /sdcard/DSH工作区 下所有会话看到同一份记忆。把 A 会话的完整历史注入到 B 会话后，
// B 会话仍然会看到本项目其它会话的记忆（比如插件开发），模型会被带偏。
//
// 补丁效果：在 Magic Context 的 pre-step 里读 `memory.excludeSessions` 配置，
// 命中列表的会话召回结果被清空，<project-memories> 不再渲染。
//
// 用法：
//   node tools/patch-magic-context.js            # 打补丁（幂等）
//   node tools/patch-magic-context.js --check    # 只检查状态
//   node tools/patch-magic-context.js --revert   # 回滚
//
// 重装 Magic Context（升级/重装依赖）后需要重新运行一次。

import { readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = join(HERE, '..')
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')

// 候选目录：显式指定 > 插件本地 > 各 profile > 全局安装。
// 不写死任何机器相关路径，换台机器也能自己找。
function candidateDirs() {
  const dirs = []
  if (process.env.DSH_MAGIC_CONTEXT_DIR) dirs.push(process.env.DSH_MAGIC_CONTEXT_DIR)
  dirs.push(join(PKG_ROOT, 'node_modules', '@elvisw', 'dsh-magic-context'))
  const profiles = join(DSH_HOME, 'profiles')
  const current = process.env.DSH_PROFILE
  if (current) dirs.push(join(profiles, current, 'node_modules', '@elvisw', 'dsh-magic-context'))
  try {
    for (const name of readdirSync(profiles)) {
      dirs.push(join(profiles, name, 'node_modules', '@elvisw', 'dsh-magic-context'))
    }
  } catch {}
  dirs.push('/opt/dsh/node_modules/@elvisw/dsh-magic-context')
  return [...new Set(dirs)]
}

const CANDIDATES = candidateDirs()

function locate() {
  for (const dir of CANDIDATES) {
    const f = join(dir, 'lib', 'dsh', 'pre-step.js')
    if (existsSync(f)) return { dir, file: f }
  }
  return null
}

const MARK = '记忆工坊：允许按会话排除项目记忆'

const IMPORT_OLD = 'import { liveBoolean, liveRoute, liveString } from "./volatile.js";'
const IMPORT_NEW = 'import { liveBoolean, liveRoute, liveString, liveValue } from "./volatile.js";'

const ANCHOR_OLD = `    const { ctx, config, stores, journal, llm, reduceTracker, lane, projects, seenSessions, activePolicy } = deps;
    const { seenIdentities, sessionIdentity } = projects;`

const ANCHOR_NEW = `    const { ctx, config, stores, journal, llm, reduceTracker, lane, projects, seenSessions, activePolicy } = deps;
    // 记忆工坊：允许按会话排除项目记忆（memory.excludeSessions）。
    // 用途：把某个会话的完整历史注入到另一个会话后，避免它同时看到本项目其它会话的
    // 记忆（那些记忆会让模型误以为自己在做别的事）。
    const excludeMemorySessions = new Set(
        (liveValue(config.memory?.excludeSessions) || [])
            .filter((x) => typeof x === 'string' && x.length > 0),
    );
    const { seenIdentities, sessionIdentity } = projects;`

const RECALL_OLD = `                const memories = memoryRecall?.recall({`
const RECALL_NEW = `                const recalledMemories = memoryRecall?.recall({`

const FILTER_ANCHOR = `                // WP8: the user profile. Its own read with its own watermark — the
                // profile is unaffected by project identity, and this lane can be
                // switched off (\`memory.global.user.render\`, default true) without
                // touching memory recall at all.`

const FILTER_NEW = `                // 记忆工坊：本会话被标记为「不读项目记忆」时，把召回结果清空，
                // <project-memories> 就不会渲染（renderBaseline 只在 lines 非空时输出）。
                const memories = excludeMemorySessions.has(sessionId) && recalledMemories !== undefined
                    ? {
                        ...recalledMemories,
                        lines: [],
                        newLines: [],
                        rows: [],
                        newRows: [],
                        eligibleIds: [],
                        baselineIds: [],
                        eligibleRows: [],
                    }
                    : recalledMemories;
                // WP8: the user profile. Its own read with its own watermark — the
                // profile is unaffected by project identity, and this lane can be
                // switched off (\`memory.global.user.render\`, default true) without
                // touching memory recall at all.`

function backup(file) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const dest = `${file}.bak-${stamp}`
  copyFileSync(file, dest)
  return dest
}

function apply(file) {
  let s = readFileSync(file, 'utf8')
  if (s.includes(MARK)) {
    console.log('already patched:', file)
    return 'already'
  }
  const steps = [
    [IMPORT_OLD, IMPORT_NEW, 'import liveValue'],
    [ANCHOR_OLD, ANCHOR_NEW, 'exclude list'],
    [RECALL_OLD, RECALL_NEW, 'rename recall'],
    [FILTER_ANCHOR, FILTER_NEW, 'filter block'],
  ]
  for (const [from, to, label] of steps) {
    if (!s.includes(from)) {
      console.error(`MISS: ${label} — 这个版本的 Magic Context 结构不同，补丁未应用。`)
      return 'miss'
    }
    s = s.replace(from, to)
  }
  const bak = backup(file)
  writeFileSync(file, s)
  console.log('patched:', file)
  console.log('backup :', bak)
  return 'patched'
}

function revert(file) {
  const dir = dirname(file)
  const baks = readdirSync(dir)
    .filter((n) => n.startsWith('pre-step.js.bak-'))
    .sort()
  if (baks.length === 0) {
    console.error('no backup found in', dir)
    return 'no-backup'
  }
  const latest = join(dir, baks[baks.length - 1])
  copyFileSync(latest, file)
  console.log('reverted from:', latest)
  return 'reverted'
}

const target = locate()
if (!target) {
  console.error('找不到 @elvisw/dsh-magic-context，检查过：')
  for (const c of CANDIDATES) console.error('  ' + c)
  process.exit(1)
}

const arg = process.argv[2]
if (arg === '--check') {
  const s = readFileSync(target.file, 'utf8')
  console.log('package:', target.dir)
  console.log('patched:', s.includes(MARK))
  process.exit(s.includes(MARK) ? 0 : 2)
}
if (arg === '--revert') {
  console.log(revert(target.file))
  process.exit(0)
}
console.log(apply(target.file))
