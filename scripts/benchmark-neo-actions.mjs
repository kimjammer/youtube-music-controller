import { rollup } from "rollup";
import typescript from "@rollup/plugin-typescript";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

// Compile the current Neo action implementations into a temporary ESM bundle
const outDir = path.resolve("node_modules/.cache/ytm-bench");
fs.mkdirSync(outDir, { recursive: true });

const bundle = await rollup({
	input: {
		info: "src/actions/neo-song-info.ts",
		time: "src/actions/neo-song-time.ts",
		store: "src/common/player-state-store.ts",
		api: "src/common/api-client.ts",
		types: "src/common/api-types.ts",
		svg: "src/common/svg-scroller.ts"
	},
	external: (id) => id.startsWith("node:") || (!id.startsWith(".") && !path.isAbsolute(id)),
	plugins: [
		typescript({
			tsconfig: "tsconfig.json"
		})
	]
});

await bundle.write({
	dir: outDir,
	format: "esm"
});
await bundle.close();

const { NeoSongInfo } = await import(pathToFileURL(path.join(outDir, "info.js")).href);
const { NeoSongTime } = await import(pathToFileURL(path.join(outDir, "time.js")).href);
const { PlayerStateStore } = await import(pathToFileURL(path.join(outDir, "store.js")).href);
const { ApiClient } = await import(pathToFileURL(path.join(outDir, "api.js")).href);
const { DataTypes, MediaType } = await import(pathToFileURL(path.join(outDir, "types.js")).href);
const { SvgScroller } = await import(pathToFileURL(path.join(outDir, "svg.js")).href);

class FakeWsClient {
	subscribers = new Map();
	subscribe(type, cb) {
		const list = this.subscribers.get(type) ?? [];
		list.push(cb);
		this.subscribers.set(type, list);
	}
	async emit(type, payload) {
		for (const cb of this.subscribers.get(type) ?? []) {
			await cb(payload);
		}
	}
}

function createFakeAction(id) {
	const obj = {
		id,
		feedbackCount: 0,
		isNeoInfobar: () => true,
		setFeedbackLayout: async () => {},
		setFeedback: async () => {
			obj.feedbackCount++;
		}
	};
	return obj;
}

// Lightweight manual fake clock for deterministic before/after benchmarking
class ManualClock {
	now = 0;
	nextId = 1;
	timers = new Map();
	wakeups = 0;

	install() {
		this.origSetInterval = globalThis.setInterval;
		this.origClearInterval = globalThis.clearInterval;
		globalThis.setInterval = (fn, delay) => {
			const id = this.nextId++;
			const ms = Math.max(1, Number(delay || 1));
			this.timers.set(id, { fn, ms, nextRun: this.now + ms });
			return id;
		};
		globalThis.clearInterval = (id) => {
			this.timers.delete(id);
		};
	}

	uninstall() {
		globalThis.setInterval = this.origSetInterval;
		globalThis.clearInterval = this.origClearInterval;
		this.timers.clear();
	}

	advance(ms) {
		const target = this.now + ms;
		while (true) {
			let earliestId = null;
			let earliestTime = Infinity;
			for (const [id, t] of this.timers.entries()) {
				if (t.nextRun <= target && t.nextRun < earliestTime) {
					earliestTime = t.nextRun;
					earliestId = id;
				}
			}
			if (earliestId === null) break;
			const timer = this.timers.get(earliestId);
			this.now = timer.nextRun;
			timer.nextRun += timer.ms;
			this.wakeups++;
			timer.fn();
		}
		this.now = target;
	}
}

const song = {
	title: "Short",
	artist: "Band",
	views: 100,
	songDuration: 210,
	elapsedSeconds: 0,
	isPaused: true,
	videoId: "bench-1",
	mediaType: MediaType.Audio,
	imageSrc: ""
};

// --- Baseline (before) theoretical / reference model ---
// Before:
// 1. 10 idle seconds (paused, short text): 100ms unconditional interval => 100 wakeups per action (200 across both).
// 2. 210s track (1s local tick + 1s onPositionChanged = 2 updates/sec, no deduplication):
//    NeoSongInfo: 210 * 2 = 420 setFeedback calls
//    NeoSongTime: 210 * 2 = 420 setFeedback calls
// 3. 3 smooth instances in updateAllInstances(): 3 renderDataUri() calls per action.

const baseline = {
	idleWakeups10sPerAction: 100,
	neoSongInfoFeedback210s: 420,
	neoSongTimeFeedback210s: 420,
	svgRendersPer3Instances: 3
};

// --- After (actual implementation) ---
const clock = new ManualClock();
clock.install();

const origGet = ApiClient.get;
const origRender = SvgScroller.prototype.renderDataUri;

let infoIdleWakeups = 0;
let timeIdleWakeups = 0;
let infoTrackFeedbacks = 0;
let timeTrackFeedbacks = 0;
let infoSvgRenders3 = 0;
let timeSvgRenders3 = 0;

try {
	// 1. 10 idle seconds (paused, short text)
	ApiClient.get = async () => ({ ...song, isPaused: true, elapsedSeconds: 0 });
	{
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws);
		const info = new NeoSongInfo(store);
		const a1 = createFakeAction("info-idle");
		await info.onWillAppear({ action: a1, payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } } });
		clock.wakeups = 0;
		clock.advance(10_000);
		infoIdleWakeups = clock.wakeups;
		info.onWillDisappear({ action: a1 });
	}
	{
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws);
		const time = new NeoSongTime(store);
		const a1 = createFakeAction("time-idle");
		await time.onWillAppear({ action: a1, payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } } });
		clock.wakeups = 0;
		clock.advance(10_000);
		timeIdleWakeups = clock.wakeups;
		time.onWillDisappear({ action: a1 });
	}

	// 2. 210-second playing track with overlapping 1s timer + onPositionChanged
	ApiClient.get = async () => ({ ...song, isPaused: false, elapsedSeconds: 0, songDuration: 210 });
	{
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws);
		const info = new NeoSongInfo(store);
		const time = new NeoSongTime(store);
		const infoAction = createFakeAction("info-210");
		const timeAction = createFakeAction("time-210");

		await info.onWillAppear({ action: infoAction, payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } } });
		await time.onWillAppear({ action: timeAction, payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } } });

		infoAction.feedbackCount = 0;
		timeAction.feedbackCount = 0;

		for (let sec = 1; sec <= 210; sec++) {
			clock.advance(1000);
			await Promise.resolve();
			await ws.emit(DataTypes.PositionChanged, { position: sec });
			await Promise.resolve();
		}

		infoTrackFeedbacks = infoAction.feedbackCount;
		timeTrackFeedbacks = timeAction.feedbackCount;

		info.onWillDisappear({ action: infoAction });
		time.onWillDisappear({ action: timeAction });
	}

	// 3. 3 smooth instances in updateAllInstances()
	let renderCount = 0;
	SvgScroller.prototype.renderDataUri = function () {
		renderCount++;
		return origRender.call(this);
	};
	ApiClient.get = async () => ({ ...song, isPaused: true, elapsedSeconds: 0 });
	{
		const wsInfo = new FakeWsClient();
		const storeInfo = new PlayerStateStore(wsInfo);
		const info = new NeoSongInfo(storeInfo);
		const entries = [1, 2, 3].map((i) => createFakeAction(`info-3-${i}`));
		for (const e of entries) {
			await info.onWillAppear({ action: e, payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } } });
		}
		renderCount = 0;
		await wsInfo.emit(DataTypes.VideoChanged, { song: { ...song, title: "Track B" }, position: 0 });
		infoSvgRenders3 = renderCount;
		for (const e of entries) info.onWillDisappear({ action: e });
	}
	{
		const wsTime = new FakeWsClient();
		const storeTime = new PlayerStateStore(wsTime);
		const time = new NeoSongTime(storeTime);
		const entries = [1, 2, 3].map((i) => createFakeAction(`time-3-${i}`));
		for (const e of entries) {
			await time.onWillAppear({ action: e, payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } } });
		}
		renderCount = 0;
		await wsTime.emit(DataTypes.VideoChanged, { song: { ...song, title: "Track B" }, position: 0 });
		timeSvgRenders3 = renderCount;
		for (const e of entries) time.onWillDisappear({ action: e });
	}
} finally {
	SvgScroller.prototype.renderDataUri = origRender;
	ApiClient.get = origGet;
	clock.uninstall();
}

const pctReduction = (before, after) => (((before - after) / before) * 100).toFixed(1) + "%";

console.log("=== Neo Actions Benchmark (Before vs After) ===");
console.log(
	`Idle timer wakeups (10s, paused, short text) - NeoSongInfo: ${baseline.idleWakeups10sPerAction} -> ${infoIdleWakeups} (-${pctReduction(baseline.idleWakeups10sPerAction, infoIdleWakeups)})`
);
console.log(
	`Idle timer wakeups (10s, paused, short text) - NeoSongTime: ${baseline.idleWakeups10sPerAction} -> ${timeIdleWakeups} (-${pctReduction(baseline.idleWakeups10sPerAction, timeIdleWakeups)})`
);
console.log(
	`Progress setFeedback calls (210s track, 1Hz timer + PositionChanged) - NeoSongInfo: ${baseline.neoSongInfoFeedback210s} -> ${infoTrackFeedbacks} (-${pctReduction(baseline.neoSongInfoFeedback210s, infoTrackFeedbacks)})`
);
console.log(
	`Time setFeedback calls (210s track, 1Hz timer + PositionChanged) - NeoSongTime: ${baseline.neoSongTimeFeedback210s} -> ${timeTrackFeedbacks} (-${pctReduction(baseline.neoSongTimeFeedback210s, timeTrackFeedbacks)})`
);
console.log(
	`SVG renderDataUri() calls (3 smooth instances, full update) - NeoSongInfo: ${baseline.svgRendersPer3Instances} -> ${infoSvgRenders3} (-${pctReduction(baseline.svgRendersPer3Instances, infoSvgRenders3)})`
);
console.log(
	`SVG renderDataUri() calls (3 smooth instances, full update) - NeoSongTime: ${baseline.svgRendersPer3Instances} -> ${timeSvgRenders3} (-${pctReduction(baseline.svgRendersPer3Instances, timeSvgRenders3)})`
);
