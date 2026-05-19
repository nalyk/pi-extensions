/**
 * Test harness: a fake ExtensionAPI that captures registrations and lets
 * tests drive event handlers synthetically. Not a complete pi clone — only
 * the surface exercised by pi-extensions code.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface CustomEntry {
  type: "custom";
  customType: string;
  data: unknown;
}

interface MessageEntry {
  type: "message";
  role: string;
  content: unknown;
  usage?: unknown;
}

type SessionEntry = CustomEntry | MessageEntry;

interface FakeSessionManager {
  getBranch(): SessionEntry[];
  getSessionFile?(): string;
}

interface FakeRegistered {
  tools: Map<string, unknown>;
  commands: Map<string, unknown>;
  messageRenderers: Map<string, unknown>;
  flags: Map<string, unknown>;
  eventHandlers: Map<string, Array<(...args: any[]) => any>>;
}

export interface FakePi extends ExtensionAPI {
  _registered: FakeRegistered;
  _sessionManager: FakeSessionManager;
  _entries: SessionEntry[];
  _sentMessages: any[];
  _execLog: Array<{ cmd: string; args: string[] }>;
  emit(eventName: string, event: any, ctx?: any): Promise<any>;
}

export function createFakePi(opts: { cwd?: string } = {}): FakePi {
  const tools = new Map<string, unknown>();
  const commands = new Map<string, unknown>();
  const messageRenderers = new Map<string, unknown>();
  const flags = new Map<string, unknown>();
  const eventHandlers = new Map<string, Array<(...args: any[]) => any>>();
  const entries: SessionEntry[] = [];
  const sentMessages: any[] = [];
  const execLog: Array<{ cmd: string; args: string[] }> = [];
  let activeTools: string[] = [];

  const sessionManager: FakeSessionManager = {
    getBranch: () => entries.slice(),
    getSessionFile: () => "fake-session-file",
  };

  const pi: FakePi = {
    _registered: { tools, commands, messageRenderers, flags, eventHandlers },
    _sessionManager: sessionManager,
    _entries: entries,
    _sentMessages: sentMessages,
    _execLog: execLog,

    registerTool: (spec: any) => {
      tools.set(spec.name, spec);
    },
    registerCommand: (name: string, spec: any) => {
      commands.set(name, spec);
    },
    registerMessageRenderer: (type: string, fn: any) => {
      messageRenderers.set(type, fn);
    },
    registerFlag: (name: string, spec: any) => {
      flags.set(name, spec);
    },
    registerShortcut: (_shortcut: any, _options: any) => {
      // no-op stub
    },
    on: (event: string, handler: any) => {
      const arr = eventHandlers.get(event) ?? [];
      arr.push(handler);
      eventHandlers.set(event, arr);
    },
    sendMessage: (msg: any) => {
      sentMessages.push(msg);
    },
    sendUserMessage: (_content: any, _options?: any) => {
      // no-op stub
    },
    appendEntry: (customType: string, data: unknown) => {
      entries.push({ type: "custom", customType, data });
    },
    setSessionName: (_name: string) => {
      // no-op stub
    },
    getSessionName: () => "fake-session",
    setLabel: (_entryId: string, _label: string | undefined) => {
      // no-op stub
    },
    exec: async (cmd: string, args: string[]) => {
      execLog.push({ cmd, args });
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    getActiveTools: () => activeTools.slice(),
    getAllTools: () => [],
    setActiveTools: (names: string[]) => {
      activeTools = names.slice();
    },
    getCommands: () => [],
    setModel: async (_model: any) => false,
    getThinkingLevel: () => "medium",
    setThinkingLevel: (_level: any) => {
      // no-op stub
    },
    getFlag: (name: string) => flags.get(name) as boolean | string | undefined,
    registerProvider: (_name: string, _config: any) => {
      // no-op stub
    },
    unregisterProvider: (_name: string) => {
      // no-op stub
    },
    events: {
      on: (_event: string, _handler: any) => () => {},
      emit: async (_event: string, _data: any) => {},
    } as any,

    emit: async (eventName: string, event: any, ctx: any = { hasUI: false, cwd: opts.cwd ?? process.cwd(), sessionManager }) => {
      const handlers = eventHandlers.get(eventName) ?? [];
      for (const h of handlers) {
        const result = await h(event, ctx);
        if (result !== undefined) {
          return result;
        }
      }
      return undefined;
    },
  } as unknown as FakePi;

  return pi;
}
