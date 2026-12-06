import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { TodoItem } from "../../core/ui-contract.ts";
import type { ToolBlock } from "../state.ts";
import { bold, color, glyph, icons, spacing } from "../theme.ts";
import type { RenderContext } from "../screen.ts";
import { toolSummary } from "./tools.ts";

/**
 * The roadmap progress view: one line per verb run, drawn as a status-mark track plus a count and the step that matters
 * now. Marks reuse the todo vocabulary (Grok's step list), so a run reads as the same kind of checklist as the plan.
 */
export type RoadmapRenderer = (tools: readonly ToolBlock[], todos: readonly TodoItem[], width: number, ctx: RenderContext) => string[];

/** The track shows this many marks before it collapses to head, ellipsis and tail. */
const MAX_MARKS = 12;
const indent = " ".repeat(spacing.bullet);

type Mark = { text: string; style: (text: string) => string };

/** One mark per tool call; running work is the track's live head, terminal states never move. */
export function toolMark(block: ToolBlock): Mark {
	switch (block.status) {
		case "done": return { text: icons().status.done, style: color.accentSuccess };
		case "error": return { text: icons().status.failed, style: color.accentError };
		case "cancelled": return { text: icons().status.cancelled, style: color.textSecondary };
		case "running": return { text: glyph.todoInProgress, style: (text) => bold(color.accentRunning(text)) };
		default: return { text: glyph.todoPending, style: color.textSecondary };
	}
}

const todoMark = (todo: TodoItem): Mark => {
	switch (todo.status) {
		case "completed": return { text: glyph.todoCompleted, style: color.accentSuccess };
		case "cancelled": return { text: glyph.todoCancelled, style: color.textSecondary };
		case "in_progress": return { text: glyph.todoInProgress, style: (text) => bold(color.warning(text)) };
		default: return { text: glyph.todoPending, style: color.textPrimary };
	}
};

/** Marks for at most `MAX_MARKS` steps; a longer track keeps its head and tail and counts the middle in the ellipsis. */
const track = (steps: readonly Mark[]): string => {
	if (steps.length <= MAX_MARKS) return steps.map((mark) => mark.style(mark.text)).join("");
	const head = steps.slice(0, MAX_MARKS - 3);
	const tail = steps.slice(-2);
	return [...head.map((mark) => mark.style(mark.text)), color.textSecondary(glyph.ellipsis), ...tail.map((mark) => mark.style(mark.text))].join("");
};

/** The first active step's summary, else the failed one, else the latest finished one, styled by why it matters. */
function currentStep(tools: readonly ToolBlock[]): string {
	const running = tools.find((block) => block.status === "running") ?? tools.find((block) => block.status === "pending");
	if (running !== undefined) return bold(color.accentRunning(toolSummary(running)));
	const failed = tools.find((block) => block.status === "error");
	if (failed !== undefined) return color.accentError(toolSummary(failed));
	const last = tools.findLast((block) => block.status === "done" || block.status === "cancelled");
	return last === undefined ? "" : color.textSecondary(toolSummary(last));
}

/** `▸ Reading src/tui/screen.ts` — the running step cut to the room the track and count leave. */
function runLine(tools: readonly ToolBlock[], width: number): string {
	const done = tools.filter((block) => block.status === "done").length;
	const failed = tools.filter((block) => block.status === "error").length;
	const counts = `${done}/${tools.length}${failed > 0 ? ` · ${failed} failed` : ""}`;
	const current = currentStep(tools);
	const parts = [track(tools.map(toolMark)), color.textSecondary(counts), current].filter((part) => part !== "");
	const line = `${indent}${parts.join("  ")}`;
	return visibleWidth(line) <= width ? line : truncateToWidth(line, Math.max(0, width), glyph.ellipsis);
}

/** The plan's own track: one mark per todo, then the done count and the step under way. */
function todoLine(todos: readonly TodoItem[], width: number): string {
	const completed = todos.filter((todo) => todo.status === "completed").length;
	const current = todos.find((todo) => todo.status === "in_progress") ?? todos.find((todo) => todo.status === "pending");
	const label = current === undefined ? "all done" : current.content.replace(/\s+/g, " ");
	const parts = [track(todos.map(todoMark)), color.textSecondary(`${completed}/${todos.length}`), bold(color.textPrimary(label))];
	const line = `${indent}${parts.join("  ")}`;
	return visibleWidth(line) <= width ? line : truncateToWidth(line, Math.max(0, width), glyph.ellipsis);
}

/**
 * The roadmap slot of one verb run: the run's track line, and — while that run is the live one and a plan exists — the
 * plan's track above it, so the current step always sits in both its lists. Finished runs keep one muted line.
 */
export function renderRoadmap(tools: readonly ToolBlock[], todos: readonly TodoItem[], width: number, _ctx: RenderContext): string[] {
	if (tools.length === 0) return [];
	const lines: string[] = [];
	const active = tools.some((block) => block.status === "running" || block.status === "pending");
	if (active && todos.length > 0) lines.push(todoLine(todos, width));
	lines.push(runLine(tools, width));
	return lines;
}
