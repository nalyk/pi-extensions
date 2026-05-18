import { complete } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DynamicBorder, convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import { Container, matchesKey, Text } from "@earendil-works/pi-tui";
import { parseCheckpoint, formatCheckpoint, type SessionCheckpoint } from "./checkpoint";
import { buildConversationText as buildConversationTextHelper } from "./conversation";
import { wrapUntrusted, UNTRUSTED_GUIDANCE } from "../_lib";

const CUSTOM_TYPE = "recap";
const STATE_TYPE = "recap-state";
const AUTO_ENABLED_BY_DEFAULT = false;
const MAX_CONVERSATION_CHARS = 60_000;

const STATUS = ["moving", "blocked", "waiting", "done", "risky"] as const;
type CapsuleStatus = (typeof STATUS)[number];

type ContentBlock = {
	type?: string;
	text?: string;
	thinking?: string;
	name?: string;
	arguments?: Record<string, unknown>;
};

type SessionEntry = {
	type: string;
	id?: string;
	message?: {
		role?: string;
		content?: unknown;
		customType?: string;
		toolName?: string;
		isError?: boolean;
	};
	customType?: string;
	content?: unknown;
	data?: unknown;
};

type RecapCapsule = {
	title: string;
	oneLine: string;
	status: CapsuleStatus;
	lastAction: string;
	nextAction: string;
	resumePrompt: string;
	filesTouched: string[];
	toolsUsed: string[];
	blockers: string[];
	confidence: number;
};


interface RecapSessionState {
	autoEnabled: boolean;
	autoConfiguredByUser?: boolean;
	lastRecapText: string;
	lastRecapSessionHash: string;
	lastRenderedWasRecap: boolean;
	lastCompletedTurnAt: number;
	lastCapsule?: RecapCapsule;
	latestCheckpoint?: SessionCheckpoint;
	recapInFlight: boolean;
}

const states = new Map<string, RecapSessionState>();

function getOrCreate(sessionId: string): RecapSessionState {
	let s = states.get(sessionId);
	if (!s) {
		s = {
			autoEnabled: AUTO_ENABLED_BY_DEFAULT,
			lastRecapText: "",
			lastRecapSessionHash: "",
			lastRenderedWasRecap: false,
			lastCompletedTurnAt: 0,
			recapInFlight: false,
		};
		states.set(sessionId, s);
	}
	return s;
}

// Persisted snapshot of session state. `recapInFlight` is a runtime guard —
// persisting it risks pinning `true` if pi is killed mid-recap, which would
// permanently block future recaps on resume.
function persistState(pi: ExtensionAPI, s: RecapSessionState): void {
	const { recapInFlight: _omit, ...persistable } = s;
	pi.appendEntry(STATE_TYPE, { ...persistable, updatedAt: Date.now() });
}

const oneLine = (text: string): string =>
	text
		.replace(/^\s*※\s*recap:\s*/i, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 500);

const clamp = (text: unknown, fallback: string, max = 220): string => {
	const value = typeof text === "string" ? oneLine(text) : "";
	return (value || fallback).slice(0, max);
};

const stringArray = (value: unknown, maxItems = 5): string[] =>
	Array.isArray(value)
		? value
				.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
				.map((item) => oneLine(item).slice(0, 120))
				.slice(0, maxItems)
		: [];

const normalizeCapsule = (raw: Partial<RecapCapsule>, fallbackText: string): RecapCapsule => {
	const status = STATUS.includes(raw.status as CapsuleStatus) ? (raw.status as CapsuleStatus) : "moving";
	const one = clamp(raw.oneLine, fallbackText, 260);
	const next = clamp(raw.nextAction, "Continue from the current session state.", 220);
	return {
		title: clamp(raw.title, "Return Capsule", 80),
		oneLine: one,
		status,
		lastAction: clamp(raw.lastAction, "Recent session progress was summarized.", 220),
		nextAction: next,
		resumePrompt: clamp(raw.resumePrompt, `Continue from the recap: ${next}`, 300),
		filesTouched: stringArray(raw.filesTouched, 6),
		toolsUsed: stringArray(raw.toolsUsed, 8),
		blockers: stringArray(raw.blockers, 4),
		confidence: typeof raw.confidence === "number" && Number.isFinite(raw.confidence)
			? Math.max(0, Math.min(1, raw.confidence))
			: 0.75,
	};
};

const textParts = (content: unknown): string[] => {
	if (typeof content === "string") return [content];
	if (!Array.isArray(content)) return [];
	const out: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const block = part as ContentBlock;
		if (block.type === "text" && typeof block.text === "string") out.push(block.text);
	}
	return out;
};

const toolCallLines = (content: unknown): string[] => {
	if (!Array.isArray(content)) return [];
	const out: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const block = part as ContentBlock;
		if (block.type !== "toolCall" || typeof block.name !== "string") continue;
		out.push(`Assistant called tool ${block.name}(${JSON.stringify(block.arguments ?? {})})`);
	}
	return out;
};

const isRecapEntry = (entry: SessionEntry): boolean =>
	(entry.type === "message" && entry.message?.role === "custom" && entry.message.customType === CUSTOM_TYPE)
	|| (entry.type === "custom_message" && entry.customType === CUSTOM_TYPE)
	|| (entry.type === "custom" && entry.customType === STATE_TYPE);

const extractConversationLines = (entries: SessionEntry[]): string[] => {
	const sections: string[] = [];

	for (const entry of entries) {
		if (isRecapEntry(entry)) continue;
		if (entry.type !== "message" || !entry.message?.role) continue;

		const role = entry.message.role;
		const lines: string[] = [];

		if (role === "user" || role === "assistant") {
			const text = textParts(entry.message.content).join("\n").trim();
			if (text) lines.push(`${role === "user" ? "User" : "Assistant"}: ${text}`);
			if (role === "assistant") lines.push(...toolCallLines(entry.message.content));
		} else if (role === "toolResult") {
			const text = textParts(entry.message.content).join("\n").trim();
			const status = entry.message.isError ? "failed" : "succeeded";
			if (text) lines.push(`Tool ${entry.message.toolName ?? "result"} ${status}: ${text.slice(0, 2000)}`);
		}

		if (lines.length > 0) sections.push(lines.join("\n"));
	}

	return sections;
};

const hashSessionState = (entries: SessionEntry[]): string => {
	const relevant = entries
		.filter((e) => !isRecapEntry(e))
		.map((e) => `${e.type}:${e.id ?? ""}:${e.message?.role ?? ""}:${JSON.stringify(e.message?.content ?? e.content ?? e.data ?? "")}`)
		.join("\n");
	let hash = 5381;
	for (let i = 0; i < relevant.length; i++) hash = ((hash << 5) + hash) ^ relevant.charCodeAt(i);
	return (hash >>> 0).toString(16);
};

function buildRecapPrompt(input: {
	conversationText: string;
	cwd: string;
	gitBranch?: string;
	toolCallLines: string;
}): string {
	return [
		"You are a state-extraction assistant inside the recap extension.",
		"Read the session transcript and emit ONE JSON object matching SessionCheckpoint (no surrounding prose).",
		"Schema:",
		"{",
		'  "version": 1,',
		'  "cwd": string,',
		'  "gitBranch": string | undefined,',
		'  "goal": string (<=140 chars, single sentence, what the user is trying to accomplish),',
		'  "planSteps": string[] (<=6 short items, in execution order),',
		'  "unresolvedToolCalls": string[] (tool calls that started but did not finish),',
		'  "openFiles": string[] (file paths touched in this session),',
		'  "lastDecision": string (<=140 chars, the most recent committed decision),',
		'  "blockers": string[] (errors, missing data, awaiting-user items),',
		'  "nextStep": string (<=140 chars, the single most useful next action),',
		'  "confidence": number in [0,1] (how complete the above feels)',
		"}",
		"Rules:",
		"- Extract, do not invent. If a field is unknown, use [] or empty string.",
		"- Never output anything before the opening { or after the closing }.",
		`Working directory: ${input.cwd}`,
		input.gitBranch ? `Git branch: ${input.gitBranch}` : "",
		"Tool calls observed:",
		input.toolCallLines || "(none)",
		"Session transcript:",
		"<session>",
		input.conversationText,
		"</session>",
	].filter(Boolean).join("\n");
}

const extractJsonObject = (text: string): string | null => {
	const stripped = text.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
	const start = stripped.indexOf("{");
	const end = stripped.lastIndexOf("}");
	if (start === -1 || end === -1 || end <= start) return null;
	return stripped.slice(start, end + 1);
};

async function getGitBranch(pi: ExtensionAPI, cwd: string): Promise<string | undefined> {
	try {
		const r = await pi.exec("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], { timeout: 1500 });
		const out = (r.stdout ?? "").trim();
		return out || undefined;
	} catch {
		return undefined;
	}
}

async function callLlmForRecap(
	prompt: string,
	model: NonNullable<(ExtensionContext | ExtensionCommandContext)["model"]>,
	apiKey: string,
	headers: Record<string, string> | undefined,
	signal?: AbortSignal,
): Promise<string | null> {
	const response = await complete(
		model,
		{
			messages: [
				{
					role: "user" as const,
					content: [{ type: "text" as const, text: prompt }],
					timestamp: Date.now(),
				},
			],
		},
		{ apiKey, headers, reasoningEffort: "low", signal },
	);

	const text = response.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map((c) => c.text)
		.join(" ");

	return extractJsonObject(text);
}

async function generateRecap(pi: ExtensionAPI, ctx: ExtensionContext | ExtensionCommandContext): Promise<SessionCheckpoint | null> {
	const branch = ctx.sessionManager.getBranch() as SessionEntry[];
	const lines = extractConversationLines(branch);
	const conversationText = buildConversationTextHelper(lines, MAX_CONVERSATION_CHARS);
	if (!conversationText.trim()) return null;

	const cwd = ctx.cwd;
	const gitBranch = await getGitBranch(pi, cwd);

	const toolCallLinesList: string[] = [];
	for (const entry of branch) {
		if (entry.type === "message" && entry.message?.role === "assistant") {
			toolCallLinesList.push(...toolCallLines(entry.message.content));
		}
	}

	const model = ctx.model;
	if (!model) {
		if (ctx.hasUI) ctx.ui.notify("No active model is selected for /recap", "warning");
		return null;
	}

	const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
	if (!auth.ok) {
		if (ctx.hasUI) ctx.ui.notify(auth.error, "warning");
		return null;
	}
	if (!auth.apiKey) {
		if (ctx.hasUI) ctx.ui.notify(`No API key for ${model.provider}/${model.id}`, "warning");
		return null;
	}

	const prompt = buildRecapPrompt({
		conversationText,
		cwd,
		gitBranch,
		toolCallLines: toolCallLinesList.join("\n"),
	});

	const json = await callLlmForRecap(prompt, model, auth.apiKey, auth.headers);
	if (!json) return null;
	return parseCheckpoint(json);
}

async function generateCheckpointFromMessages(
	pi: ExtensionAPI,
	input: {
		messages: any[];
		cwd: string;
		signal: AbortSignal;
		model: NonNullable<(ExtensionContext | ExtensionCommandContext)["model"]>;
		apiKey: string;
		headers: Record<string, string> | undefined;
	},
): Promise<SessionCheckpoint | null> {
	const transcript = serializeConversation(convertToLlm(input.messages));
	if (!transcript.trim()) return null;

	const gitBranch = await getGitBranch(pi, input.cwd);
	const prompt = buildRecapPrompt({
		conversationText: transcript,
		cwd: input.cwd,
		gitBranch,
		toolCallLines: "",
	});

	const json = await callLlmForRecap(prompt, input.model, input.apiKey, input.headers, input.signal);
	if (!json) return null;
	return parseCheckpoint(json);
}

const capsuleFromCheckpoint = (checkpoint: SessionCheckpoint): RecapCapsule => {
	const status: CapsuleStatus = checkpoint.blockers.length > 0 ? "blocked" : "moving";
	const nextAction = checkpoint.nextStep || "Continue from the current session state.";
	return {
		title: checkpoint.goal.slice(0, 80) || "Return Capsule",
		oneLine: checkpoint.goal.slice(0, 260) || "Session state captured.",
		status,
		lastAction: checkpoint.lastDecision || "Recent session progress was summarized.",
		nextAction: nextAction.slice(0, 220),
		resumePrompt: nextAction.slice(0, 300),
		filesTouched: checkpoint.openFiles.slice(0, 6),
		toolsUsed: checkpoint.unresolvedToolCalls.slice(0, 8),
		blockers: checkpoint.blockers.slice(0, 4),
		confidence: checkpoint.confidence,
	};
};

function statusGlyph(status: CapsuleStatus): string {
	switch (status) {
		case "blocked": return "◆";
		case "waiting": return "◌";
		case "done": return "✓";
		case "risky": return "▲";
		case "moving": return "●";
	}
}

function statusColor(status: CapsuleStatus): "success" | "error" | "warning" | "accent" | "muted" {
	switch (status) {
		case "blocked": return "error";
		case "waiting": return "muted";
		case "done": return "success";
		case "risky": return "warning";
		case "moving": return "accent";
	}
}

async function showCapsuleOverlay(capsule: RecapCapsule, ctx: ExtensionContext | ExtensionCommandContext) {
	if (!ctx.hasUI) return;
	await ctx.ui.custom((_tui, theme, _kb, done) => {
		const color = statusColor(capsule.status);
		const confidence = `${Math.round(capsule.confidence * 100)}% confidence`;
		const files = capsule.filesTouched.length ? capsule.filesTouched.join("  ") : "none detected";
		const blockers = capsule.blockers.length ? capsule.blockers.join("  ·  ") : "none detected";
		const tools = capsule.toolsUsed.length ? capsule.toolsUsed.join("  ") : "none recorded";

		const container = new Container();
		container.addChild(new DynamicBorder((s: string) => theme.fg(color, s)));
		container.addChild(new Text(`${theme.fg(color, statusGlyph(capsule.status))} ${theme.bold(theme.fg("accent", capsule.title))}`, 1, 0));
		container.addChild(new Text(theme.fg("text", capsule.oneLine), 1, 1));
		container.addChild(new Text(`${theme.fg("dim", "STATUS ")} ${theme.fg(color, `${statusGlyph(capsule.status)} ${capsule.status}`)}   ${theme.fg("dim", confidence)}`, 1, 0));
		container.addChild(new Text(`${theme.fg("dim", "LAST   ")} ${capsule.lastAction}`, 1, 0));
		container.addChild(new Text(`${theme.fg("dim", "NEXT   ")} ${theme.fg("accent", capsule.nextAction)}`, 1, 0));
		container.addChild(new Text(`${theme.fg("dim", "FILES  ")} ${theme.fg("muted", files)}`, 1, 0));
		container.addChild(new Text(`${theme.fg("dim", "TOOLS  ")} ${theme.fg("muted", tools)}`, 1, 0));
		container.addChild(new Text(`${theme.fg("dim", "RISKS  ")} ${theme.fg(capsule.blockers.length ? "warning" : "muted", blockers)}`, 1, 0));
		container.addChild(new Text(`${theme.fg("dim", "PROMPT ")} ${theme.fg("success", capsule.resumePrompt)}`, 1, 1));
		container.addChild(new Text(theme.fg("dim", "Enter/Esc close · run /recap resume to place PROMPT in editor"), 1, 0));
		container.addChild(new DynamicBorder((s: string) => theme.fg(color, s)));

		return {
			render: (width: number) => container.render(Math.min(width, 110)),
			invalidate: () => container.invalidate(),
			handleInput: (data: string) => {
				if (matchesKey(data, "enter") || matchesKey(data, "escape")) done(undefined);
			},
		};
	}, { overlay: true, overlayOptions: { width: "90%", maxHeight: "80%", anchor: "center" } });
}

async function renderRecap(pi: ExtensionAPI, ctx: ExtensionContext | ExtensionCommandContext, manual: boolean): Promise<RecapCapsule | null> {
	const sid = ctx.sessionManager.getSessionId();
	const s = getOrCreate(sid);
	if (s.recapInFlight) {
		// Manual /recap should tell the user; auto-recap stays silent.
		if (manual && ctx.hasUI) {
			ctx.ui.notify("A recap is already in progress; please wait.", "info");
		}
		return null;
	}
	s.recapInFlight = true;
	try {
		const branch = ctx.sessionManager.getBranch() as SessionEntry[];
		const sessionHash = hashSessionState(branch);
		const checkpoint = await generateRecap(pi, ctx);
		if (!checkpoint) return null;
		const capsule = capsuleFromCheckpoint(checkpoint);
		const recapText = capsule.oneLine;

		if (!manual) {
			if (s.lastRenderedWasRecap) return capsule;
			if (s.lastRecapText === recapText) return capsule;
			if (s.lastRecapSessionHash === sessionHash) return capsule;
		}

		pi.sendMessage({
			customType: CUSTOM_TYPE,
			content: recapText,
			display: true,
			details: { subtype: "post_turn_summary", manual, sessionHash, checkpoint },
		});

		s.lastRenderedWasRecap = true;
		s.lastRecapText = recapText;
		s.lastRecapSessionHash = sessionHash;
		s.lastCapsule = capsule;
		s.latestCheckpoint = checkpoint;
		persistState(pi, s);
		return capsule;
	} finally {
		s.recapInFlight = false;
	}
}

async function resumeFromCheckpoint(pi: ExtensionAPI, checkpoint: SessionCheckpoint): Promise<void> {
	const body = [
		UNTRUSTED_GUIDANCE,
		"",
		"You are resuming a prior session. The structured checkpoint below was extracted from the previous transcript:",
		"",
		wrapUntrusted(formatCheckpoint(checkpoint), { source: "session-recap" }),
		"",
		"Continue from the **Next step**. If any field looks wrong, ask the user to confirm before acting.",
	].join("\n");
	await pi.sendMessage(
		{ customType: "recap-resume", content: body, display: true, details: { checkpoint } },
		{ triggerTurn: true, deliverAs: "followUp" },
	);
}

export default function (pi: ExtensionAPI) {
	pi.registerFlag("recap-auto", {
		description: "Gate session_before_compact auto-checkpoint (does not trigger on idle)",
		type: "boolean",
		default: AUTO_ENABLED_BY_DEFAULT,
	});

	pi.registerMessageRenderer(CUSTOM_TYPE, (message, { expanded }, theme) => {
		const details = message.details as { checkpoint?: SessionCheckpoint; capsule?: RecapCapsule } | undefined;
		const checkpoint = details?.checkpoint;
		const capsule = checkpoint ? capsuleFromCheckpoint(checkpoint) : (details?.capsule ?? null);
		const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
		const status = capsule?.status ?? "moving";
		const color = statusColor(status);
		let text = `${theme.fg("dim", "※ recap: ")}${theme.fg(color, statusGlyph(status))} ${theme.fg("muted", oneLine(content))}`;

		if (expanded && capsule) {
			text += `\n${theme.fg("dim", "   next: ")}${theme.fg("accent", capsule.nextAction)}`;
			text += `\n${theme.fg("dim", "   resume: ")}${theme.fg("success", capsule.resumePrompt)}`;
			if (capsule.blockers.length) text += `\n${theme.fg("dim", "   risks: ")}${theme.fg("warning", capsule.blockers.join(" · "))}`;
		}

		return new Text(text, 0, 0);
	});

	pi.on("session_start", (_event, ctx) => {
		const sid = ctx.sessionManager.getSessionId();
		const s = getOrCreate(sid);
		for (const entry of ctx.sessionManager.getEntries() as SessionEntry[]) {
			if (entry.type === "custom" && entry.customType === STATE_TYPE && entry.data && typeof entry.data === "object") {
				Object.assign(s, entry.data);
			}
		}
		// Older entries may have persisted `recapInFlight: true` from before
		// persistState() filtered it out; clear it so a prior crash can't block.
		s.recapInFlight = false;

		// Auto recap is OFF by default, but an explicit /recap auto on|off choice should
		// survive reload/resume. Older state entries do not have autoConfiguredByUser,
		// so they still fall back to the CLI flag/default instead of silently pinning
		// stale pre-fix values forever.
		if (!s.autoConfiguredByUser) s.autoEnabled = Boolean(pi.getFlag("recap-auto"));
	});

	// Keep recap messages human-facing; do not feed them back to the model as memory.
	// Also filter out stale recap-resume messages, retaining only the most recent one.
	pi.on("context", (event) => {
		const messages = event.messages as any[];
		const lastResumeIdx = messages.reduce((acc: number, m: any, i: number) =>
			m.role === "custom" && m.customType === "recap-resume" ? i : acc, -1);
		const filtered = messages.filter((m: any, i: number) => {
			if (m.role === "custom" && m.customType === CUSTOM_TYPE) return false;
			if (m.role === "custom" && m.customType === "recap-resume") return i === lastResumeIdx;
			return true;
		});
		return { messages: filtered };
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const sid = ctx.sessionManager.getSessionId();
		const s = getOrCreate(sid);
		if (!s.autoEnabled) return; // pi default compaction proceeds

		const model = ctx.model;
		if (!model) return;

		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
		if (!auth.ok || !auth.apiKey) return;

		const transcript = serializeConversation(convertToLlm(event.preparation.messagesToSummarize));
		const approxTokens = transcript.length / 4;
		if (ctx.hasUI) ctx.ui.notify(
			`Recap will summarize ~${Math.round(approxTokens)} tokens (≈ a sub-LLM call). Disable with /recap auto off.`,
			"info",
		);

		let checkpoint;
		try {
			checkpoint = await generateCheckpointFromMessages(pi, {
				messages: event.preparation.messagesToSummarize,
				cwd: ctx.cwd,
				signal: event.signal,
				model,
				apiKey: auth.apiKey,
				headers: auth.headers,
			});
		} catch (err) {
			// We already promised the user a recap above. If the sub-LLM call fails
			// (network, auth, abort, provider error), surface that so they don't
			// silently get pi's default compaction instead.
			const msg = err instanceof Error ? err.message : String(err);
			if (ctx.hasUI) ctx.ui.notify(
				`Recap failed during compaction; falling back to default summary: ${msg}`,
				"warning",
			);
			return; // pi default compaction proceeds
		}
		if (!checkpoint) return; // pi default compaction proceeds

		s.latestCheckpoint = checkpoint;
		persistState(pi, s);

		return {
			compaction: {
				summary: formatCheckpoint(checkpoint),
				firstKeptEntryId: event.preparation.firstKeptEntryId,
				tokensBefore: event.preparation.tokensBefore,
				details: { checkpoint },
			},
		};
	});

	pi.on("agent_start", (_event, ctx) => {
		const s = getOrCreate(ctx.sessionManager.getSessionId());
		s.lastRenderedWasRecap = false;
	});

	pi.on("agent_end", (_event, ctx) => {
		const s = getOrCreate(ctx.sessionManager.getSessionId());
		s.lastCompletedTurnAt = Date.now();
		s.lastRenderedWasRecap = false;
	});

	pi.on("session_shutdown", (_event, ctx) => {
		const sid = ctx.sessionManager.getSessionId();
		states.delete(sid);
	});

	pi.registerCommand("recap", {
		description: "Generate a one-line Return Capsule summary of the current session",
		getArgumentCompletions: (prefix: string) => {
			const values = ["full", "resume", "auto on", "auto off", "status"];
			return values.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value }));
		},
		handler: async (args, ctx) => {
			const sid = ctx.sessionManager.getSessionId();
			const s = getOrCreate(sid);
			const sub = args.trim().toLowerCase();
			if (sub === "auto on" || sub === "on") {
				s.autoEnabled = true;
				s.autoConfiguredByUser = true;
				pi.appendEntry(STATE_TYPE, { ...s, updatedAt: Date.now() });
				if (ctx.hasUI) ctx.ui.notify("Auto recap enabled", "info");
				return;
			}
			if (sub === "auto off" || sub === "off") {
				s.autoEnabled = false;
				s.autoConfiguredByUser = true;
				pi.appendEntry(STATE_TYPE, { ...s, updatedAt: Date.now() });
				if (ctx.hasUI) ctx.ui.notify("Auto recap disabled", "info");
				return;
			}
			if (sub === "auto" || sub === "status") {
				if (ctx.hasUI) ctx.ui.notify(`Auto recap is ${s.autoEnabled ? "enabled" : "disabled"}`, "info");
				return;
			}
			if (sub === "resume") {
				const checkpoint = s.latestCheckpoint;
				if (!checkpoint) {
					if (ctx.hasUI) ctx.ui.notify("No checkpoint available; try /recap save first.", "warning");
					return;
				}
				await resumeFromCheckpoint(pi, checkpoint);
				return;
			}

			await ctx.waitForIdle();
			if (ctx.hasUI) ctx.ui.notify(sub === "full" ? "Opening Return Capsule..." : "Generating recap...", "info");
			try {
				const capsule = await renderRecap(pi, ctx, true);
				if (sub === "full" && capsule) await showCapsuleOverlay(capsule, ctx);
			} catch (error) {
				if (ctx.hasUI) ctx.ui.notify(`Recap failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
			}
		},
	});
}
