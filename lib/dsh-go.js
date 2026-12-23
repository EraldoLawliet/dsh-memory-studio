// lib/dsh-go.js —— dsh-go 原生界面专用（面板 / 胶囊 / 视图 / 动作）
//
// ⚠ 本文件**完全自包含**：不 import 任何本地模块，不依赖 Harness 侧代码。
//   改这里只会影响 dsh-go 原生界面；Harness 网页版由 lib/harness.js 独立负责。
//   工具函数在这里内联一份，与 harness.js 里的同名函数互不影响。

// ————————————————— 工具层（本文件自包含，与 Harness 侧无任何共享）—————————————————

import { randomUUID } from 'node:crypto'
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

const STATUS_TONE = { locked: 'bad', overflow: 'bad', busy: 'warn', warn: 'warn', normal: 'good', cold: 'info' }
const STATUS_ORDER = { locked: 0, overflow: 1, busy: 2, warn: 3, normal: 4, cold: 5 }
const STATUS_ICON = { locked: 'warning', overflow: 'warning', busy: 'time', warn: 'info', normal: 'archive', cold: 'folder' }
const ENGINE_LABEL = '跟随压缩引擎（默认）'

export function createDshGoPanel(ctx) {
  const svc = SERVICE(ctx)

  // —— 服务获取：优先 inject（能跨作用域），退回 get ——
  function injector(name) {
    let ref
    try {
      ctx.inject([name], (scope) => {
        ref = scope[name]
        return () => { ref = undefined }
      })
    } catch (e) { diag('dshgo inject ' + name + ' failed', e && e.message ? e.message : e) }
    return () => ref || svc(name)
  }

  const sessionsSvc = injector('sessions')
  const llm = injector('llm')
  const sessionQuerySvc = injector('sessionQuery')
  const sessionPersistenceSvc = injector('sessionPersistence')
  const compactionSvc = injector('compaction')
  const agentsSvc = injector('agents')
  const tokenMeterSvc = injector('tokenMeter')

  const state = {
    extreme: false,
    multi: false,
    confirmPending: false,
    selectedIds: [],
    scanEntries: null,
    activeJob: null,
    note: '',
    modelKey: 'engine',
    models: null,
    modelSelecting: false,
    migrating: false,
    migrateTarget: '',
    migrateTargets: null,
    migrateJob: null,
    exporting: false,
    exportJob: null
  }
  let scanFailed = ''

  // —— 模型列表 ——
  async function loadModels() {
    const list = [{ provider: 'engine', model: '', label: ENGINE_LABEL }]
    const llmSvc = llm()
    if (!llmSvc) return list
    let providers = []
    try {
      if (typeof llmSvc.listProviders === 'function') providers = await llmSvc.listProviders()
    } catch (e) { diag('dshgo loadModels: listProviders failed', e && e.message ? e.message : e) }
    if (!Array.isArray(providers)) providers = []
    for (const p of providers) {
      const pid = typeof p === 'string' ? p : (p && p.id)
      const pname = (p && p.name) || pid
      if (!pid) continue
      let models = []
      try {
        if (typeof llmSvc.listModels === 'function') models = await llmSvc.listModels(pid)
      } catch (e) { diag('dshgo loadModels: listModels failed', pid, e && e.message ? e.message : e) }
      if (!Array.isArray(models)) models = []
      for (const m of models) {
        const mid = typeof m === 'string' ? m : (m && m.id)
        const mname = (m && m.name) || mid
        if (!mid) continue
        list.push({ provider: pid, model: mid, label: `${String(pname)} · ${String(mname || mid)}` })
      }
    }
    return list
  }

  function ensureModels() {
    if (state.models !== null) return Promise.resolve(state.models)
    return loadModels()
      .then((m) => { state.models = m; diag('dshgo ensureModels: loaded', m.length, 'models'); return m })
      .catch((e) => { diag('dshgo ensureModels: failed', e && e.message ? e.message : e); state.models = []; return [] })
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

  async function summarizeText(provider, model, historyText, signal) {
    const prompt = '你是上下文压缩器。把下面这段对话历史压缩成一段紧凑的中文摘要（不超过 500 字），必须保留：关键决策、未完成的事项、重要的约定与事实、下一步计划。未来接手的模型只能靠这份摘要继续工作，被压缩的原文会从上下文中移除。\n\n<历史>\n' + historyText + '\n</历史>\n\n只输出摘要正文，不要任何解释或标记。'
    const llmSvc = llm()
    if (!llmSvc) throw new Error('模型服务不可用')
    const stream = llmSvc.stream({
      provider, model,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: 4096, purpose: 'compaction', signal
    })
    return collectStreamText(stream)
  }

  // —— 读事件：内存快照 → 持久化句柄 ——
  async function readEvents(sessionId) {
    const sessions = sessionsSvc()
    const live = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
    if (live && typeof live.snapshotEvents === 'function') {
      diag('dshgo readEvents: live', sessionId)
      return [...live.snapshotEvents()]
    }
    const persistence = sessionPersistenceSvc()
    if (persistence && typeof persistence.open === 'function') {
      try {
        const handle = await persistence.open(sessionId, 'read')
        try {
          const read = await handle.read(0, undefined)
          const events = Array.isArray(read && read.events) ? [...read.events] : []
          diag('dshgo readEvents: persistence', sessionId, 'n=' + events.length)
          return events
        } finally {
          try { await handle.close() } catch {}
        }
      } catch (e) {
        diag('dshgo readEvents: persistence failed', sessionId, e && e.message ? e.message : e)
      }
    }
    return []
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
      role: 'user',
      content: [{ type: 'text', text: body }],
      source: { kind: 'memory-import' }
    }
    const ev = session.append('user/message', message, { surfaceOp: 'append' })
    return ev && typeof ev.seq === 'number' ? ev.seq : -1
  }

  function loadMigrateTargets() {
    const srcId = state.selectedIds && state.selectedIds[0]
    state.migrateTargets = (state.scanEntries || [])
      .filter((e) => e.id !== srcId)
      .map((e) => ({ id: e.id, title: e.title || shortId(e.id), subtitle: e.subtitle || '' }))
  }

  async function resolveMigrateModel() {
    if (state.modelKey && state.modelKey !== 'engine') {
      const parts = state.modelKey.split('\n')
      return { provider: parts[0], model: parts[1] || '' }
    }
    const llmSvc = llm()
    if (!llmSvc || typeof llmSvc.listProviders !== 'function') throw new Error('没有可用的模型服务，请先在「摘要模型」里选一个具体模型。')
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

  async function runMigration(mode) {
    const srcId = state.selectedIds && state.selectedIds[0]
    if (!srcId) throw new Error('先在列表里选一个源会话。')
    const dstId = state.migrateTarget
    if (!dstId) throw new Error('先选一个目标会话。')
    if (dstId === srcId) throw new Error('源会话和目标会话不能是同一个。')
    const modeLabel = MODE_LABEL[mode] || '压缩'
    state.migrateJob = { phase: 'reading', text: '读取源会话历史…（' + modeLabel + '注入）', ok: null }
    const events = await readEvents(srcId)
    let history = historyTextOf(events, mode === 'raw')
    if (!history.trim()) throw new Error('源会话没有可读的历史内容。')
    const MAX = 120000
    let truncated = false
    if (history.length > MAX) {
      history = history.slice(0, Math.floor(MAX * 0.55)) + '\n\n……（中间省略）……\n\n' + history.slice(-Math.floor(MAX * 0.45))
      truncated = true
    }
    let body
    if (mode === 'raw') body = history
    else {
      state.migrateJob = { phase: 'summarizing', text: '生成' + modeLabel + '摘要…（历史 ' + history.length + ' 字）', ok: null }
      const { provider, model } = await resolveMigrateModel()
      body = (await summarizeForMigration(history, provider, model, mode)).trim()
      if (!body) throw new Error('摘要生成失败，请重试或换一个模型。')
    }
    state.migrateJob = { phase: 'injecting', text: '注入目标会话…（' + modeLabel + ' ' + body.length + ' 字）', ok: null }
    const srcEntry = (state.scanEntries || []).find((x) => x.id === srcId)
    const title = (srcEntry && srcEntry.title) || shortId(srcId)
    const seq = injectSummary(dstId, body, title, mode)
    // 自动把目标会话登记为「不读项目记忆」：注入的是别人的历史，本项目其它会话的
    // 记忆只会干扰它。写进 cordis.patch.yml，重启引擎后生效。
    const iso = addExcludeSession(dstId)
    const isoOk = !!(iso && iso.ok)
    if (isoOk) diag('dshgo migrate: excluded session from project memories', dstId, iso.added ? 'added' : 'already')
    else diag('dshgo migrate: EXCLUDE FAILED', dstId, (iso && iso.error) || 'unknown')
    const warn = truncated ? '\n\n注意：源历史超过 12 万字，已截断首尾（保留开头背景与结尾进展）。' : ''
    const isoNote = isoOk
      ? '\n\n✓ 已登记「不读项目记忆」（重启引擎后生效）'
      : '\n\n⚠ 记忆隔离登记失败：' + ((iso && iso.error) || '未知错误')
        + '\n   目标会话仍会看到本项目其它会话的记忆，可能被带偏。'
        + '\n   手动修复：在 ' + PATCH_YML + ' 的'
        + '\n   magic-context-dsh.config.memory.excludeSessions 里加上 ' + dstId
    state.migrateJob = {
      phase: 'done',
      text: '迁移完成（' + modeLabel + '注入）：' + body.length + ' 字已写入目标会话（事件 seq ' + seq + '）。\n\n打开目标会话就能看到这条「记忆继承」消息，之后的对话会基于它继续。' + warn + isoNote,
      ok: true
    }
    diag('dshgo migrate: mode=' + mode + ' src=' + srcId + ' dst=' + dstId + ' chars=' + body.length + ' seq=' + seq)
    return { ok: true, seq }
  }

  async function exportMemory(mode) {
    const srcId = state.selectedIds && state.selectedIds[0]
    if (!srcId) throw new Error('先在列表里选一个源会话。')
    const modeLabel = MODE_LABEL[mode] || '压缩'
    state.exportJob = { phase: 'reading', text: '读取源会话历史…（' + modeLabel + '导出）', ok: null }
    const events = await readEvents(srcId)
    const history = historyTextOf(events, mode === 'raw')
    if (!history.trim()) throw new Error('源会话没有可读的历史内容。')
    const srcEntry = (state.scanEntries || []).find((x) => x.id === srcId)
    const title = (srcEntry && srcEntry.title) || shortId(srcId)
    let body
    if (mode === 'raw') body = history
    else {
      state.exportJob = { phase: 'summarizing', text: '生成' + modeLabel + '摘要…（历史 ' + history.length + ' 字）', ok: null }
      const { provider, model } = await resolveMigrateModel()
      body = (await summarizeForMigration(history, provider, model, mode)).trim()
      if (!body) throw new Error('摘要生成失败，请重试或换一个模型。')
    }
    state.exportJob = { phase: 'packing', text: '打包 ZIP…（' + body.length + ' 字）', ok: null }
    const exportedAt = new Date().toISOString()
    const meta = { sourceSessionId: srcId, sourceTitle: title, mode, modeLabel, exportedAt, chars: body.length, events: events.length }
    const md = '# 记忆导出 · ' + title + '\n\n'
      + '- 模式：' + modeLabel + '\n- 源会话：' + srcId + '\n- 导出时间：' + exportedAt
      + '\n- 字数：' + body.length + '\n- 事件数：' + events.length + '\n\n---\n\n' + body + '\n'
    const zipBuf = buildZip([{ name: 'memory.md', text: md }, { name: 'meta.json', text: JSON.stringify(meta, null, 2) }])
    const stamp = exportedAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const fileName = safeFileName(title) + '-' + modeLabel + '-' + stamp + '.zip'
    mkdirSync(EXPORT_DIR, { recursive: true })
    const full = EXPORT_DIR + '/' + fileName
    writeFileSync(full, zipBuf)
    state.exportJob = { phase: 'done', text: '导出完成（' + modeLabel + '）：' + body.length + ' 字 → ' + fileName + '\n\n位置：' + full, ok: true, path: full }
    diag('dshgo export: mode=' + mode + ' src=' + srcId + ' chars=' + body.length + ' file=' + full)
    return { ok: true, path: full }
  }

  function startExport(mode) {
    if (state.exportJob && state.exportJob.phase !== 'done' && state.exportJob.ok !== false) {
      return { toast: '已有导出任务在进行中', refresh: true }
    }
    state.exportJob = { phase: 'starting', text: '准备导出…', ok: null }
    exportMemory(mode).catch((e) => {
      state.exportJob = { phase: 'error', text: '导出失败：' + ((e && e.message) || String(e)), ok: false }
      diag('dshgo export failed', e && e.message ? e.message : e)
    })
    return { refresh: true }
  }

  // —— 压缩 ——
  async function selfCompact(session, range, provider, model, onProgress, signal) {
    const surfaceNodes = session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
    const si = surfaceNodes.indexOf(range.start)
    const ei = surfaceNodes.indexOf(range.end)
    if (si < 0 || ei < 0) return { ok: false, message: '压缩范围不在当前 surface 中，请刷新列表后重试。' }
    const from = Math.min(si, ei)
    const to = Math.max(si, ei)
    const seqs = surfaceNodes.slice(from, to + 1)
    if (seqs.length < 1) return { ok: true, empty: true, message: '没有可压缩的历史内容。' }
    const events = session.snapshotEvents()
    const bySeq = new Map(events.map((e) => [e.seq, e]))
    let historyText = ''
    for (const seq of seqs) {
      const ev = bySeq.get(seq)
      if (!ev) continue
      const text = textOfEvent(ev)
      if (!text.trim()) continue
      const role = ev.type === 'user/message' ? '用户' : ev.type === 'assistant/message' ? '助手' : (ev.type === 'tool/result' ? '工具结果' : '')
      historyText += (role ? role + '：' : '') + text + '\n\n'
    }
    if (!historyText.trim()) return { ok: true, empty: true, message: '没有可压缩的文本内容。' }
    const MAX_CHARS = 60000
    let truncated = false
    if (historyText.length > MAX_CHARS) { historyText = historyText.slice(0, MAX_CHARS); truncated = true }
    onProgress(45, '生成摘要', `调用 ${model || provider} 压缩 ${seqs.length} 条历史${truncated ? '（超长已截断）' : ''}`)
    const summaryText = await summarizeText(provider, model, historyText, signal)
    if (!summaryText || !summaryText.trim()) return { ok: false, message: '摘要模型返回了空内容。' }
    const compactionId = 'lc-' + randomUUID()
    const summary = [{ type: 'text', text: '[compacted §checkpoint§]\n' + summaryText.trim() }]
    const shadowedTokenCount = Math.max(1, Math.ceil(historyText.length / 4))
    session.append('compaction/start', { compactionId, turn: null })
    session.append('compaction/summary', {
      compactionId, summary,
      shadowedRange: { start: range.start, end: range.end },
      shadowedSeqs: seqs, shadowedTokenCount, provider, model, maxTokens: 4096, rawOutput: summary, llmStreamCall: true
    })
    session.append('user/message', {
      id: 'lc-checkpoint-' + randomUUID(), role: 'user', content: [...summary],
      source: { kind: 'compact-checkpoint', compactionId }
    }, { surfaceOp: { op: 'replace', startSeq: range.start, endSeq: range.end }, sourceEventSeqs: [...seqs] })
    session.append('compaction/end', { compactionId, turn: null })
    return { ok: true, message: `压缩完成：${seqs.length} 条历史 → 摘要（约 ${formatTokens(shadowedTokenCount)} tokens），用模型 ${model || provider}。` }
  }

  function diagnoseLive(session) {
    const tokenMeter = tokenMeterSvc()
    const d = {
      id: session.id, title: sessionTitle(session), tokens: null, window: null, ratio: null,
      status: 'normal', reason: '状态正常', openTurn: false, locked: false, overflow: false,
      createdAt: session.header && session.header.createdAt, lastPreview: lastPreview(session)
    }
    let measure = null, pressure = null
    try { measure = tokenMeter && typeof tokenMeter.measure === 'function' ? tokenMeter.measure(session) : null } catch {}
    try { pressure = tokenMeter && typeof tokenMeter.contextPressure === 'function' ? tokenMeter.contextPressure(session) : null } catch {}
    if (measure && Number.isFinite(measure.totalTokens)) d.tokens = measure.totalTokens
    if (pressure && Number.isFinite(pressure.contextWindow) && pressure.contextWindow > 0) d.window = pressure.contextWindow
    if (d.tokens != null && d.window) d.ratio = d.tokens / d.window
    const st = inspectLockAndTurn(session)
    d.openTurn = st.openTurn !== null && st.openTurn !== undefined
    d.locked = !!st.unmatchedCompactionStart && (st.latestEndSeedSeq === null || st.unmatchedCompactionStart.seq > st.latestEndSeedSeq)
    d.overflow = hasOverflowError(session)
    if (d.locked) { d.status = 'locked'; d.reason = '存在未闭合的压缩锁，普通压缩会报「忙」' }
    else if (d.openTurn) { d.status = 'busy'; d.reason = '对话有未完成的回合' }
    else if (d.overflow) { d.status = 'overflow'; d.reason = '检测到上下文窗口超限错误' }
    else if (d.ratio != null && d.ratio >= 1) { d.status = 'overflow'; d.reason = '已用 tokens 达到/超过上下文窗口' }
    else if (d.ratio != null && d.ratio >= 0.85) { d.status = 'warn'; d.reason = '上下文接近上限' }
    return d
  }

  function entryFrom(d) {
    const trailing = d.kind === 'cold'
      ? (d.trailing || '')
      : (d.tokens == null ? '' : formatTokens(d.tokens) + (d.window ? ' / ' + formatTokens(d.window) : ''))
    return {
      title: d.title || d.id, subtitle: d.reason || '', trailing,
      tone: STATUS_TONE[d.status] || 'info', icon: STATUS_ICON[d.status] || 'archive',
      action: { id: 'select', args: { sessionId: d.id } },
      status: d.status, id: d.id, createdAt: d.createdAt, lastPreview: d.lastPreview || '',
      tokens: d.tokens, window: d.window, ratio: d.ratio, cold: d.kind === 'cold'
    }
  }

  async function scanAll() {
    const sessions = sessionsSvc()
    const query = sessionQuerySvc()
    const persistence = sessionPersistenceSvc()
    const entries = []
    let items = []
    try {
      if (query && typeof query.listSessions === 'function') {
        const got = await query.listSessions()
        if (Array.isArray(got)) items = got
      }
    } catch (e) { diag('dshgo scanAll: listSessions failed', e && e.message ? e.message : e) }
    if (items.length === 0 && persistence && typeof persistence.list === 'function') {
      try {
        const got = await persistence.list()
        if (Array.isArray(got)) items = got.map((it) => ({ header: it && it.header, live: false, formatStatus: it && it.formatStatus }))
      } catch (e) { diag('dshgo scanAll: persistence.list failed', e && e.message ? e.message : e) }
    }
    diag('dshgo scanAll: items=', items.length, 'liveTotal=', items.filter((it) => it && it.live).length)

    for (const item of items) {
      const header = item && item.header
      const id = header && header.id
      if (!id) continue
      if (item.live) {
        const session = (sessions && typeof sessions.get === 'function') ? sessions.get(id) : undefined
        if (session) entries.push(entryFrom(diagnoseLive(session)))
        else {
          let t = ''
          try { t = titleFromEvents(await readEvents(id), '') } catch {}
          entries.push(entryFrom({ kind: 'cold', id, title: t || coldTitle(header), status: 'cold', reason: '已卸载（冷存储），先打开再看', trailing: fmtStatus(item.formatStatus), tokens: null, window: null, createdAt: header && header.createdAt }))
        }
      } else {
        let title = ''
        try { title = titleFromEvents(await readEvents(id), '') } catch (e) { diag('dshgo scanAll: cold title failed', shortId(id), e && e.message ? e.message : e) }
        entries.push(entryFrom({ kind: 'cold', id, title: title || coldTitle(header), status: 'cold', reason: '未加载（冷存储），先打开该对话再压缩', trailing: fmtStatus(item.formatStatus), tokens: null, window: null, createdAt: header && header.createdAt }))
      }
    }
    entries.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || String(a.title).localeCompare(String(b.title)))
    return entries.slice(0, 50)
  }

  let scanPromise = null
  function ensureScan() {
    if (state.scanEntries !== null) return Promise.resolve(true)
    if (scanPromise) return scanPromise
    scanPromise = scanAll()
      .then((entries) => { state.scanEntries = entries; scanFailed = ''; diag('dshgo ensureScan: ok', entries.length); return true })
      .catch((e) => {
        scanFailed = (e && e.message) || String(e)
        diag('dshgo ensureScan: failed', scanFailed)
        state.scanEntries = []
        return false
      })
      .finally(() => { scanPromise = null })
    return scanPromise
  }

  function forceUnlock(session) {
    const st = inspectLockAndTurn(session)
    if (st.unmatchedCompactionStart && (st.latestEndSeedSeq === null || st.unmatchedCompactionStart.seq > st.latestEndSeedSeq)) {
      const s = st.unmatchedCompactionStart
      session.append('compaction/end', {
        compactionId: (s.data && s.data.compactionId) || 'forced-' + Date.now(),
        ...(s.data && s.data.sourceCommandId !== undefined ? { sourceCommandId: s.data.sourceCommandId } : {}),
        turn: (s.data && s.data.turn != null) ? s.data.turn : null,
        error: 'forced-unlock by dsh-memory-studio'
      })
    }
    if (st.openTurn !== null && st.openTurn !== undefined) {
      session.append('turn/end', { turn: st.openTurn, reason: { kind: 'interrupted' } })
    }
  }

  function fullSurfaceRange(session) {
    try {
      const nodes = session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
      if (nodes.length < 2) return null
      const events = session.snapshotEvents()
      const bySeq = new Map(events.map((e) => [e.seq, e]))
      let start = 0
      while (start < nodes.length - 1) {
        const ev = bySeq.get(nodes[start])
        if (!ev || ev.type !== 'system/message') break
        start += 1
      }
      if (nodes.length - start < 2) return null
      return { start: nodes[start], end: nodes[nodes.length - 1] }
    } catch (e) { diag('dshgo fullSurfaceRange failed', e && e.message ? e.message : e); return null }
  }

  function safeSurfaceRange(session, protectedTail = 4) {
    try {
      const nodes = session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
      if (nodes.length < 2) return null
      const events = session.snapshotEvents()
      const bySeq = new Map(events.map((e) => [e.seq, e]))
      let start = 0
      while (start < nodes.length - 1) {
        const ev = bySeq.get(nodes[start])
        if (!ev || ev.type !== 'system/message') break
        start += 1
      }
      const endIdx = Math.max(start, nodes.length - 1 - protectedTail)
      if (endIdx <= start) return null
      return { start: nodes[start], end: nodes[endIdx] }
    } catch (e) { diag('dshgo safeSurfaceRange failed', e && e.message ? e.message : e); return null }
  }

  async function runCompact(sessionId, extreme, onProgress) {
    const sessions = sessionsSvc()
    const agents = agentsSvc()
    const compaction = compactionSvc()
    const useSelf = state.modelKey !== 'engine'
    diag('dshgo runCompact: start', sessionId, 'extreme=', extreme, 'useSelf=', useSelf)
    const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
    if (!session) return { ok: false, message: '该会话未在引擎中加载（冷存储），请先在 App 打开它一次再试。' }
    if (useSelf && !llm()) return { ok: false, message: '自选模型压缩需要可用的模型服务，请切回「跟随压缩引擎」。' }
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
    if (!useSelf) {
      if (!agent) return { ok: false, message: '该会话未在引擎中加载（冷存储），请先在 App 打开它一次再试。' }
      if (!compaction || typeof compaction.compactNow !== 'function') return { ok: false, message: '压缩引擎不可用（未挂载 dsh-compaction）。' }
    }
    onProgress(10, '准备压缩', '检查会话状态')
    if (extreme) {
      onProgress(20, '强制解锁', '关闭卡死的压缩锁 / 遗留回合')
      try { forceUnlock(session) } catch (e) { return { ok: false, message: '极限解锁失败：' + (e && e.message ? e.message : e) } }
    }
    onProgress(40, '生成摘要', extreme ? '压缩整段历史（可能较慢）' : '调用压缩引擎（可能较慢）')
    const controller = new AbortController()
    try {
      if (useSelf) {
        const sep = state.modelKey.indexOf('\n')
        const provider = sep < 0 ? state.modelKey : state.modelKey.slice(0, sep)
        const model = sep < 0 ? '' : state.modelKey.slice(sep + 1)
        if (!provider || !model) return { ok: false, message: '所选模型的 provider/model 不完整，请重新选择。' }
        const range = extreme ? fullSurfaceRange(session) : safeSurfaceRange(session)
        if (!range) return { ok: true, empty: true, message: '没有可压缩的历史内容。' }
        return await selfCompact(session, range, provider, model, onProgress, controller.signal)
      }
      let r = null
      if (extreme && typeof compaction.compactRegion === 'function') {
        const range = fullSurfaceRange(session)
        if (range) r = await compaction.compactRegion(range.start, range.end, agent, controller.signal)
      }
      if (r === null) r = await compaction.compactNow(agent, controller.signal, randomUUID())
      if (r === null) return { ok: true, empty: true, message: '没有可压缩的历史内容。' }
      const count = r.shadowedSeqs && r.shadowedSeqs.length ? r.shadowedSeqs.length : 0
      return { ok: true, message: `${extreme ? '极限压缩' : '压缩'}完成：${count} 条历史（约 ${formatTokens(r.shadowedTokenCount)} tokens）。` }
    } catch (e) {
      diag('dshgo runCompact: ERROR', e && e.name, e && e.code, e && e.message)
      const msg = e && e.message ? e.message : String(e)
      if (isHistorianRouteError(msg)) return { ok: false, message: '摘要模型不可用：请在面板里「选摘要模型」换一个模型，或到 插件 → 魔法上下文 → 设置 里改摘要服务。' }
      if (e && e.name === 'ManualCompactionError') return { ok: false, message: compactErrorMessage(e.code) }
      if (controller.signal.aborted) return { ok: false, message: '压缩已取消。' }
      return { ok: false, message: '压缩失败：' + msg }
    }
  }

  function startJob(ids, extreme) {
    if (state.activeJob) return
    if (!Array.isArray(ids) || ids.length === 0) return
    const job = { ids, extreme, total: ids.length, done: 0, ok: 0, fail: 0, currentTitle: '', progress: 3, phaseLabel: '准备', caption: '', statusText: '正在压缩…', failed: false, done_: false }
    state.activeJob = job
    state.note = ''
    state.confirmPending = false
    const kind = extreme ? '极限压缩' : '压缩'
    const ticker = setInterval(() => {
      if (job.done_) { clearInterval(ticker); return }
      if (job.progress < 88) {
        job.progress = Math.min(88, job.progress + 3)
        job.statusText = `${kind}中（${job.done + 1}/${job.total}）· ${job.currentTitle || job.phaseLabel} · ${job.progress}%`
      }
    }, 700)
    ;(async () => {
      try {
        for (let i = 0; i < ids.length; i++) {
          job.done = i
          const sid = ids[i]
          const entry = state.scanEntries ? state.scanEntries.find((e) => e.id === sid) : undefined
          job.currentTitle = entry ? entry.title : shortId(sid)
          job.progress = Math.round((i / ids.length) * 90)
          const res = await runCompact(sid, extreme, (p, label, caption) => {
            if (job !== state.activeJob) return
            job.progress = Math.round((i / ids.length) * 90 + (p / ids.length) * 0.9)
            job.phaseLabel = label; job.caption = caption || ''
            job.statusText = `${kind}中（${i + 1}/${ids.length}）· ${job.currentTitle} · ${label}`
          })
          if (res.ok) job.ok += 1
          else { job.fail += 1; job.failed = true }
        }
        clearInterval(ticker)
        job.done_ = true
        job.progress = 100
        job.phaseLabel = '完成'
        job.statusText = job.fail === 0 ? `${kind}完成：${job.ok} 个会话全部成功。` : `${kind}完成：${job.ok} 成功 / ${job.fail} 失败。`
        state.note = job.statusText
        const entries = await scanAll().catch(() => null)
        if (entries) state.scanEntries = entries
      } catch (e) {
        clearInterval(ticker)
        job.done_ = true; job.failed = true
        job.progress = 0; job.phaseLabel = '失败'
        job.statusText = '压缩异常：' + (e && e.message ? e.message : e)
        state.note = job.statusText
      }
    })()
  }

  // —— 视图 ——
  function buildView() {
    const job = state.activeJob
    const selectedSet = new Set(state.selectedIds)
    const rows = state.scanEntries ? state.scanEntries.map((e) => {
      const selected = selectedSet.has(e.id)
      return {
        title: e.title, subtitle: e.subtitle,
        trailing: (selected ? '✓ ' : '') + (e.trailing || ''),
        tone: selected ? 'good' : e.tone,
        icon: selected ? 'check' : e.icon,
        action: e.action
      }
    }) : []
    const selCount = state.selectedIds.length
    const selEntry = selCount === 1 ? (state.scanEntries || []).find((e) => e.id === state.selectedIds[0]) : undefined
    let statusText
    let statusTone = 'info'
    if (job) { statusText = job.statusText; statusTone = job.failed ? 'bad' : 'info' }
    else if (state.note) statusText = state.note
    else if (state.scanEntries === null) statusText = '正在扫描会话…'
    else if (state.scanEntries.length === 0 && scanFailed) statusText = '扫描会话失败：' + scanFailed + '\n点「刷新」重试。'
    else if (state.multi && selCount > 0) { statusText = `已选 ${selCount} 个会话（多选模式）`; statusTone = 'good' }
    else if (selCount === 1 && selEntry) {
      const parts = []
      parts.push(`已选中「${selEntry.title}」`)
      parts.push('状态：' + (selEntry.subtitle || selEntry.status || '—'))
      const tok = selEntry.tokens != null ? formatTokens(selEntry.tokens) : '—'
      parts.push(`用量：${tok} / ${selEntry.window ? formatTokens(selEntry.window) : '—'}`)
      if (selEntry.createdAt) parts.push('时间：' + fmtTime(selEntry.createdAt))
      if (selEntry.cold) parts.push('提示：冷存储未加载，无法预览内容，先打开该对话再压缩。')
      else if (selEntry.lastPreview) parts.push('最近：' + selEntry.lastPreview)
      statusText = parts.join('\n')
      statusTone = 'good'
    } else if (selCount > 0) { statusText = `已选 ${selCount} 个会话`; statusTone = 'good' }
    else if (state.multi) statusText = '多选模式：点下方会话可勾选多个，再点「批量压缩」。'
    else statusText = '点选下方某个会话，再点「压缩」。'

    let compactLabel
    if (selCount > 1) compactLabel = state.extreme ? `批量极限压缩 ${selCount} 个` : `批量压缩 ${selCount} 个`
    else if (selCount === 1) compactLabel = state.extreme ? '压缩（极限）' : '压缩'
    else compactLabel = state.extreme ? '压缩（极限）' : '压缩'

    const selTitles = state.selectedIds.map((id) => {
      const e = state.scanEntries && state.scanEntries.find((x) => x.id === id)
      return e ? e.title : shortId(id)
    })

    return {
      statusText, statusTone,
      extreme: state.extreme,
      extremeLabel: state.extreme ? '极限压缩：开' : '极限压缩：关',
      multi: state.multi,
      multiLabel: state.multi ? '多选：开' : '多选：关',
      modelLabel: state.modelKey === 'engine'
        ? '摘要模型：跟随引擎'
        : '摘要模型：' + ((() => {
            const m = state.models ? state.models.find((x) => x.provider + '\n' + x.model === state.modelKey) : undefined
            return m ? m.label : state.modelKey.replace('\n', ' · ')
          }))(),
      modelRows: (state.modelSelecting && Array.isArray(state.models)) ? state.models.slice(0, 60).map((m) => {
        const key = m.provider + '\n' + m.model
        const sel = key === state.modelKey
        return { title: m.label, trailing: sel ? '✓' : '', tone: sel ? 'good' : undefined, action: { id: 'pick-model', args: { provider: m.provider, model: m.model } } }
      }) : [],
      compactLabel,
      progressValue: job ? job.progress : 0,
      progressLabel: job ? job.phaseLabel : '',
      progressCaption: job ? job.caption : '',
      confirmText: selCount > 0
        ? `即将对 ${selCount} 个会话执行极限压缩：先强制解锁卡死的压缩锁、关闭遗留回合，再把整段历史压成摘要。\n\n对象：\n${selTitles.map((t) => '· ' + t).join('\n')}\n\n普通压缩只压引擎判定安全的历史区间；极限压缩会连普通模式跳过的部分一起压掉，细节可能丢失且不可撤销。`
        : '尚未选中会话。',
      exportText: (() => {
        if (!state.exporting) return ''
        if (state.exportJob) return state.exportJob.text
        return '把选中会话的记忆打包成 ZIP（内含 memory.md + meta.json），存到手机下载目录。\n\n原记忆＝完整原文（含模型思考过程，体积最大）；压缩＝摘要；极限＝极简摘要。'
      })(),
      exportTone: state.exportJob ? (state.exportJob.ok === false ? 'bad' : (state.exportJob.ok ? 'good' : 'info')) : 'info',
      migrateText: (() => {
        if (!state.migrating) return ''
        if (state.migrateJob) return state.migrateJob.text
        if (!state.migrateTarget) return '点选一个目标会话，再选注入方式。\n\n原记忆＝一字不改地把完整对话交过去，连模型的思考过程也一起带（体积最大）；压缩＝压成摘要（约 1500 字）；极限＝压得更狠（约 600 字），只留最不可省的信息。'
        const t = (state.migrateTargets || []).find((x) => x.id === state.migrateTarget)
        return '目标会话：' + (t ? t.title : shortId(state.migrateTarget)) + '\n\n选一种注入方式开始。'
      })(),
      migrateTone: state.migrateJob ? (state.migrateJob.ok === false ? 'bad' : (state.migrateJob.ok ? 'good' : 'info')) : 'info',
      migrateRows: (state.migrating && !state.migrateJob && Array.isArray(state.migrateTargets))
        ? state.migrateTargets.map((t) => {
            const sel = t.id === state.migrateTarget
            return { title: t.title, subtitle: t.subtitle, trailing: sel ? '✓ 目标' : '', tone: sel ? 'good' : undefined, action: { id: 'pick-target', args: { id: t.id } } }
          })
        : [],
      rows
    }
  }

  const view = (scope, caps) => {
    try {
      return buildView(scope, caps)
    } catch (e) {
      diag('dshgo view: ERROR', e && e.message ? e.message : e)
      return { v: 2, type: 'stack', title: '记忆工坊', children: [{ type: 'callout', text: '面板出错了：' + ((e && e.message) || String(e)), tone: 'bad' }] }
    }
  }

  const data = (scope, emit) => {
    let cancelled = false
    const tick = () => {
      if (cancelled) return
      try { emit(buildView()) } catch (e) { diag('dshgo data: emit failed', e && e.message ? e.message : e) }
    }
    const timer = setInterval(tick, 900)
    tick()
    if (state.scanEntries === null) ensureScan().then(() => { if (!cancelled) tick() })
    return () => { cancelled = true; clearInterval(timer) }
  }

  function startMigrate(mode) {
    if (state.migrateJob && state.migrateJob.phase !== 'done' && state.migrateJob.ok !== false) {
      return { toast: '已有迁移任务在进行中', refresh: true }
    }
    if (!state.migrateTarget) return { toast: '先点选一个目标会话', refresh: true }
    state.migrateJob = { phase: 'starting', text: '准备迁移…', ok: null }
    runMigration(mode).catch((e) => {
      state.migrateJob = { phase: 'error', text: '迁移失败：' + ((e && e.message) || String(e)), ok: false }
      diag('dshgo migrate failed', e && e.message ? e.message : e)
    })
    return { refresh: true }
  }

  const actions = {
    'toggle-extreme': () => {
      state.extreme = !state.extreme
      state.confirmPending = false
      state.note = state.extreme
        ? '极限压缩已开启：会先强制解锁、再压整段历史；多数情况下比普通模式压掉更多、损失更大。'
        : '普通模式：只压引擎判定安全的历史区间。'
      return { refresh: true, patch: buildView() }
    },
    'toggle-multi': () => {
      state.multi = !state.multi
      state.confirmPending = false
      if (!state.multi && state.selectedIds.length > 1) state.selectedIds = state.selectedIds.slice(0, 1)
      state.note = state.multi ? '已开启多选：点下方会话可勾选多个，再点「批量压缩」。' : '已关闭多选。'
      return { refresh: true, patch: buildView() }
    },
    'open-model-select': () => {
      state.modelSelecting = true
      ensureModels()
      return { refresh: true, patch: buildView() }
    },
    'back-from-models': () => {
      state.modelSelecting = false
      return { refresh: true, patch: buildView() }
    },
    'pick-model': (scope, event) => {
      const provider = event && event.value && event.value.provider
      const model = event && event.value && event.value.model
      if (!provider) return undefined
      state.modelKey = provider === 'engine' ? 'engine' : provider + '\n' + (model || '')
      state.modelSelecting = false
      const m = state.models ? state.models.find((x) => x.provider === provider && x.model === model) : undefined
      state.note = provider === 'engine' ? '摘要模型：跟随压缩引擎。' : '摘要模型已切换：' + (m ? m.label : (provider + (model ? ' · ' + model : '')))
      return { refresh: true, patch: buildView() }
    },
    'select': (scope, event) => {
      const sid = event && event.value && event.value.sessionId
      if (!sid) return undefined
      const entry = state.scanEntries ? state.scanEntries.find((e) => e.id === sid) : undefined
      state.confirmPending = false
      if (state.multi) {
        const idx = state.selectedIds.indexOf(sid)
        if (idx >= 0) state.selectedIds.splice(idx, 1)
        else state.selectedIds.push(sid)
        state.note = entry ? `${entry.title} ${idx >= 0 ? '已取消勾选' : '已勾选'}` : '已更新勾选'
      } else {
        if (state.selectedIds.length === 1 && state.selectedIds[0] === sid) {
          state.selectedIds = []
          state.note = '已取消选中。'
        } else {
          state.selectedIds = [sid]
          state.note = ''
        }
      }
      return { patch: buildView() }
    },
    'refresh-list': () => ({
      pending: { label: '正在扫描会话', timeoutMs: 30000 },
      result: async () => {
        try {
          const entries = await scanAll()
          state.scanEntries = entries
          scanFailed = ''
          state.note = '已刷新，共 ' + entries.length + ' 个会话。'
        } catch (e) {
          scanFailed = (e && e.message) || String(e)
          state.note = '刷新失败：' + scanFailed
        }
        return { patch: buildView() }
      }
    }),
    'compact-now': () => {
      const ids = state.selectedIds.slice()
      if (state.activeJob) return { toast: '已有压缩任务进行中' }
      if (state.exporting || state.migrating) return { toast: '先退出导出 / 迁移界面' }
      if (ids.length === 0) return { toast: '请先勾选会话' }
      if (state.extreme) {
        state.confirmPending = true
        state.note = ''
        return { refresh: true, patch: buildView() }
      }
      startJob(ids, false)
      return { toast: ids.length > 1 ? '开始批量压缩' : '开始压缩', refresh: true, patch: buildView() }
    },
    'back-to-list': () => {
      state.activeJob = null
      state.note = ''
      return { refresh: true, patch: buildView() }
    },
    'confirm-extreme': (scope, event) => {
      const confirmed = event && event.value && event.value.confirmed === true
      const ids = state.selectedIds.slice()
      state.confirmPending = false
      if (!confirmed) {
        state.note = '已取消极限压缩。'
        return { refresh: true, patch: buildView() }
      }
      if (state.activeJob) return { toast: '已有压缩任务进行中', refresh: true }
      if (!state.extreme || ids.length === 0) return { toast: '当前无需确认', refresh: true }
      startJob(ids, true)
      return { toast: ids.length > 1 ? '开始批量极限压缩' : '开始极限压缩', refresh: true, patch: buildView() }
    },
    'open-migrate': () => {
      if (state.activeJob) return { toast: '压缩任务进行中，先等它结束', refresh: true }
      if (state.selectedIds.length === 0) return { toast: '先在列表里选一个源会话', refresh: true }
      if (state.selectedIds.length > 1) return { toast: '迁移只能选一个源会话', refresh: true }
      state.migrating = true
      state.migrateJob = null
      state.migrateTarget = ''
      loadMigrateTargets()
      return { refresh: true, patch: buildView() }
    },
    'cancel-migrate': () => {
      state.migrating = false
      state.migrateJob = null
      return { refresh: true, patch: buildView() }
    },
    'pick-target': (scope, event) => {
      const id = event && event.value && event.value.id
      if (!id) return undefined
      state.migrateTarget = id
      return { patch: buildView() }
    },
    'migrate-raw': () => startMigrate('raw'),
    'migrate-compact': () => startMigrate('compact'),
    'migrate-extreme': () => startMigrate('extreme'),
    'open-export': () => {
      if (state.activeJob) return { toast: '压缩任务进行中，先等它结束', refresh: true }
      if (state.selectedIds.length === 0) return { toast: '先在列表里选一个源会话', refresh: true }
      state.exporting = true
      state.exportJob = null
      return { refresh: true, patch: buildView() }
    },
    'cancel-export': () => {
      state.exporting = false
      state.exportJob = null
      return { refresh: true, patch: buildView() }
    },
    'export-raw': () => startExport('raw'),
    'export-compact': () => startExport('compact'),
    'export-extreme': () => startExport('extreme')
  }

  // —— 面板树（只在 dsh-go 环境调用）——
  function buildPanelTree() {
    if (state.exporting) {
      return {
        v: 2, type: 'stack', title: '导出记忆', accent: 'teal',
        children: [
          { type: 'callout', text: { $: 'data.exportText' }, tone: { $: 'data.exportTone' } },
          { type: 'actions', items: [
            { label: '原记忆导出', action: 'export-raw', style: 'plain' },
            { label: '压缩导出', action: 'export-compact', style: 'primary' },
            { label: '极限导出', action: 'export-extreme', style: 'plain' }
          ] },
          { type: 'actions', items: [{ label: '取消', action: 'cancel-export', style: 'plain' }] }
        ]
      }
    }
    if (state.migrating) {
      return {
        v: 2, type: 'stack', title: '迁移记忆', accent: 'teal',
        children: [
          { type: 'callout', text: { $: 'data.migrateText' }, tone: { $: 'data.migrateTone' } },
          { type: 'list', items: { $: 'data.migrateRows' } },
          { type: 'actions', items: [
            { label: '原记忆注入', action: 'migrate-raw', style: 'plain' },
            { label: '压缩注入', action: 'migrate-compact', style: 'primary' },
            { label: '极限注入', action: 'migrate-extreme', style: 'plain' }
          ] },
          { type: 'actions', items: [{ label: '取消', action: 'cancel-migrate', style: 'plain' }] }
        ]
      }
    }
    if (state.modelSelecting) {
      return {
        v: 2, type: 'stack', title: '选摘要模型', accent: 'teal',
        children: [
          { type: 'callout', text: '压缩时用哪个模型生成历史摘要。默认跟随压缩引擎；选一个具体模型后，本插件会绕过引擎、直接用它压缩（推荐在默认渠道被限流时切换）。', tone: 'info' },
          { type: 'list', items: { $: 'data.modelRows' } },
          { type: 'actions', items: [{ label: '返回', action: 'back-from-models', style: 'plain' }] }
        ]
      }
    }
    if (state.confirmPending) {
      return {
        v: 2, type: 'stack', title: '记忆工坊', accent: 'red',
        children: [
          { type: 'callout', text: { $: 'data.confirmText' }, tone: 'bad' },
          { type: 'confirm', id: 'confirm-extreme', confirmLabel: '确认压缩', cancelLabel: '取消' }
        ]
      }
    }
    if (state.activeJob) {
      return {
        v: 2, type: 'stack', title: '记忆工坊', accent: state.extreme ? 'red' : 'teal',
        children: [
          { type: 'callout', text: { $: 'data.statusText' }, tone: { $: 'data.statusTone' } },
          { type: 'progress', value: { $: 'data.progressValue' }, label: { $: 'data.progressLabel' }, caption: { $: 'data.progressCaption' } },
          { type: 'actions', items: [{ label: '返回列表', action: 'back-to-list', style: 'plain' }] }
        ]
      }
    }
    return {
      v: 2, type: 'stack', title: '记忆工坊', accent: state.extreme ? 'red' : 'teal',
      children: [
        { type: 'actions', items: [
          { label: { $: 'data.extremeLabel' }, action: 'toggle-extreme', style: 'plain' },
          { label: { $: 'data.multiLabel' }, action: 'toggle-multi', style: 'plain' },
          { label: '摘要模型', action: 'open-model-select', style: 'plain' },
          { label: '刷新', action: 'refresh-list', style: 'plain' }
        ] },
        { type: 'callout', text: { $: 'data.statusText' }, tone: { $: 'data.statusTone' } },
        { type: 'list', items: { $: 'data.rows' } },
        { type: 'actions', items: [
          { label: { $: 'data.compactLabel' }, action: 'compact-now', style: 'primary' },
          { label: '迁移记忆', action: 'open-migrate', style: 'plain' },
          { label: '导出记忆', action: 'open-export', style: 'plain' }
        ] }
      ]
    }
  }

  return { view: () => buildPanelTree(), data, actions }
}
