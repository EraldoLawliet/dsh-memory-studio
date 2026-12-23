// dsh-memory-studio —— 记忆工坊（单插件，双端适配）
//
// 同一个引擎进程会同时服务 dsh-go 原生界面和 Harness 网页版（两个客户端连同一个
// http://127.0.0.1:3080），所以**不能**用「二选一」的方式判断环境——那样必然有一端
// 拿不到入口。正确做法是两套入口都注册，但它们的代码完全独立、互不引用：
//
//   lib/dsh-go.js  → 只碰 dshGo 服务（原生面板）
//   lib/harness.js → 只碰 webServer / commands 服务（斜杠命令 + HTTP 接口）
//
// 改 lib/dsh-go.js 不可能影响 Harness 侧，反之亦然。

import { createDshGoPanel } from './dsh-go.js'
import { registerHarness } from './harness.js'

export const name = 'dsh-memory-studio'

export function apply(ctx) {
  // dsh-go 原生界面：有 dshGo 服务就注册面板（没有就静默跳过）。
  ctx.inject(['dshGo'], (dctx) => {
    try {
      const panel = createDshGoPanel(dctx)
      dctx.dshGo.panel('force-compact', panel)
      console.log('[memory-studio] dsh-go panel registered')
    } catch (e) {
      console.error('[memory-studio] dsh-go panel failed', e)
    }
  })

  // Harness 网页版：有 webServer 就注册命令 + HTTP 接口（没有就静默跳过）。
  ctx.inject(['webServer'], (hctx) => {
    try {
      registerHarness(hctx)
      console.log('[memory-studio] harness commands + http api registered')
    } catch (e) {
      console.error('[memory-studio] harness register failed', e)
    }
  })
}
