// 记忆工坊 —— DeepSeek Harness 侧边栏入口 + 功能界面
//
// 左侧栏加「记忆工坊」入口，点开是功能页：
//   1. 点卡片选源会话（显示标题 / 在线状态）
//   2. 点卡片选模式（原记忆 / 压缩 / 极限，带说明）
//   3. 导出 ZIP，或再选目标会话后迁移
// 纯手写（不打包）：用 react/jsx-runtime 的 jsx()，不依赖 JSX 编译。
window.__ModuleLoader__.load({
	id: "dsh-memory-studio/client",
	factory: (require) => {
		const React = require("react");
		const { jsx } = require("react/jsx-runtime");

		const NS = "memory-studio";

		// —— 样式 ——
		// 手机（≤600px）和桌面用两套尺寸：手机紧凑省空间，桌面舒展好看。
		const isNarrow = () => {
			try { return window.matchMedia("(max-width: 600px)").matches } catch { return false }
		}

		function makeStyles(narrow) {
			return {
				page: {
					width: "100%",
					maxWidth: narrow ? "680px" : "820px",
					margin: "0 auto",
					boxSizing: "border-box",
					display: "flex",
					flexDirection: "column",
					gap: narrow ? "14px" : "20px",
					padding: narrow ? "14px 14px 28px" : "24px 28px 40px",
					minHeight: "100%",
					overflowY: "auto",
					WebkitOverflowScrolling: "touch",
					color: "var(--dsw-alias-label-primary)"
				},
				h1: {
					margin: 0,
					fontSize: narrow ? "17px" : "22px",
					fontWeight: 600,
					lineHeight: narrow ? "24px" : "30px"
				},
				sub: {
					margin: 0,
					color: "var(--dsw-alias-label-tertiary)",
					fontSize: narrow ? "12px" : "14px",
					lineHeight: narrow ? "18px" : "22px",
					whiteSpace: "pre-wrap"
				},
				sectionTitle: {
					margin: 0,
					fontSize: narrow ? "12px" : "13px",
					fontWeight: 600,
					letterSpacing: "0.04em",
					color: "var(--dsw-alias-label-tertiary)",
					lineHeight: narrow ? "18px" : "20px"
				},
				card: {
					border: "0.5px solid var(--dsw-alias-settings-card-stroke)",
					borderRadius: "var(--dsw-radius-xl, 12px)",
					background: "var(--dsw-alias-settings-card-fill)",
					padding: narrow ? "10px 12px" : "14px 16px",
					display: "flex",
					flexDirection: "column",
					gap: narrow ? "8px" : "12px"
				},
				sessionItem: {
					display: "flex",
					alignItems: "center",
					gap: narrow ? "8px" : "12px",
					width: "100%",
					textAlign: "left",
					border: "0.5px solid var(--dsw-alias-border-l3)",
					borderRadius: "var(--dsw-radius-lg, 10px)",
					background: "var(--dsw-alias-bg-layer-1)",
					color: "var(--dsw-alias-label-primary)",
					font: "inherit",
					padding: narrow ? "8px 10px" : "12px 14px",
					cursor: "pointer"
				},
				sessionTitle: {
					flex: "1",
					minWidth: 0,
					overflow: "hidden",
					textOverflow: "ellipsis",
					whiteSpace: "nowrap",
					fontSize: narrow ? "13px" : "14px",
					lineHeight: narrow ? "20px" : "22px"
				},
				usageText: {
					fontSize: narrow ? "11px" : "12px",
					lineHeight: narrow ? "16px" : "18px",
					fontVariantNumeric: "tabular-nums"
				},
				badge: {
					flex: "none",
					fontSize: "11px",
					lineHeight: "16px",
					padding: "1px 6px",
					borderRadius: "var(--dsw-radius-xs, 4px)",
					background: "var(--dsw-alias-bg-module-platform)",
					color: "var(--dsw-alias-label-tertiary)"
				},
				modeCard: {
					flex: narrow ? "1 1 100px" : "1 1 150px",
					minWidth: narrow ? "88px" : "140px",
					display: "flex",
					flexDirection: "column",
					gap: "4px",
					border: "0.5px solid var(--dsw-alias-border-l3)",
					borderRadius: "var(--dsw-radius-lg, 10px)",
					background: "var(--dsw-alias-bg-layer-1)",
					color: "var(--dsw-alias-label-primary)",
					font: "inherit",
					textAlign: "left",
					padding: narrow ? "8px 10px" : "12px 14px",
					cursor: "pointer"
				},
				modeName: {
					fontSize: narrow ? "13px" : "14px",
					fontWeight: 600,
					lineHeight: narrow ? "20px" : "22px"
				},
				modeHint: {
					fontSize: narrow ? "11px" : "12px",
					lineHeight: narrow ? "16px" : "18px",
					color: "var(--dsw-alias-label-tertiary)"
				},
				row: { display: "flex", gap: narrow ? "8px" : "10px", flexWrap: "wrap" },
				btn: {
					height: narrow ? "36px" : "40px",
					border: "0.5px solid var(--dsw-alias-border-l3)",
					borderRadius: "var(--dsw-radius-md, 8px)",
					background: "var(--dsw-alias-bg-layer-1)",
					color: "var(--dsw-alias-label-primary)",
					font: "inherit",
					fontSize: narrow ? "13px" : "14px",
					padding: narrow ? "0 12px" : "0 18px",
					cursor: "pointer"
				},
				status: {
					margin: 0,
					fontSize: narrow ? "12px" : "13px",
					lineHeight: narrow ? "19px" : "21px",
					color: "var(--dsw-alias-label-secondary)",
					whiteSpace: "pre-wrap",
					overflowWrap: "anywhere"
				},
				empty: {
					margin: 0,
					padding: narrow ? "14px" : "18px",
					textAlign: "center",
					fontSize: "12px",
					color: "var(--dsw-alias-label-tertiary)",
					border: "0.5px dashed var(--dsw-alias-border-l3)",
					borderRadius: "var(--dsw-radius-lg, 10px)"
				}
			}
		}

		// 派生样式（依赖基础样式，单独算避免重复）
		function makeDerived(st) {
			return {
				sessionItemOn: {
					...st.sessionItem,
					borderColor: "var(--dsw-alias-state-business-primary)",
					background: "color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent)"
				},
				modeCardOn: {
					...st.modeCard,
					borderColor: "var(--dsw-alias-state-business-primary)",
					background: "color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent)"
				},
				btnPrimary: {
					...st.btn,
					background: "var(--dsw-alias-state-business-primary)",
					borderColor: "var(--dsw-alias-state-business-primary)",
					color: "var(--dsw-alias-bg-layer-1)",
					fontWeight: 600
				},
				btnDisabled: { opacity: 0.45, cursor: "not-allowed" }
			}
		}

		// —— 侧边栏图标（压缩包造型，mask 方案：和 Purge 同款，最稳）——
		const GLYPH =
			'data:image/svg+xml;utf8,' +
			encodeURIComponent(
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
					// 箱体
					'<rect x="3.2" y="5.2" width="17.6" height="13.6" rx="2.2" fill="none" stroke="#000" stroke-width="1.9"/>' +
					// 顶盖折线
					'<path d="M3.4 8.6h17.2" fill="none" stroke="#000" stroke-width="1.7"/>' +
					// 正面 ZIP 字样
					'<text x="12" y="16.4" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="6.4" font-weight="700" letter-spacing="0.3" fill="#000">ZIP</text>' +
				'</svg>'
			)

		function MemoryGlyphIcon({ size = 18 } = {}) {
			const paint = {
				display: "block",
				width: size,
				height: size,
				flex: "none",
				backgroundColor: "currentColor",
				maskImage: 'url("' + GLYPH + '")',
				WebkitMaskImage: 'url("' + GLYPH + '")',
				maskSize: "contain",
				WebkitMaskSize: "contain",
				maskRepeat: "no-repeat",
				WebkitMaskRepeat: "no-repeat",
				maskPosition: "center",
				WebkitMaskPosition: "center"
			}
			return jsx("span", { "aria-hidden": true, style: paint })
		}

		const MODES = [
			{ id: "raw", name: "原记忆", hint: "一字不改，连思考过程一起带走" },
			{ id: "compact", name: "压缩", hint: "摘要，约 1500 字" },
			{ id: "extreme", name: "极限", hint: "只留核心，约 600 字" }
		];

		// 格式化 token 数：12345 → 12.3K
		function fmtTokens(n) {
			if (!Number.isFinite(n)) return "—";
			if (n >= 1000000) return (n / 1000000).toFixed(2) + "M";
			if (n >= 1000) return (n / 1000).toFixed(1) + "K";
			return String(Math.round(n));
		}

		// 用量条颜色：<70% 正常，70-90% 警告，>=90% 危险
		function usageTone(ratio) {
			if (!Number.isFinite(ratio)) return "var(--dsw-alias-label-tertiary)";
			if (ratio >= 0.9) return "var(--dsw-alias-state-error, #e5484d)";
			if (ratio >= 0.7) return "var(--dsw-alias-state-warning, #f5a623)";
			return "var(--dsw-alias-label-tertiary)";
		}

		// 会话选择列表（源 / 目标共用）
		function SessionPicker({ sessions, value, onChange, excludeId, emptyText, st, dv }) {
			const list = sessions.filter((s) => s.id !== excludeId);
			if (list.length === 0) return jsx("p", { style: st.empty, children: emptyText || "没有可选的会话" });
			// 不做内部滚动：手机上两层滚动会抢手势，交给整页滚动更顺手。
			return jsx("div", {
				style: { display: "flex", flexDirection: "column", gap: "6px" },
				children: list.map((s) => {
					const on = s.id === value;
					return jsx("button", {
						key: s.id,
						type: "button",
						style: on ? dv.sessionItemOn : st.sessionItem,
						onClick: () => onChange(s.id),
						children: [
							jsx("span", { key: "main", style: { flex: "1", minWidth: 0, display: "flex", flexDirection: "column", gap: "3px" }, children: [
								jsx("span", { key: "t", style: st.sessionTitle, children: s.title || s.id }),
								jsx("span", {
									key: "u",
									style: { ...st.usageText, color: usageTone(s.ratio) },
									children: s.tokens != null
										? ("已用 " + fmtTokens(s.tokens) + (s.window ? " / " + fmtTokens(s.window) : "") + (s.ratio != null ? "（" + Math.round(s.ratio * 100) + "%）" : ""))
										: (s.live ? "用量未知" : "冷存储，打开后可测")
								})
							] }),
							jsx("span", {
								key: "b",
								style: st.badge,
								children: s.live ? "在线" : "冷存储"
							}),
							on ? jsx("span", { key: "c", style: { color: "var(--dsw-alias-state-business-primary)", fontSize: "13px", flex: "none" }, children: "✓" }) : null
						]
					});
				})
			});
		}

		// 统一请求：非 JSON 响应给出可读错误。
		async function post(payload) {
			const r = await fetch("/memory-studio/api", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload)
			});
			const text = await r.text();
			let d = null;
			try { d = text ? JSON.parse(text) : null; } catch { d = null; }
			if (!d) throw new Error("接口无响应（HTTP " + r.status + "）");
			return d;
		}

		// —— 功能页 ——
		function MemoryStudioPage() {
			const [narrow, setNarrow] = React.useState(() => isNarrow());
			React.useEffect(() => {
				let mq = null;
				try { mq = window.matchMedia("(max-width: 600px)") } catch { return undefined }
				const onChange = () => setNarrow(mq.matches);
				if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
				else if (typeof mq.addListener === "function") mq.addListener(onChange);
				return () => {
					if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", onChange);
					else if (typeof mq.removeListener === "function") mq.removeListener(onChange);
				};
			}, []);
			const st = makeStyles(narrow);
			const dv = makeDerived(st);
			const [sessions, setSessions] = React.useState([]);
			const [exportDir, setExportDir] = React.useState("");
			const [srcId, setSrcId] = React.useState("");
			const [dstId, setDstId] = React.useState("");
			const [mode, setMode] = React.useState("compact");
			const [step, setStep] = React.useState("pick"); // pick | target
			const [busy, setBusy] = React.useState(false);
			const [message, setMessage] = React.useState("");

			React.useEffect(() => {
				let alive = true;
				post({ op: "list" })
					.then((d) => {
						if (!alive) return;
						if (d && d.ok) {
							setSessions(Array.isArray(d.sessions) ? d.sessions : []);
							if (d.exportDir) setExportDir(d.exportDir);
						}
						else setMessage((d && d.error) || "读取会话列表失败");
					})
					.catch((e) => { if (alive) setMessage("读取会话列表失败：" + (e && e.message ? e.message : e)); });
				return () => { alive = false; };
			}, []);

			const call = async (payload) => {
				setBusy(true);
				setMessage("处理中…");
				try {
					const d = await post(payload);
					if (d && d.ok) {
						const parts = ["✓ 完成"];
						if (d.chars) parts.push(d.chars + " 字");
						if (d.shadowed !== undefined) parts.push("压掉 " + d.shadowed + " 条历史");
						if (d.empty) parts.push("没有可压缩的历史");
						if (d.seq !== undefined) parts.push("写入 seq " + d.seq);
						if (d.file) parts.push(d.file);
						if (d.isolated) parts.push("✓ 已登记「不读项目记忆」" + (d.restart ? "（重启引擎后生效）" : ""));
						if (d.isolateError) {
							parts.push("⚠ 记忆隔离登记失败：" + d.isolateError);
							parts.push("   目标会话仍会看到本项目其它会话的记忆");
						}
						setMessage(parts.join("\n"));
					} else {
						setMessage("✕ 失败：" + ((d && d.error) || "未知错误"));
					}
				} catch (e) {
					setMessage("✕ 失败：" + ((e && e.message) || String(e)));
				} finally {
					setBusy(false);
				}
			};

			const srcTitle = (sessions.find((s) => s.id === srcId) || {}).title;

			return jsx("div", {
				style: st.page,
				children: [
					jsx("h1", { key: "h", style: st.h1, children: "记忆工坊" }),
					jsx("p", {
						key: "s",
						style: st.sub,
						children: "把一个会话的记忆压成摘要，导出成 ZIP，或者直接搬进另一个会话继续用。"
					}),

					// ① 源会话
					jsx("div", { key: "sec1", style: { display: "flex", flexDirection: "column", gap: "8px" }, children: [
						jsx("p", { key: "t", style: st.sectionTitle, children: "① 选源会话" }),
						jsx(SessionPicker, {
							key: "p",
							sessions, value: srcId, onChange: setSrcId,
							emptyText: "还没有会话", st, dv
						})
					] }),

					// ② 模式
					jsx("div", { key: "sec2", style: { display: "flex", flexDirection: "column", gap: "8px" }, children: [
						jsx("p", { key: "t", style: st.sectionTitle, children: "② 选模式" }),
						jsx("div", {
							key: "r",
							style: st.row,
							children: MODES.map((m) => jsx("button", {
								key: m.id,
								type: "button",
								style: m.id === mode ? dv.modeCardOn : st.modeCard,
								onClick: () => setMode(m.id),
								children: [
									jsx("span", { key: "n", style: st.modeName, children: m.name }),
									jsx("span", { key: "h", style: st.modeHint, children: m.hint })
								]
							}))
						})
					] }),

					// ③ 动作
					jsx("div", { key: "sec3", style: { display: "flex", flexDirection: "column", gap: "10px" }, children: [
						jsx("p", { key: "t", style: st.sectionTitle, children: "③ 做什么" }),
						jsx("div", { key: "r", style: st.row, children: [
							jsx("button", {
								key: "cmp",
								type: "button",
								style: { ...dv.btnPrimary, ...(busy || !srcId ? dv.btnDisabled : {}) },
								disabled: busy || !srcId,
								onClick: () => call({ op: "compact", sessionId: srcId }),
								children: "压缩上下文"
							}),
							jsx("button", {
								key: "exp",
								type: "button",
								style: { ...st.btn, ...(busy || !srcId ? dv.btnDisabled : {}) },
								disabled: busy || !srcId,
								onClick: () => call({ op: "export", sessionId: srcId, mode }),
								children: "导出 ZIP"
							}),
							jsx("button", {
								key: "mig",
								type: "button",
								style: { ...st.btn, ...(busy || !srcId ? dv.btnDisabled : {}) },
								disabled: busy || !srcId,
								onClick: () => setStep(step === "target" ? "pick" : "target"),
								children: step === "target" ? "取消迁移" : "迁移到别的会话"
							})
						] }),
						step === "target"
							? jsx("div", { key: "tgt", style: st.card, children: [
								jsx("p", { key: "t", style: st.sectionTitle, children: "④ 选目标会话" }),
								jsx(SessionPicker, {
									key: "p",
									sessions, value: dstId, onChange: setDstId,
									excludeId: srcId, emptyText: "没有其他会话可选", st, dv
								}),
								jsx("button", {
									key: "b",
									type: "button",
									style: { ...dv.btnPrimary, ...(busy || !srcId || !dstId ? dv.btnDisabled : {}) },
									disabled: busy || !srcId || !dstId,
									onClick: () => call({ op: "migrate", sessionId: srcId, targetId: dstId, mode }),
									children: "确认迁移"
								})
							] })
							: null
					] }),

					message ? jsx("p", { key: "m", style: st.status, children: message }) : null,
					jsx("p", {
						key: "n",
						style: st.sub,
						children: (() => {
							const src = sessions.find((x) => x.id === srcId);
							const lines = [];
							if (src) {
								lines.push("当前源会话：" + (src.title || src.id));
								if (src.tokens != null) {
									lines.push("上下文占用：" + fmtTokens(src.tokens) + (src.window ? " / " + fmtTokens(src.window) : "")
										+ (src.ratio != null ? "（" + Math.round(src.ratio * 100) + "%）" : ""));
								} else if (src.live) {
									lines.push("上下文占用：用量未知");
								} else {
									lines.push("上下文占用：冷存储，打开该会话后可测");
								}
							}
							lines.push("导出的 ZIP 存在 " + (exportDir || "（未获取到导出目录）"));
							return lines.join("\n");
						})()
					})
				]
			});
		}

		function apply(ctx) {
			if (!ctx.slots || typeof ctx.slots.register !== "function") return;
			const safe = (fn, label) => {
				try { fn(); } catch (error) { console.warn("[memory-studio] " + label + " 失败", error); }
			};
			const regSidebar = () => safe(() => {
				ctx.slots.register({
					name: "sidebar.panellist",
					id: "memory-studio",
					order: 40,
					label: () => "记忆工坊"
				}, MemoryGlyphIcon);
			}, "侧边栏入口");
			const regMain = () => safe(() => {
				ctx.slots.register({
					name: "main",
					key: "memory-studio",
					children: { "main.memory-studio": { kind: "single" } }
				}, MemoryStudioPage);
			}, "功能页面");
			if (typeof ctx.slots.inject === "function") {
				ctx.slots.inject("sidebar.panellist", regSidebar);
				ctx.slots.inject("main", regMain);
			} else {
				regSidebar();
				regMain();
			}
		}

		return { apply, inject: ["slots"], name: NS };
	}
});
