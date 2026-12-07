/**
 * Screen-wide view toggles: Ctrl+O (tool details), Ctrl+E (thinking), Ctrl+X (shortcuts cheatsheet).
 *
 * The state is a point in {0,1}³ and each key is the involution `toggle(s, k)` that flips coordinate `k` only.
 * A transcript entry of a toggle class is open iff `mode ⊕ flipped`: the class mode from here XOR the entry's own
 * Right/Left override. Changing a class mode clears that class's overrides, so every entry of it then matches the mode.
 */
export type ViewToggle = "tools" | "thinking" | "shortcuts";
export type ViewState = Readonly<Record<ViewToggle, boolean>>;

export const initialView: ViewState = { tools: false, thinking: false, shortcuts: false };

export function setView(state: ViewState, key: ViewToggle, value: boolean): ViewState {
	return state[key] === value ? state : { ...state, [key]: value };
}

export function toggleView(state: ViewState, key: ViewToggle): ViewState {
	return setView(state, key, !state[key]);
}

/** An entry is open when its class mode and its own override disagree. */
export const entryOpen = (mode: boolean, flipped: boolean): boolean => mode !== flipped;

/**
 * How the transcript shows tool work, cycled by Ctrl+G (independent of Ctrl+O's fold): `standard` lists every call,
 * `running` keeps one line per active call and hides finished ones (errors stay), and `roadmap` replaces each run's
 * calls with a single progress track (blocks/roadmap.ts).
 */
export type ToolProgressMode = "standard" | "running" | "roadmap";
export const TOOL_PROGRESS_MODES: readonly ToolProgressMode[] = ["standard", "running", "roadmap"];

export const isToolProgressMode = (value: unknown): value is ToolProgressMode =>
	typeof value === "string" && (TOOL_PROGRESS_MODES as readonly string[]).includes(value);

/** The mode Ctrl+G lands on next; the footer hint names it. */
export const nextToolProgressMode = (mode: ToolProgressMode): ToolProgressMode =>
	TOOL_PROGRESS_MODES[(TOOL_PROGRESS_MODES.indexOf(mode) + 1) % TOOL_PROGRESS_MODES.length] as ToolProgressMode;
