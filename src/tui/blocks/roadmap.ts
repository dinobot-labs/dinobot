import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ToolBlock } from "../state.ts";
import { bold, color, glyph, icons, spacing } from "../theme.ts";
import type { RenderContext } from "../screen.ts";
import { toolSummary } from "./tools.ts";

/**
 * The roadmap progress view: one line per turn, drawn as a status-mark track plus a count and the step that mattered.
 * Marks reuse the todo vocabulary (Grok's step list), so a turn reads as the same kind of checklist as the plan. A
 * turn leaves no line until it has finished once; from then on its line stays and follows later calls, so a turn the
 * person is watching never blinks in and out (see the transcript's shown-track set).
 */
export type RoadmapRenderer = (tools: readonly ToolBlock[], width: number, ctx: RenderContext) => string[];

/** The track shows this many marks before it collapses to head, ellipsis and tail. */
const MAX_MARKS = 12;
const indent = " ".repeat(spacing.bullet);

type Mark = { text: string; style: (text: string) => string };

/** One mark per tool call, in the todo vocabulary; a track shown while its turn keeps working marks the live call. */
function toolMark(block: ToolBlock): Mark {
	switch (block.status) {
		case "done": return { text: icons().status.done, style: color.accentSuccess };
		case "error": return { text: icons().status.failed, style: color.accentError };
		case "cancelled": return { text: icons().status.cancelled, style: color.textSecondary };
		case "running": return { text: glyph.todoInProgress, style: (text) => bold(color.accentRunning(text)) };
		default: return { text: glyph.todoPending, style: color.textSecondary };
	}
}

/** Marks for at most `MAX_MARKS` steps; a longer track keeps its head and tail and counts the middle in the ellipsis. */
const track = (steps: readonly Mark[]): string => {
	if (steps.length <= MAX_MARKS) return steps.map((mark) => mark.style(mark.text)).join("");
	const head = steps.slice(0, MAX_MARKS - 3);
	const tail = steps.slice(-2);
	return [...head.map((mark) => mark.style(mark.text)), color.textSecondary(glyph.ellipsis), ...tail.map((mark) => mark.style(mark.text))].join("");
};

/** The failed step's summary when the turn failed, else the last finished one, styled by why it matters. */
function finalStep(tools: readonly ToolBlock[]): string {
	const failed = tools.find((block) => block.status === "error");
	if (failed !== undefined) return color.accentError(toolSummary(failed));
	const last = tools.findLast((block) => block.status === "done" || block.status === "cancelled");
	return last === undefined ? "" : color.textSecondary(toolSummary(last));
}

/** `✓✓✓ 3/3 · Read src/tui/screen.ts` — the settled turn cut to the room the track and count leave. */
function runLine(tools: readonly ToolBlock[], width: number): string {
	const done = tools.filter((block) => block.status === "done").length;
	const failed = tools.filter((block) => block.status === "error").length;
	const counts = `${done}/${tools.length}${failed > 0 ? ` · ${failed} failed` : ""}`;
	const current = finalStep(tools);
	const parts = [track(tools.map(toolMark)), color.textSecondary(counts), current].filter((part) => part !== "");
	const line = `${indent}${parts.join("  ")}`;
	return visibleWidth(line) <= width ? line : truncateToWidth(line, Math.max(0, width), glyph.ellipsis);
}

/** A call that reached a terminal state. */
const terminal = (block: ToolBlock): boolean => block.status === "done" || block.status === "error" || block.status === "cancelled";

/**
 * Whether the turn has finished once: either every call is terminal or the user already moved past it (`closed`) — a
 * `pending` leftover from an interrupted call can then never start, so it must not swallow the whole turn. While the
 * thread is still running that turn (`live`), a call that is still running keeps it open even when a steer inserted a
 * prompt after it: that call is what the person is watching, and the track appears when it settles (or stays, once
 * shown). A turn whose run ended with a call left `running` (no result ever came) is over, not live.
 */
export const turnFinished = (tools: readonly ToolBlock[], closed: boolean, live: boolean): boolean =>
	tools.length > 0 && (closed || tools.every(terminal)) && !(live && tools.some((block) => block.status === "running"));

/**
 * The roadmap slot of one turn: its track line. Visibility is the transcript's call (see `turnFinished` and the
 * shown-run set): a track that has once appeared keeps its place and follows later calls in the same turn, so the
 * view never blinks between one call settling and the next starting.
 */
export function renderRoadmap(tools: readonly ToolBlock[], width: number, _ctx: RenderContext): string[] {
	if (tools.length === 0) return [];
	return [runLine(tools, width)];
}
