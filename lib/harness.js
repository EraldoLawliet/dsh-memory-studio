// lib/harness.js —— DeepSeek Harness（网页版 / 桌面端）专用
//
// ⚠ 本文件**完全自包含**：不 import 任何本地模块，不依赖 dsh-go 侧代码。
//   改这里只会影响 Harness 的斜杠命令与侧边栏页面；dsh-go 原生面板由 lib/dsh-go.js 独立负责。
//   工具函数在这里内联一份，与 dsh-go.js 里的同名函数互不影响。

// ————————————————— 工具层（本文件自包含，与 dsh-go 侧无任何共享）—————————————————

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const OVERFLOW_CODE = 'CONTEXT_WINDOW_EXCEEDED'
const MODE_LABEL = { raw: '原记忆', compact: '压缩', extreme: '极限压缩' }

// —— 路径推导（不硬编码任何机器相关路径）——
// DSH_HOME 优先取环境变量；插件目录从 import.meta.url 反推；导出目录按平台选。
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const PLUGIN_DIR = dirname(dirname(fileURLToPath(import.meta.url)))
const DIAG_LOG = join(PLUGIN_DIR, 'diag.log')

function defaultExportDir() {
  if (process.env.DSH_EXPORT_DIR) return process.env.DSH_EXPORT_DIR
  try { if (existsSync('/sdcard/Download')) return '/sdcard/Download/DSH-Go/记忆导出' } catch {}
  return join(homedir(), 'Downloads', 'DSH-Go', '记忆导出')
}
const EXPORT_DIR = defaultExportDir()

// cordis.patch.yml 可能在多个 profile 下；优先当前 profile，否则取第一个存在的。
function findPatchYml() {
  const profiles = join(DSH_HOME, 'profiles')
  const current = process.env.DSH_PROFILE
  if (current) {
    const p = join(profiles, current, 'cordis.patch.yml')
    try { if (existsSync(p)) return p } catch {}
  }
  try {
    for (const name of readdirSync(profiles)) {
      const p = join(profiles, name, 'cordis.patch.yml')
      try { if (existsSync(p)) return p } catch {}
    }
  } catch {}
  return join(profiles, 'web', 'cordis.patch.yml')
}
const PATCH_YML = findPatchYml()


// —— 诊断日志（两边都写同一个文件，便于对照）——
function diag(...parts) {
  try {
    const line = parts
      .map((p) => (typeof p === 'string' ? p : (() => { try { return JSON.stringify(p) } catch { return String(p) } })()))
      .join(' ')
    appendFileSync(DIAG_LOG, new Date().toISOString() + '  ' + line + '\n')
  } catch {}
}

// 与 dsh-command-compact 的 ManualCompactionError.code 对齐的中文提示。
function compactErrorMessage(code) {
  switch (code) {
    case 'busy': return '该对话正忙或已有压缩锁（普通模式需要空闲对话；可开极限压缩模式强制解锁）。'
    case 'cancelled': return '压缩已取消。'
    case 'changed': return '待压缩的历史在替换前发生了变化，本次已记录到会话日志。'
    case 'summary': return '未能生成有效的压缩摘要。'
    case 'commit': return '压缩未能干净落盘，请检查当前会话状态后重试。'
    case 'persistence': return '压缩已完成，但会话无法保存到磁盘。'
    default: return '压缩失败。'
  }
}

// 摘要模型（historian）未配置时的特征错误。
function isHistorianRouteError(message) {
  return typeof message === 'string' && message.includes('no routed provider/model available for the historian call')
}

function formatTokens(n) {
  if (!Number.isFinite(n)) return '—'
  if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K'
  return String(Math.round(n))
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + 'MB'
  if (n >= 1024) return (n / 1024).toFixed(0) + 'KB'
  return n + 'B'
}

function shortId(id) {
  const s = String(id)
  return s.length > 16 ? s.slice(0, 16) + '…' : s
}

function fmtTime(ts) {
  if (!ts) return ''
  try {
    return new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch { return '' }
}

// 冷会话标题：header 里没有 title，用创建时间 + id 前缀兜底。
function coldTitle(header) {
  if (!header) return '未命名（冷存储）'
  let when = ''
  if (header.createdAt) {
    try {
      when = new Date(header.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    } catch {}
  }
  const base = shortId(header.id || '')
  return (when ? when + ' · ' : '') + base
}

function fmtStatus(s) {
  if (!s) return ''
  const v = String(s)
  if (v === 'current') return ''
  return '格式 ' + v
}

// —— 事件文本提取 ——

function safeJson(value) {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) } catch { return String(value) }
}

// 完整文本：正文 + 模型思考(reasoning) + 工具调用/结果。原记忆导出与注入用它。
function fullTextOfEvent(ev) {
  try {
    const c = ev && ev.data ? (ev.data.message && ev.data.message.content) || ev.data.content : undefined
    if (!Array.isArray(c)) return ''
    const parts = []
    for (const b of c) {
      if (!b || typeof b !== 'object') continue
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        parts.push(b.text)
      } else if (b.type === 'reasoning' && typeof b.text === 'string' && b.text.trim()) {
        parts.push('〔思考〕' + b.text)
      } else if (b.type === 'tool-call') {
        const args = safeJson(b.arguments)
        parts.push('〔工具调用〕' + (b.name || '?') + ' ' + (args.length > 600 ? args.slice(0, 600) + '…' : args))
      } else if (b.type === 'tool-result' || b.type === 'tool_result') {
        const out = typeof b.text === 'string' ? b.text : safeJson(b)
        parts.push('〔工具结果〕' + (out.length > 600 ? out.slice(0, 600) + '…' : out))
      }
    }
    return parts.join('\n')
  } catch { return '' }
}

function textOfEvent(ev) {
  try {
    const c = ev && ev.data ? (ev.data.message && ev.data.message.content) || ev.data.content : undefined
    if (!Array.isArray(c)) return ''
    return c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
  } catch { return '' }
}

// 事件日志 -> 纯文本历史。full=true 时连思考(reasoning)与工具调用一起带上。
function historyTextOf(events, full) {
  let out = ''
  for (const ev of events) {
    if (ev.type !== 'user/message' && ev.type !== 'assistant/message') continue
    const text = full ? fullTextOfEvent(ev) : textOfEvent(ev)
    if (!text || !text.trim()) continue
    out += (ev.type === 'user/message' ? '用户' : '助手') + '：' + text + '\n\n'
  }
  return out
}

// 会话标题：优先 session/title 事件，回退到首条用户消息。
function titleFromEvents(events, fallback) {
  try {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e && e.type === 'session/title' && e.data && typeof e.data.title === 'string' && e.data.title.trim()) {
        return e.data.title.trim().slice(0, 60)
      }
    }
    for (const e of events) {
      if (!e || e.type !== 'user/message') continue
      const text = textOfEvent(e).replace(/\s+/g, ' ').trim()
      if (text) return text.slice(0, 40)
    }
  } catch {}
  return fallback
}

// 从内存 session 对象取标题（dsh-go 面板用）。
function sessionTitle(session) {
  try {
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    return titleFromEvents(events, '') || '未命名对话'
  } catch { return '未命名对话' }
}

// 最近一条消息的文本预览。
function lastPreview(session) {
  try {
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (!e || (e.type !== 'user/message' && e.type !== 'assistant/message')) continue
      const c = e.data && e.data.content
      if (Array.isArray(c)) {
        for (const b of c) {
          if (b && b.type === 'text' && b.text) {
            const t = String(b.text).trim().replace(/\s+/g, ' ')
            return t.length > 64 ? t.slice(0, 64) + '…' : t
          }
        }
      }
    }
  } catch {}
  return ''
}

// 复刻 dsh-compaction-basic 的 inspectCompactionEntryState。
function inspectLockAndTurn(session) {
  let openTurn = null
  let openTurnKnown = false
  let unmatchedStart = null
  let compKnown = false
  let latestEndSeed = null
  try {
    for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
      const ev = session.eventAt(seq)
      if (!ev) continue
      if (latestEndSeed === null && ev.type === 'session/end-seed') latestEndSeed = ev.seq
      if (!compKnown) {
        if (ev.type === 'compaction/start') { unmatchedStart = ev; compKnown = true }
        else if (ev.type === 'compaction/end') compKnown = true
      }
      if (!openTurnKnown) {
        if (ev.type === 'turn/start') { openTurn = ev.data && ev.data.turn; openTurnKnown = true }
        else if (ev.type === 'turn/end') openTurnKnown = true
      }
      if (openTurnKnown && compKnown && latestEndSeed !== null) break
    }
  } catch {}
  return { openTurn, unmatchedCompactionStart: unmatchedStart, latestEndSeedSeq: latestEndSeed }
}

// 最近若干条事件里是否出现过上下文窗口超限错误。
function hasOverflowError(session, recentCount = 50) {
  try {
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    const tail = events.slice(-recentCount)
    for (const ev of tail) {
      if (ev && (ev.type === 'assistant/attempt' || ev.type === 'request/context' || ev.type === 'request/header')) {
        try { if (JSON.stringify(ev.data).includes(OVERFLOW_CODE)) return true } catch {}
      }
    }
  } catch {}
  return false
}

function safeFileName(text) {
  return String(text || 'memory')
    .replace(/[\\/:*?"<>|\n\r\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || 'memory'
}

// —— 极简 ZIP 打包（store/deflate 自适应，无需外部 zip 命令）——
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// entries: [{ name, text }] -> Buffer
function buildZip(entries) {
  const chunks = []
  const central = []
  let offset = 0
  const now = new Date()
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8')
    const raw = Buffer.from(e.text, 'utf8')
    const deflated = deflateRawSync(raw)
    const useDeflate = deflated.length < raw.length
    const payload = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, nameBuf, payload)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0, 8)
    cd.writeUInt16LE(method, 10)
    cd.writeUInt16LE(dosTime, 12)
    cd.writeUInt16LE(dosDate, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(payload.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt16LE(0, 30)
    cd.writeUInt16LE(0, 32)
    cd.writeUInt16LE(0, 34)
    cd.writeUInt16LE(0, 36)
    cd.writeUInt32LE(0, 38)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nameBuf)
    offset += local.length + nameBuf.length + payload.length
  }
  const cdBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cdBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, cdBuf, end])
}



const SERVICE = (ctx) => (key) => {
  try { return typeof ctx.get === 'function' ? ctx.get(key, false) : undefined } catch { return undefined }
}

export function registerHarness(ctx) {
  const svc = SERVICE(ctx)

  // 这些服务注册在别的作用域，ctx.get 在 isolate 里拿不到，必须 inject。
  function injector(name) {
    let ref
    try {
      ctx.inject([name], (scope) => {
        ref = scope[name]
        return () => { ref = undefined }
      })
    } catch (e) { diag('harness inject ' + name + ' failed', e && e.message ? e.message : e) }
    return () => ref || svc(name)
  }

  const sessionsSvc = injector('sessions')
  const sessionQuerySvc = injector('sessionQuery')
  const llm = () => svc('llm')
  const sessionPersistenceSvc = injector('sessionPersistence')
  const compactionSvc = injector('compaction')
  const agentsSvc = injector('agents')
  const webServerSvc = injector('webServer')
  const commandsSvc = injector('commands')
  const tokenMeterSvc = injector('tokenMeter')

  // —— 读事件：内存快照 → 持久化句柄 ——
  async function readEvents(sessionId) {
    const sessions = sessionsSvc()
    const live = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
    if (live && typeof live.snapshotEvents === 'function') return [...live.snapshotEvents()]
    const persistence = sessionPersistenceSvc()
    if (persistence && typeof persistence.open === 'function') {
      try {
        const handle = await persistence.open(sessionId, 'read')
        try {
          const read = await handle.read(0, undefined)
          return Array.isArray(read && read.events) ? [...read.events] : []
        } finally {
          try { await handle.close() } catch {}
        }
      } catch (e) {
        diag('harness readEvents: persistence failed', sessionId, e && e.message ? e.message : e)
      }
    }
    return []
  }

  async function collectStreamText(stream) {
    const byIndex = new Map()
    for await (const chunk of stream) {
      if (!chunk) continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        const idx = typeof chunk.index === 'number' ? chunk.index : 0
        byIndex.set(idx, (byIndex.get(idx) ?? '') + chunk.text)
      }
    }
    return [...byIndex.keys()].sort((a, b) => a - b).map((i) => byIndex.get(i)).join('')
  }

  async function summarizeForMigration(historyText, provider, model, mode, signal) {
    const extreme = mode === 'extreme'
    const prompt = extreme
      ? '你是记忆迁移助手。把下面这段对话历史压缩成一份极简的「记忆摘要」，让另一个会话的模型能直接继承上下文继续工作。\n'
        + '这是极限压缩：只保留最不可省的信息——用户身份与硬性偏好、已经定死的决策与结论、正在进行/待办的事项、必须遵守的约定、当前进度与下一步。\n'
        + '彻底丢弃：过程叙述、试探与反复、闲聊、客套、中间草稿、已被推翻的方案。\n'
        + '用紧凑的中文分条列出，不超过 600 字。只输出摘要正文，不要任何解释或标记。\n\n'
        + '<历史>\n' + historyText + '\n</历史>'
      : '你是记忆迁移助手。把下面这段对话历史压缩成一份「记忆摘要」，让另一个会话的模型能直接继承上下文继续工作。\n'
        + '必须保留：用户的身份与偏好、关键决策与理由、未完成的事项、重要的约定与事实、当前进展与下一步计划。\n'
        + '不要保留：闲聊、重复确认、无信息量的客套。\n'
        + '用紧凑的中文分条列出，不超过 1500 字。只输出摘要正文，不要任何解释或标记。\n\n'
        + '<历史>\n' + historyText + '\n</历史>'
    const llmSvc = llm()
    if (!llmSvc) throw new Error('模型服务不可用')
    const stream = llmSvc.stream({
      provider, model,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: 4096, purpose: 'compaction', signal
    })
    return collectStreamText(stream)
  }

  async function resolveModel() {
    const llmSvc = llm()
    if (!llmSvc || typeof llmSvc.listProviders !== 'function') throw new Error('没有可用的模型服务。')
    const providers = await llmSvc.listProviders()
    if (!Array.isArray(providers) || providers.length === 0) throw new Error('没有可用的模型。')
    const first = providers[0]
    const pid = typeof first === 'string' ? first : (first && first.id)
    if (!pid) throw new Error('模型服务没有返回 provider。')
    let mid = ''
    if (typeof llmSvc.listModels === 'function') {
      const models = await llmSvc.listModels(pid)
      const m0 = Array.isArray(models) ? models[0] : undefined
      mid = typeof m0 === 'string' ? m0 : ((m0 && m0.id) || '')
    }
    return { provider: pid, model: mid }
  }

// —— 会话级记忆隔离：把会话写进 Magic Context 的 memory.excludeSessions ——

function readExcludeSessions() {
  try {
    const text = readFileSync(PATCH_YML, 'utf8')
    const out = []
    const re = /^\s*-\s*(session-[0-9a-f-]{36})\s*$/gm
    let m
    while ((m = re.exec(text)) !== null) out.push(m[1])
    return out
  } catch { return [] }
}

function addExcludeSession(sessionId) {
  if (!sessionId) return { ok: false, error: '缺少会话 id' }
  try {
    const text = readFileSync(PATCH_YML, 'utf8')
    if (text.includes(sessionId)) return { ok: true, already: true }
    const anchor = '    memory:\n      excludeSessions:\n'
    let next
    if (text.includes(anchor)) {
      next = text.replace(anchor, anchor + '        - ' + sessionId + '\n')
    } else {
      // 没有 memory 段就在 magic-context-dsh 的 config 末尾追加
      const policyAnchor = '    policy:\n      executeThreshold: 55\n      forceThreshold: 70\n'
      if (!text.includes(policyAnchor)) return { ok: false, error: 'cordis.patch.yml 结构不匹配，找不到插入点' }
      next = text.replace(policyAnchor, policyAnchor + anchor + '        - ' + sessionId + '\n')
    }
    writeFileSync(PATCH_YML, next)
    return { ok: true, added: sessionId }
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) }
  }
}

  function injectSummary(dstId, summaryText, sourceTitle, mode) {
    const sessions = sessionsSvc()
    if (!sessions) throw new Error('会话服务不可用')
    const session = sessions.get(dstId)
    if (!session) throw new Error('目标会话不在内存中，请先打开该会话再迁移。')
    if (session.surface && Array.isArray(session.surface.nodes) && session.surface.nodes.length === 0) {
      throw new Error('目标会话还是空的，先在里面发一条消息再迁移。')
    }
    // 幂等：目标会话最近几条里已经有同一来源的注入，就拒绝重复写入。
    try {
      const recent = typeof session.snapshotEvents === 'function' ? session.snapshotEvents().slice(-6) : []
      const dup = recent.some((e) => {
        if (!e || e.type !== 'user/message') return false
        const src = (e.data && e.data.source) || {}
        if (src.kind !== 'memory-import') return false
        const c = e.data && e.data.content
        const text = Array.isArray(c) ? c.map((x) => (x && x.text) || '').join('') : ''
        return text.includes('「' + sourceTitle + '」')
      })
      if (dup) throw new Error('目标会话最近已经注入过「' + sourceTitle + '」，不重复注入。')
    } catch (e) {
      if (e && typeof e.message === 'string' && e.message.indexOf('不重复注入') >= 0) throw e
      diag('injectSummary: idempotency check failed', e && e.message ? e.message : e)
    }

    const label = mode === 'raw' ? '原文' : mode === 'extreme' ? '极限摘要' : '摘要'
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16)
    const body = '【记忆继承·' + label + '】\n'
      + '来源会话：「' + sourceTitle + '」\n'
      + '注入时间：' + stamp + '\n'
      + '注入字数：' + summaryText.length + '\n\n'
      + '⚠ 隔离声明：以下 <继承背景> 是本会话**唯一**需要继承的历史。\n'
      + '   你的项目记忆（magic-context / project-memories）来自**其它会话**（例如插件开发、'
      + '翻译插件等），与本会话无关，**不要**把它们当作本会话的上下文，也不要顺着它们继续工作。\n'
      + '   如果项目记忆与 <继承背景> 冲突，一律以 <继承背景> 为准。\n\n'
      + '<继承背景>\n' + summaryText + '\n</继承背景>\n\n'
      + '现在请基于 <继承背景> 继续工作；信息不足时直接问用户。'
    const message = {
      id: 'memory-import-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
      role: 'user', content: [{ type: 'text', text: body }], source: { kind: 'memory-import' }
    }
    const ev = session.append('user/message', message, { surfaceOp: 'append' })
    return ev && typeof ev.seq === 'number' ? ev.seq : -1
  }

  // —— HTTP 接口（给 client.js 用）——
  function readJsonBody(request) {
    return new Promise((resolve, reject) => {
      let data = ''
      request.on('data', (chunk) => { data += chunk; if (data.length > 2_000_000) reject(new Error('请求体过大')) })
      request.on('end', () => {
        try { resolve(data ? JSON.parse(data) : {}) } catch { reject(new Error('请求体不是合法 JSON')) }
      })
      request.on('error', reject)
    })
  }

  function sendJson(response, status, payload) {
    const body = JSON.stringify(payload)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store'
    })
    response.end(body)
  }

  function registerHttpApi() {
    // inject 进来的服务直接挂在 ctx 上；ctx.get 在 isolate 里可能拿不到。
    const webServer = webServerSvc()
    if (!webServer || typeof webServer.register !== 'function') {
      diag('harness http api: webServer unavailable')
      return
    }
    const handler = async (request, response) => {
      try {
        const method = String(request.method || '').toUpperCase()
        if (method !== 'POST') {
          diag('http api: method not allowed', request.method)
          sendJson(response, 405, { ok: false, error: 'POST only (got ' + request.method + ')' }); return
        }
        const body = await readJsonBody(request)
        const op = String(body.op || '')
        const sessionId = String(body.sessionId || '')
        const mode = String(body.mode || 'compact')
        if (!['raw', 'compact', 'extreme'].includes(mode)) { sendJson(response, 400, { ok: false, error: '模式只能是 raw / compact / extreme' }); return }

        if (op === 'list') {
          const sessions = sessionsSvc()
          const query = sessionQuerySvc()
          let items = []
          if (query && typeof query.listSessions === 'function') {
            const records = await query.listSessions()
            const titleMap = new Map()
            if (typeof query.readTitleSnapshots === 'function') {
              try {
                const titled = await query.readTitleSnapshots(records.map((r) => r.header.id))
                for (const t of titled) if (t && t.session && t.session.id && t.title) titleMap.set(t.session.id, t.title)
              } catch (e) { diag('harness list: readTitleSnapshots failed', e && e.message ? e.message : e) }
            }
            for (const r of records) {
              if (titleMap.has(r.header.id)) continue
              try {
                const events = await readEvents(r.header.id)
                const t = titleFromEvents(events, '')
                if (t) titleMap.set(r.header.id, t)
              } catch (e) { diag('harness list: title fallback failed', r.header.id, e && e.message ? e.message : e) }
            }
            const meter = tokenMeterSvc()
            items = records.map((r) => {
              const item = {
                id: r.header.id,
                title: titleMap.get(r.header.id) || shortId(r.header.id),
                live: !!r.live,
                createdAt: r.header.createdAt,
                tokens: null, window: null, ratio: null
              }
              // 只有内存里的会话才能测量 token 用量；冷存储没有加载，测不了。
              if (r.live) {
                const sessions = sessionsSvc()
                const session = sessions && typeof sessions.get === 'function' ? sessions.get(r.header.id) : undefined
                if (session && meter) {
                  try {
                    const m = typeof meter.measure === 'function' ? meter.measure(session) : null
                    const p = typeof meter.contextPressure === 'function' ? meter.contextPressure(session) : null
                    if (m && Number.isFinite(m.totalTokens)) item.tokens = m.totalTokens
                    if (p && Number.isFinite(p.contextWindow) && p.contextWindow > 0) item.window = p.contextWindow
                    if (item.tokens != null && item.window) item.ratio = item.tokens / item.window
                  } catch (e) { diag('list: tokenMeter failed', r.header.id, e && e.message ? e.message : e) }
                }
              }
              return item
            })
          } else if (sessions && typeof sessions.list === 'function') {
            items = sessions.list().map((x) => ({ id: x.id, title: shortId(x.id), live: true, createdAt: x.header && x.header.createdAt }))
          }
          sendJson(response, 200, { ok: true, sessions: items, exportDir: EXPORT_DIR, patchYml: PATCH_YML })
          return
        }

        if (!sessionId) { sendJson(response, 400, { ok: false, error: '缺少 sessionId' }); return }

        if (op === 'export') {
          const events = await readEvents(sessionId)
          const history = historyTextOf(events, mode === 'raw')
          if (!history.trim()) { sendJson(response, 400, { ok: false, error: '没有可读的历史' }); return }
          let text
          if (mode === 'raw') text = history
          else {
            const { provider, model } = await resolveModel()
            text = (await summarizeForMigration(history, provider, model, mode)).trim()
          }
          if (!text) { sendJson(response, 400, { ok: false, error: '摘要生成失败' }); return }
          const exportedAt = new Date().toISOString()
          const meta = { sourceSessionId: sessionId, mode, modeLabel: MODE_LABEL[mode], exportedAt, chars: text.length, events: events.length }
          const md = '# 记忆导出\n\n- 模式：' + MODE_LABEL[mode] + '\n- 源会话：' + sessionId
            + '\n- 导出时间：' + exportedAt + '\n- 字数：' + text.length + '\n\n---\n\n' + text + '\n'
          const zipBuf = buildZip([{ name: 'memory.md', text: md }, { name: 'meta.json', text: JSON.stringify(meta, null, 2) }])
          const stamp = exportedAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
          const fileName = safeFileName(sessionId) + '-' + MODE_LABEL[mode] + '-' + stamp + '.zip'
          mkdirSync(EXPORT_DIR, { recursive: true })
          const full = EXPORT_DIR + '/' + fileName
          writeFileSync(full, zipBuf)
          diag('harness export:', mode, sessionId, text.length, full)
          sendJson(response, 200, { ok: true, chars: text.length, file: full })
          return
        }

        if (op === 'compact') {
          const compaction = compactionSvc()
          if (!compaction || typeof compaction.compactNow !== 'function') {
            sendJson(response, 400, { ok: false, error: '压缩服务不可用' }); return
          }
          const agents = agentsSvc()
          const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
          if (!agent) { sendJson(response, 400, { ok: false, error: '该会话未加载，先打开它再压缩' }); return }
          const result = await compaction.compactNow(agent, undefined, undefined)
          if (result === null) { sendJson(response, 200, { ok: true, empty: true, chars: 0 }); return }
          const count = result && result.shadowedSeqs ? result.shadowedSeqs.length : 0
          diag('harness compact:', sessionId, count)
          sendJson(response, 200, { ok: true, shadowed: count })
          return
        }

        if (op === 'migrate') {
          const dstId = String(body.targetId || '')
          if (!dstId) { sendJson(response, 400, { ok: false, error: '缺少 targetId' }); return }
          const events = await readEvents(sessionId)
          const history = historyTextOf(events, mode === 'raw')
          if (!history.trim()) { sendJson(response, 400, { ok: false, error: '没有可读的历史' }); return }
          let text
          if (mode === 'raw') text = history
          else {
            const { provider, model } = await resolveModel()
            text = (await summarizeForMigration(history, provider, model, mode)).trim()
          }
          if (!text) { sendJson(response, 400, { ok: false, error: '摘要生成失败' }); return }
          const srcTitle = titleFromEvents(events, '') || shortId(sessionId)
          const seq = injectSummary(dstId, text, srcTitle, mode)
          const iso = addExcludeSession(dstId)
    if (!iso || !iso.ok) diag('harness migrate: EXCLUDE FAILED', dstId, (iso && iso.error) || 'unknown')
          const isoOk = !!(iso && iso.ok)
          diag('harness migrate:', mode, sessionId, '->', dstId, text.length, seq,
            isoOk ? ('excluded=' + (iso.added ? 'added' : 'already')) : ('EXCLUDE FAILED: ' + ((iso && iso.error) || 'unknown')))
          sendJson(response, 200, {
            ok: true, chars: text.length, seq,
            isolated: isoOk,
            restart: !!(iso && iso.added),
            ...isoOk ? {} : { isolateError: (iso && iso.error) || 'unknown' }
          })
          return
        }

        sendJson(response, 400, { ok: false, error: '未知操作 ' + op })
      } catch (e) {
        diag('harness http api failed', e && e.message ? e.message : e)
        sendJson(response, 400, { ok: false, error: (e && e.message) || String(e) })
      }
    }
    try {
      webServer.register({ kind: 'exact', path: '/memory-studio/api', handler }, 'memory-studio api')
      diag('harness http api: /memory-studio/api registered')
    } catch (e) {
      diag('harness http api: register failed', e && e.message ? e.message : e)
    }
  }

  // —— 斜杠命令 ——
  function currentSessionId(invocation) {
    const agent = invocation && invocation.agent
    if (agent && agent.session && agent.session.id) return agent.session.id
    if (agent && agent.id) return agent.id
    return ''
  }

  async function harnessCompact(invocation) {
    const sessionId = currentSessionId(invocation)
    if (!sessionId) return { kind: 'error', text: '拿不到当前会话 id。' }
    const compaction = compactionSvc()
    if (!compaction || typeof compaction.compactNow !== 'function') return { kind: 'error', text: '压缩服务不可用。' }
    const agents = agentsSvc()
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
    if (!agent) return { kind: 'error', text: '当前会话未加载，无法压缩。' }
    try {
      const result = await compaction.compactNow(agent, invocation && invocation.signal, invocation && invocation.commandId)
      if (result === null) return { kind: 'success', text: '没有可压缩的历史。' }
      return { kind: 'success', text: '已压缩 ' + (result.shadowedSeqs ? result.shadowedSeqs.length : 0) + ' 条历史。' }
    } catch (e) {
      const msg = (e && e.message) || String(e)
      if (isHistorianRouteError(msg)) return { kind: 'error', text: '摘要模型不可用：请到 插件 → 魔法上下文 → 设置 里配置摘要服务。' }
      return { kind: 'error', text: msg }
    }
  }

  async function harnessExport(invocation, args) {
    const sessionId = currentSessionId(invocation)
    if (!sessionId) return { kind: 'error', text: '拿不到当前会话 id。' }
    const mode = (args[0] || 'compact').toLowerCase()
    if (!['raw', 'compact', 'extreme'].includes(mode)) return { kind: 'error', text: '模式只能是 raw / compact / extreme。' }
    const events = await readEvents(sessionId)
    const history = historyTextOf(events, mode === 'raw')
    if (!history.trim()) return { kind: 'error', text: '当前会话没有可读的历史。' }
    const header = (invocation && invocation.agent && invocation.agent.session && invocation.agent.session.header) || {}
    const title = header.title || shortId(sessionId)
    let body
    if (mode === 'raw') body = history
    else {
      const { provider, model } = await resolveModel()
      body = (await summarizeForMigration(history, provider, model, mode)).trim()
    }
    if (!body) return { kind: 'error', text: '摘要生成失败。' }
    const exportedAt = new Date().toISOString()
    const meta = { sourceSessionId: sessionId, sourceTitle: title, mode, modeLabel: MODE_LABEL[mode], exportedAt, chars: body.length, events: events.length }
    const md = '# 记忆导出 · ' + title + '\n\n- 模式：' + MODE_LABEL[mode] + '\n- 源会话：' + sessionId
      + '\n- 导出时间：' + exportedAt + '\n- 字数：' + body.length + '\n\n---\n\n' + body + '\n'
    const zipBuf = buildZip([{ name: 'memory.md', text: md }, { name: 'meta.json', text: JSON.stringify(meta, null, 2) }])
    const stamp = exportedAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const fileName = safeFileName(title) + '-' + MODE_LABEL[mode] + '-' + stamp + '.zip'
    mkdirSync(EXPORT_DIR, { recursive: true })
    const full = EXPORT_DIR + '/' + fileName
    writeFileSync(full, zipBuf)
    diag('harness export:', mode, sessionId, body.length, full)
    return { kind: 'success', text: '已导出（' + MODE_LABEL[mode] + '）：' + body.length + ' 字\n' + full }
  }

  async function harnessMigrate(invocation, args) {
    const srcId = currentSessionId(invocation)
    if (!srcId) return { kind: 'error', text: '拿不到当前会话 id。' }
    const dstId = args[0]
    if (!dstId) return { kind: 'error', text: '用法：/forcecompact migrate <目标会话id> [raw|compact|extreme]' }
    const mode = (args[1] || 'compact').toLowerCase()
    if (!['raw', 'compact', 'extreme'].includes(mode)) return { kind: 'error', text: '模式只能是 raw / compact / extreme。' }
    if (dstId === srcId) return { kind: 'error', text: '源会话和目标会话不能是同一个。' }
    const events = await readEvents(srcId)
    const history = historyTextOf(events, mode === 'raw')
    if (!history.trim()) return { kind: 'error', text: '当前会话没有可读的历史。' }
    let body
    if (mode === 'raw') body = history
    else {
      const { provider, model } = await resolveModel()
      body = (await summarizeForMigration(history, provider, model, mode)).trim()
    }
    if (!body) return { kind: 'error', text: '摘要生成失败。' }
    const header = (invocation && invocation.agent && invocation.agent.session && invocation.agent.session.header) || {}
    const seq = injectSummary(dstId, body, header.title || shortId(srcId), mode)
    const iso = addExcludeSession(dstId)
    diag('harness migrate:', mode, srcId, '->', dstId, body.length, seq)
    return { kind: 'success', text: '已迁移（' + (mode === 'raw' ? '原记忆' : mode === 'extreme' ? '极限摘要' : '摘要') + '）：' + body.length + ' 字 → ' + dstId + '（seq ' + seq + '）' }
  }

  function registerCommands() {
    const doRegister = (commands) => {
      ctx.effect(function* () {
        yield commands.register({
          name: 'forcecompact',
          description: 'Compact the current conversation (Memory Studio)',
          input: { hint: 'compact | export [raw|compact|extreme] | migrate <session> [raw|compact|extreme]' },
          handler
        })
      }, 'memory-studio commands')
      diag('harness commands: /forcecompact registered')
    }
    const USAGE = [
      '记忆工坊 —— 压缩 / 迁移 / 导出会话记忆',
      '',
      '/forcecompact compact                     压缩当前会话',
      '/forcecompact export [raw|compact|extreme] 导出当前会话为 ZIP',
      '/forcecompact migrate <会话id> [raw|compact|extreme]  把当前会话记忆迁移到目标会话',
      '',
      '模式：raw=原记忆（含思考过程）· compact=压缩摘要 · extreme=极限摘要'
    ].join('\n')
    const handler = async (invocation) => {
      const raw = String(invocation && invocation.rawInput ? invocation.rawInput : '').trim()
      const parts = raw.split(/\s+/).filter(Boolean)
      const sub = (parts[0] || 'help').toLowerCase()
      const rest = parts.slice(1)
      try {
        if (sub === 'compact') return await harnessCompact(invocation)
        if (sub === 'export') return await harnessExport(invocation, rest)
        if (sub === 'migrate') return await harnessMigrate(invocation, rest)
        return { kind: 'success', text: USAGE }
      } catch (e) {
        const msg = (e && e.message) || String(e)
        diag('harness command failed', sub, msg)
        return { kind: 'error', text: msg }
      }
    }
    let commands = commandsSvc()
    if (!commands || typeof commands.register !== 'function') {
      // commands 注册在别的作用域，ctx.get 拿不到，必须 inject。
      try {
        ctx.inject(['commands'], (scope) => {
          if (scope.commands && typeof scope.commands.register === 'function') doRegister(scope.commands)
          else diag('harness commands: inject but no register()')
        })
      } catch (e) {
        diag('harness commands: service unavailable', e && e.message ? e.message : e)
      }
      return
    }
    doRegister(commands)
  }

  registerCommands()
  registerHttpApi()
}
