import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { renderLayoutFrame } from "../node_modules/@earendil-works/pi-tui/dist/layout.js";
import { MemoryTerminal } from "../script/bench/tui-render.ts";
import type { Manifest } from "../src/manifest.ts";
import { ChatApp } from "../src/tui/app.ts";
import type { ApiClient } from "../src/tui/client.ts";
import { FileTuiPreferences, type TuiPreferencesStore } from "../src/tui/preferences.ts";
import { defaultRenderers, Transcript } from "../src/tui/screen.ts";
import { ChatState, type ToolBlock } from "../src/tui/state.ts";
import { nextToolProgressMode, type ToolProgressMode } from "../src/tui/view.ts";

let ids = 0;
const tool = (status: ToolBlock["status"], name = "bash", args: ToolBlock["args"] = { command: "pwd" }): ToolBlock => ({
	kind: "tool", id: `c${++ids}`, version: 1, callId: `c${ids}`, name, args, status, output: "", startedAt: 0,
});
const plain = (transcript: Transcript, width = 100): string => transcript.render(width).map(stripTerminalSequences).join("\n");
/** A live run: a tool can only be `running` while the thread has one, and its end is a turn boundary too. */
const openRun = (state: ChatState): void => { state.data.run = { startedAt: 0, phase: "tool", phaseStartedAt: 0 }; };
const endRun = (state: ChatState): void => { state.data.run = undefined; };

test("the Ctrl+G cycle visits running-only and roadmap and returns to standard", () => {
	let mode: ToolProgressMode = "standard";
	const seen: ToolProgressMode[] = [];
	for (let step = 0; step < 6; step++) {
		mode = nextToolProgressMode(mode);
		seen.push(mode);
	}
	expect(seen).toEqual(["running", "roadmap", "standard", "running", "roadmap", "standard"]);
});

test("running-only view hides finished calls, keeps each active call on one line, and keeps errors", () => {
	const state = new ChatState();
	const finished = tool("done");
	const failed = tool("error", "bash", { command: "exit 1" });
	const running = tool("running", "bash", { command: "sleep 5" });
	const thought = { kind: "thinking", id: `t${++ids}`, version: 1, text: "plan", startedAt: 0, endedAt: 1, streaming: false } as const;
	state.data.blocks.push(finished, thought, failed, running, { kind: "user", id: `u${++ids}`, version: 1, text: "hi", at: 0 });
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("running");
	const lines = plain(transcript).split("\n").filter((line) => line.trim() !== "");
	expect(lines.join("\n")).not.toContain("pwd");
	expect(lines.join("\n")).not.toContain("plan");
	expect(lines.join("\n")).toContain("exit 1");
	expect(lines.filter((line) => line.includes("sleep 5"))).toHaveLength(1);
	// The finished call leaves no row behind, not even a blank gap.
	expect(lines.filter((line) => line.includes("pwd"))).toHaveLength(0);
});

test("a call that finishes while the running-only view is up drops out of its row", () => {
	const state = new ChatState();
	const block = tool("running", "bash", { command: "sleep 5" });
	const later = tool("running", "read", { path: "src/a.ts" });
	state.data.blocks.push(block, later);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("running");
	expect(plain(transcript)).toContain("sleep 5");
	block.status = "done";
	block.version++;
	state.data.dirty.add(block.id);
	const after = plain(transcript);
	expect(after).not.toContain("sleep 5");
	expect(after).toContain("src/a.ts");
});

test("roadmap view replaces a finished turn's calls with one progress track and keeps live thoughts", () => {
	const state = new ChatState();
	state.data.blocks.push(
		tool("done"), tool("done"), tool("error", "bash", { command: "exit 1" }), tool("done", "bash", { command: "sleep 5" }),
		{ kind: "thinking", id: `t${++ids}`, version: 1, text: "settled", startedAt: 0, endedAt: 1, streaming: false } as never,
	);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	const text = plain(transcript);
	expect(text).not.toContain("pwd");
	expect(text).not.toContain("settled");
	expect(text).toContain("3/4");
	expect(text).toContain("1 failed");
});

test("a turn that is still working leaves no track at all", () => {
	const state = new ChatState();
	const settled = tool("done");
	const active = tool("running", "bash", { command: "sleep 5" });
	openRun(state);
	state.data.blocks.push(settled, active);
	state.data.todos = [
		{ id: "1", content: "read the code", status: "completed" },
		{ id: "2", content: "add the mode", status: "in_progress" },
	];
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	// 진행 중인 턴은 흔적을 남기지 않는다: Todo 트랙도, 단계 요약도, 빈 줄도 없다.
	expect(plain(transcript)).toBe("");
	// 마지막 호출이 끝나면 그때 한 줄로 나타난다.
	active.status = "done";
	active.version++;
	state.data.dirty.add(active.id);
	const text = plain(transcript);
	expect(text).toContain("2/2");
	// Todo 트랙은 그리지 않고, 마지막 단계 요약만 한 번 남는다.
	expect(text).not.toContain("add the mode");
	expect(text.match(/sleep 5/g) ?? []).toHaveLength(1);
});

test("roadmap view collapses long runs to head, ellipsis and tail marks", () => {
	const state = new ChatState();
	state.data.blocks.push(...Array.from({ length: 20 }, () => tool("done")));
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	const text = plain(transcript);
	expect(text).toContain("...");
	expect(text).toContain("20/20");
});

test("roadmap view merges calls separated by prose into one track and never lists individual calls", () => {
	const state = new ChatState();
	state.data.blocks.push(
		tool("done", "bash", { command: "echo one" }),
		{ kind: "agent", id: `a${++ids}`, version: 1, text: "중간 답변", at: 0, streaming: false },
		tool("done", "bash", { command: "echo two" }),
		tool("cancelled", "bash", { command: "sleep 5" }),
	);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	const text = plain(transcript);
	expect(text).toContain("중간 답변");
	expect(text).toContain("2/3");
	// 개별 호출 나열은 없다: 트랙 하나만 도구를 대표한다.
	expect(text).not.toContain("echo one");
	expect(text).not.toContain("echo two");
	expect(text.match(/echo/g) ?? []).toHaveLength(0);
});

test("a user prompt starts a new roadmap track", () => {
	const state = new ChatState();
	state.data.blocks.push(
		tool("done", "bash", { command: "echo one" }),
		{ kind: "user", id: `u${++ids}`, version: 1, text: "다음 작업", at: 0 },
		tool("done", "read", { path: "src/b.ts" }),
	);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	const text = plain(transcript);
	// 턴마다 트랙 하나: 마지막 단계 요약은 트랙에 한 번, 개별 나열 행은 없다.
	expect(text.match(/✓\s+1\/1/g)?.length).toBe(2);
	expect(text.split("echo one").length - 1).toBe(1);
	expect(text).toContain("src/b.ts");
});

test("a turn the user moved past still leaves a track when a call never ran", () => {
	const state = new ChatState();
	openRun(state);
	// 중단된 호출(steer): 실행되지 못한 pending 호출이 남아도 사용자가 다음 턴으로 넘어갔으면 그 턴은 끝난 것이다.
	const skipped = tool("pending", "bash", { command: "echo skipped" });
	const ran = tool("done", "bash", { command: "echo ran" });
	state.data.blocks.push(skipped, ran, { kind: "user", id: `u${++ids}`, version: 1, text: "다음", at: 0 });
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	expect(plain(transcript)).toContain("1/2");
	// 다음 턴은 아직 실행 중이므로 자기 트랙을 남기지 않고, 앞 턴의 트랙은 그대로 있다.
	state.data.blocks.push(tool("running", "bash", { command: "sleep 5" }), { kind: "user", id: `u${++ids}`, version: 1, text: "그 다음", at: 0 });
	const after = plain(transcript);
	expect(after.match(/1\/2/g) ?? []).toHaveLength(1);
	expect(after).not.toContain("0/1");
});

test("a track that has appeared stays on screen while the same turn keeps working", () => {
	const state = new ChatState();
	const first = tool("running", "bash", { command: "echo one" });
	openRun(state);
	state.data.blocks.push(first);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	// 아직 끝나지 않은 턴은 흔적이 없다.
	expect(plain(transcript)).toBe("");
	first.status = "done";
	first.version++;
	state.data.dirty.add(first.id);
	expect(plain(transcript)).toContain("1/1");
	// 같은 턴에서 다음 호출이 시작돼도 트랙은 사라지지 않고 그 자리에서 갱신된다.
	const second = tool("running", "bash", { command: "echo two" });
	state.data.blocks.push(second);
	state.data.structure++;
	state.data.dirty.add(second.id);
	const text = plain(transcript);
	expect(text).toContain("1/2");
	expect(text).not.toBe("");
	second.status = "done";
	second.version++;
	state.data.dirty.add(second.id);
	expect(plain(transcript)).toContain("2/2");
});

test("a call that finishes updates the roadmap track even when its own row is hidden", () => {
	const state = new ChatState();
	const first = tool("running", "bash", { command: "echo one" });
	const second = tool("running", "bash", { command: "sleep 5" });
	openRun(state);
	state.data.blocks.push(first, second);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	expect(plain(transcript)).toBe("");
	first.status = "done";
	first.version++;
	state.data.dirty.add(first.id);
	// 아직 한 호출이 실행 중이므로 트랙은 여전히 없다.
	expect(plain(transcript)).toBe("");
	second.status = "done";
	second.version++;
	state.data.dirty.add(second.id);
	const text = plain(transcript);
	expect(text).toContain("2/2");
	expect(text).not.toContain("echo one");
});

test("the run ending closes the last track even when an interrupted call was left pending", () => {
	const state = new ChatState();
	openRun(state);
	const done = tool("done", "read", { path: "src/a.ts" });
	const skipped = tool("pending", "bash", { command: "echo never ran" });
	state.data.blocks.push(done, skipped);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	// 실행 중인 런이 살아 있는 동안에는 그 턴이 끝나지 않았다: 
	expect(plain(transcript)).toBe("");
	// 런이 끝나면(중단으로 pending이 남아도) 그 턴은 지나간 것이다: 한 줄로 남는다.
	endRun(state);
	const text = plain(transcript);
	expect(text).toContain("1/2");
	expect(text).toContain("src/a.ts");
});

test("a turn whose run ended with a call still running still shows its track", () => {
	// 중단으로 tool result가 끝내 오지 않으면 호출이 running인 채 런이 끝난다: 그 턴은 지나간 것이므로 줄을 남긴다.
	const state = new ChatState();
	openRun(state);
	const stuck = tool("running", "bash", { command: "sleep 999" });
	state.data.blocks.push(tool("done", "read", { path: "src/a.ts" }), stuck);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	// 런이 살아 있는 동안에는 그 호출이 무엇인지 지켜보는 중이라 트랙이 없다.
	expect(plain(transcript)).toBe("");
	endRun(state);
	// 런이 끝나면 running 잔여는 이력이다: 그 턴은 한 줄로 남는다.
	expect(plain(transcript)).toContain("1/2");
});

test("sticky tracks are keyed by callId, so a reattached snapshot keeps them", () => {
	const state = new ChatState();
	const first = { ...tool("running", "bash", { command: "echo one" }), id: "row-1", callId: "call-1" };
	openRun(state);
	state.data.blocks.push(first);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	first.status = "done";
	first.version++;
	state.data.dirty.add(first.id);
	expect(plain(transcript)).toContain("1/1");
	// 스냅샷 재접속: 같은 호출이 새 블록 id로 다시 들어오고 그 사이 다음 호출이 시작된다.
	const replayFirst = { ...tool("done", "bash", { command: "echo one" }), id: "row-11", callId: "call-1" };
	const next = { ...tool("running", "bash", { command: "sleep 5" }), id: "row-12", callId: "call-2" };
	state.data.blocks.splice(0, state.data.blocks.length, replayFirst, next);
	state.data.structure++;
	// 블록 id가 전부 바뀌어도 sticky는 callId로 유지된다: 트랙이 사라졌다가 다시 나타나지 않는다.
	const text = plain(transcript);
	expect(text).toContain("1/2");
	expect(text).toContain("echo one");
});

test("a track updates mid-session when its calls span several rows", () => {
	// 한 턴의 호출이 prose와 생각으로 나뉘어 여러 행에 걸치면, 행 인덱스와 블록 인덱스가 어긋난다 —
	// 그 상태에서도 호출이 끝나면 헤드 행이 다시 그려져야 한다(전체 리빌드 없이).
	const state = new ChatState();
	openRun(state);
	const first = tool("done", "bash", { command: "echo one" });
	state.data.blocks.push(first, { kind: "agent", id: `a${++ids}`, version: 1, text: "설명 문단", at: 0, streaming: false });
	const second = tool("running", "bash", { command: "echo two" });
	state.data.blocks.push({ kind: "thinking", id: `t${++ids}`, version: 1, text: "생각", startedAt: 0, endedAt: 1, streaming: false }, second);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	// 아직 한 호출이 도는 동안에는 트랙이 없다(설명 문단만 그대로 보인다).
	expect(plain(transcript)).not.toContain("2/2");
	second.status = "done";
	second.version++;
	state.data.dirty.add(second.id);
	// 부분 갱신(구조 변경 없음)만으로 트랙이 나타난다.
	expect(plain(transcript)).toContain("2/2");
	expect(plain(transcript)).toContain("echo two");
});

test("a prompt closing an interrupted turn repaints that turn's track without a full rebuild", () => {
	const state = new ChatState();
	openRun(state);
	const skipped = tool("pending", "bash", { command: "echo skipped" });
	state.data.blocks.push(skipped);
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	expect(plain(transcript)).toBe("");
	// user 블록이 추가되면 그 런은 closed가 되고, 헤드 행이 다시 그려져 트랙이 나타난다.
	state.data.blocks.push({ kind: "user", id: `u${++ids}`, version: 1, text: "다음", at: 0 });
	expect(plain(transcript)).toContain("0/1");
});

test("switching back to standard restores every call and the fold modes", () => {
	const state = new ChatState();
	openRun(state);
	state.data.blocks.push(tool("done", "bash", { command: "echo one" }), tool("running", "bash", { command: "sleep 5" }));
	const transcript = new Transcript(state, defaultRenderers);
	transcript.setToolsProgress("roadmap");
	// 실행 중인 호출이 있는 턴은 트랙을 남기지 않는다.
	expect(plain(transcript)).toBe("");
	transcript.setToolsProgress("standard");
	expect(plain(transcript)).toContain("echo one");
	expect(plain(transcript)).toContain("sleep 5");
});

class InputTerminal extends MemoryTerminal {
	onInput: ((data: string) => void) | undefined;
	override start(onInput: (data: string) => void, onResize: () => void): void {
		this.onInput = onInput;
		super.start(onInput, onResize);
	}
}
const manifest = { model: { provider: "fake", modelId: "fake" }, toolMode: "hybrid" } as Manifest;
const client = {
	commands: async () => [],
	threadModel: async () => ({ model: "fake/fake", thinkingLevel: "off", supportedThinkingLevels: ["off"] }),
	events: async () => {},
} as unknown as ApiClient;
function app(preferences: TuiPreferencesStore) {
	const terminal = new InputTerminal(100, 30);
	const chat = new ChatApp(client, manifest, "main", undefined, undefined, 10000, terminal, { preferences });
	chat.start();
	return { chat, terminal };
}

test("the footer swaps Ctrl+O's hint for the progress mode on screen", () => {
	const terminal = new InputTerminal(120, 40);
	const chat = new ChatApp(client, manifest, "main", undefined, undefined, 10000, terminal, { preferences: { load: () => ({ toolsExpanded: false }), save() {} } });
	chat.start();
	try {
		const footer = (): string => renderLayoutFrame(chat.screen["root"], 120, 40, () => {}).lines.map(stripTerminalSequences).join("\n");
		// The welcome screen shows the version line, so start a run to see the hints bar.
		chat.chat.apply({ type: "run_start", inputs: [] });
		// The bar keeps six hints in every progress mode: Ctrl+O's fold has no listing to flip while
		// calls are summarized, so the always-on Ctrl+G hint stands in for it inside 120 columns.
		// The hint names the mode on screen now, not the one Ctrl+G switches to next.
		expect(footer()).toContain("Ctrl+g:All tools");
		expect(footer()).not.toContain("Ctrl+o");
		chat.screen.setToolsProgress("running");
		expect(footer()).toContain("Ctrl+g:Running tools");
		chat.screen.setToolsProgress("roadmap");
		expect(footer()).toContain("Ctrl+g:Roadmap");
	} finally {
		chat.screen.stop();
	}
});

test("Ctrl+G cycles the progress view, saves it, and a fresh app restores it", () => {
	const dir = mkdtempSync(join(tmpdir(), "dinobot-progress-"));
	const path = join(dir, "tui.json");
	const first = app(new FileTuiPreferences(path));
	try {
		expect(first.chat.screen.toolsProgress).toBe("standard");
		first.terminal.onInput?.("\x07");
		expect(first.chat.screen.toolsProgress).toBe("running");
		expect(new FileTuiPreferences(path).load().toolsProgress).toBe("running");
		first.terminal.onInput?.("\x07");
		expect(first.chat.screen.toolsProgress).toBe("roadmap");
		// Held key: repeats are swallowed, so a press, repeats and a release advance exactly one step.
		first.terminal.onInput?.("\x1b[103;5:2u");
		expect(first.chat.screen.toolsProgress).toBe("roadmap");
		const restarted = app(new FileTuiPreferences(path));
		try {
			expect(restarted.chat.screen.toolsProgress).toBe("roadmap");
			restarted.terminal.onInput?.("\x07");
			expect(restarted.chat.screen.toolsProgress).toBe("standard");
			// Back at standard the key is omitted, so older binaries read the file unchanged.
			expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, toolsExpanded: false });
		} finally {
			restarted.chat.screen.stop();
		}
	} finally {
		first.chat.screen.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});
