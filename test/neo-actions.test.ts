import test from "node:test";
import assert from "node:assert/strict";
import { NeoSongInfo, NeoSongInfoSettings } from "../src/actions/neo-song-info";
import { NeoSongTime, NeoSongTimeSettings } from "../src/actions/neo-song-time";
import { ApiClient } from "../src/common/api-client";
import { DataTypes, MediaType, SongInfo } from "../src/common/api-types";
import { PlayerStateStore } from "../src/common/player-state-store";
import { SvgScroller } from "../src/common/svg-scroller";

type Subscriber = (data: any) => void | Promise<void>;

class FakeWsClient {
	private subscribers = new Map<DataTypes, Subscriber[]>();

	subscribe(dataType: DataTypes, callback: Subscriber): void {
		const list = this.subscribers.get(dataType) ?? [];
		list.push(callback);
		this.subscribers.set(dataType, list);
	}

	async emit(dataType: DataTypes, payload: any): Promise<void> {
		const list = this.subscribers.get(dataType) ?? [];
		for (const cb of list) {
			await cb(payload);
		}
	}
}

interface MockNeoAction<TSettings> {
	id: string;
	isNeoInfobar: () => boolean;
	setFeedbackLayout: (layout: string) => Promise<void>;
	setFeedback: (payload: Record<string, any>) => Promise<void>;
	layouts: string[];
	feedbacks: Array<Record<string, any>>;
}

function createMockAction<TSettings>(id: string): MockNeoAction<TSettings> {
	const layouts: string[] = [];
	const feedbacks: Array<Record<string, any>> = [];
	return {
		id,
		isNeoInfobar: () => true,
		setFeedbackLayout: async (layout: string) => {
			layouts.push(layout);
		},
		setFeedback: async (payload: Record<string, any>) => {
			feedbacks.push(payload);
		},
		layouts,
		feedbacks
	};
}

function makeSong(overrides: Partial<SongInfo> = {}): SongInfo {
	return {
		title: "Short",
		artist: "Band",
		views: 100,
		songDuration: 210,
		elapsedSeconds: 0,
		isPaused: true,
		videoId: "vid-1",
		mediaType: MediaType.Audio,
		imageSrc: "",
		...overrides
	};
}

interface IntervalTracker {
	scheduledDelays: number[];
	wakeups: number;
	activeIntervals: Set<unknown>;
	restore: () => void;
}

function installIntervalTracker(): IntervalTracker {
	const origSetInterval = globalThis.setInterval;
	const origClearInterval = globalThis.clearInterval;
	const tracker: IntervalTracker = {
		scheduledDelays: [],
		wakeups: 0,
		activeIntervals: new Set<unknown>(),
		restore: () => {
			globalThis.setInterval = origSetInterval;
			globalThis.clearInterval = origClearInterval;
		}
	};

	globalThis.setInterval = ((fn: (...args: any[]) => void, delay?: number, ...args: any[]) => {
		tracker.scheduledDelays.push(Number(delay ?? 0));
		const wrapped = (...cbArgs: any[]) => {
			tracker.wakeups++;
			return fn(...cbArgs);
		};
		const handle = origSetInterval(wrapped, delay, ...args);
		tracker.activeIntervals.add(handle);
		return handle;
	}) as typeof setInterval;

	globalThis.clearInterval = ((handle?: ReturnType<typeof setInterval>) => {
		tracker.activeIntervals.delete(handle);
		return origClearInterval(handle);
	}) as typeof clearInterval;

	return tracker;
}

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		await Promise.resolve();
	}
}

test("NeoSongInfo: zero timer wakeups while paused with short static text", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const tracker = installIntervalTracker();
	const origGet = ApiClient.get;
	ApiClient.get = async () => makeSong({ title: "Short", artist: "Band", isPaused: true, songDuration: 210, elapsedSeconds: 10 });

	try {
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const action = new NeoSongInfo(store);
		const entry = createMockAction<NeoSongInfoSettings>("info-1");

		await action.onWillAppear({
			action: entry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);

		assert.equal(tracker.activeIntervals.size, 0, "No timer should remain active when paused with short text");

		const feedbackCountBefore = entry.feedbacks.length;
		t.mock.timers.tick(10_000);
		await flushMicrotasks();

		assert.equal(tracker.wakeups, 0, "Expected zero timer wakeups over 10 idle seconds");
		assert.equal(entry.feedbacks.length, feedbackCountBefore, "No idle feedback should be sent");

		action.onWillDisappear({ action: entry } as any);
	} finally {
		ApiClient.get = origGet;
		tracker.restore();
	}
});

test("NeoSongTime: zero timer wakeups while paused with short static text", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const tracker = installIntervalTracker();
	const origGet = ApiClient.get;
	ApiClient.get = async () => makeSong({ title: "Short", artist: "Band", isPaused: true, songDuration: 210, elapsedSeconds: 10 });

	try {
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const action = new NeoSongTime(store);
		const entry = createMockAction<NeoSongTimeSettings>("time-1");

		await action.onWillAppear({
			action: entry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);

		assert.equal(tracker.activeIntervals.size, 0, "No timer should remain active when paused with short text");

		const feedbackCountBefore = entry.feedbacks.length;
		t.mock.timers.tick(10_000);
		await flushMicrotasks();

		assert.equal(tracker.wakeups, 0, "Expected zero timer wakeups over 10 idle seconds");
		assert.equal(entry.feedbacks.length, feedbackCountBefore, "No idle feedback should be sent");

		action.onWillDisappear({ action: entry } as any);
	} finally {
		ApiClient.get = origGet;
		tracker.restore();
	}
});

test("NeoSongInfo & NeoSongTime: 1000ms cadence while playing static text, stops at song end, resumes on seek", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const tracker = installIntervalTracker();
	const origGet = ApiClient.get;
	ApiClient.get = async () => makeSong({ title: "Short", artist: "Band", isPaused: false, songDuration: 5, elapsedSeconds: 2 });

	try {
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const info = new NeoSongInfo(store);
		const time = new NeoSongTime(store);
		const infoEntry = createMockAction<NeoSongInfoSettings>("info-play");
		const timeEntry = createMockAction<NeoSongTimeSettings>("time-play");

		await info.onWillAppear({
			action: infoEntry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);
		await time.onWillAppear({
			action: timeEntry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);

		assert.deepEqual(tracker.scheduledDelays, [1000, 1000], "Both actions should schedule 1000ms timers");
		assert.equal(tracker.activeIntervals.size, 2);

		// Advance 3 seconds: position goes 2 -> 3 -> 4 -> 5 (reaches songDuration, timers stop)
		t.mock.timers.tick(3000);
		await flushMicrotasks();
		assert.equal(tracker.wakeups, 6, "3 ticks each for 2 actions");
		assert.equal(tracker.activeIntervals.size, 0, "Timers must stop once position >= songDuration");

		// Advance another 5 seconds: zero additional wakeups
		t.mock.timers.tick(5000);
		await flushMicrotasks();
		assert.equal(tracker.wakeups, 6, "No further wakeups after song reaches end");

		// Seek back to position 1: timers should resume at 1000ms
		await ws.emit(DataTypes.PositionChanged, { position: 1 });
		assert.equal(tracker.activeIntervals.size, 2, "Timers should resume after seeking back below songDuration");
		t.mock.timers.tick(1000);
		await flushMicrotasks();
		assert.equal(tracker.wakeups, 8);

		info.onWillDisappear({ action: infoEntry } as any);
		time.onWillDisappear({ action: timeEntry } as any);
		assert.equal(tracker.activeIntervals.size, 0);
	} finally {
		ApiClient.get = origGet;
		tracker.restore();
	}
});

test("NeoSongInfo: 100ms cadence when scrolling is active and downgrades when scrolling entry disappears", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const tracker = installIntervalTracker();
	const origGet = ApiClient.get;
	// Title is 20 chars: fits in MarqueeScroller(22) (needsScroll = false), overflows SvgScroller(170)? Let's use a 30-char title for both, or test smooth vs marquee
	// Actually "A Very Long Song Title For Scroll" is 33 chars (overflows both smooth and marquee).
	// Wait: test smooth entry + marquee entry with a title that overflows only one, OR disappear the scrolling entry.
	// Title length 21: "123456789012345678901" -> MarqueeScroller(22) needsScroll() is false, while wide chars "WWWWWWWWWWWWWWWWWWWWW" (21 W's) > 170px in SvgScroller!
	const wideShortChars = "WWWWWWWWWWWWWWWWWWWWW"; // 21 chars <= 22, width ~250px > 170px
	ApiClient.get = async () => makeSong({ title: wideShortChars, artist: "Band", isPaused: true, songDuration: 200, elapsedSeconds: 0 });

	try {
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const info = new NeoSongInfo(store);
		const smoothEntry = createMockAction<NeoSongInfoSettings>("smooth-1");
		const marqueeEntry = createMockAction<NeoSongInfoSettings>("marquee-1");

		await info.onWillAppear({
			action: smoothEntry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);

		assert.equal(tracker.scheduledDelays.at(-1), 100, "Smooth entry needing scroll should run at 100ms");
		assert.equal(tracker.activeIntervals.size, 1);

		await info.onWillAppear({
			action: marqueeEntry,
			payload: { settings: { scrollerType: "marquee", scrollSpeed: 5 } }
		} as any);

		// Removing smooth entry leaves only marquee entry (which doesn't need scrolling) while paused -> timer stops
		info.onWillDisappear({ action: smoothEntry } as any);
		assert.equal(tracker.activeIntervals.size, 0, "Timer should stop when remaining marquee entry needs no scroll and is paused");

		// Switching marquee entry to smooth via onDidReceiveSettings restarts 100ms timer and sends full feedback
		const beforeCount = marqueeEntry.feedbacks.length;
		await info.onDidReceiveSettings({
			action: marqueeEntry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);
		assert.equal(tracker.scheduledDelays.at(-1), 100);
		assert.equal(tracker.activeIntervals.size, 1);
		assert.equal(marqueeEntry.feedbacks.length, beforeCount + 1, "onDidReceiveSettings must always send full feedback");
		assert.ok("text_canvas" in marqueeEntry.feedbacks.at(-1)!, "Full feedback must include text_canvas for smooth layout");

		info.onWillDisappear({ action: marqueeEntry } as any);
		assert.equal(tracker.activeIntervals.size, 0);
	} finally {
		ApiClient.get = origGet;
		tracker.restore();
	}
});

test("NeoSongInfo & NeoSongTime: deduplicates setFeedback across overlapping timer ticks and onPositionChanged", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const origGet = ApiClient.get;
	ApiClient.get = async () => makeSong({ title: "Short", artist: "Band", isPaused: false, songDuration: 210, elapsedSeconds: 0 });

	try {
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const info = new NeoSongInfo(store);
		const time = new NeoSongTime(store);
		const infoEntry = createMockAction<NeoSongInfoSettings>("info-dedupe");
		const timeEntry = createMockAction<NeoSongTimeSettings>("time-dedupe");

		await info.onWillAppear({
			action: infoEntry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);
		await time.onWillAppear({
			action: timeEntry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);

		// Reset feedback lists after initial appear
		infoEntry.feedbacks.length = 0;
		timeEntry.feedbacks.length = 0;

		// Simulate 10 seconds where both the 1s timer ticks AND onPositionChanged fires with the same second
		for (let sec = 1; sec <= 10; sec++) {
			t.mock.timers.tick(1000);
			await flushMicrotasks();
			await ws.emit(DataTypes.PositionChanged, { position: sec });
			await flushMicrotasks();
		}

		// For NeoSongTime: 10 distinct seconds (0:01..0:10) -> exactly 10 feedback calls instead of 20
		assert.equal(timeEntry.feedbacks.length, 10, "NeoSongTime should deduplicate overlapping timer and onPositionChanged updates");
		assert.equal(timeEntry.feedbacks.at(-1)?.time?.value, "0:10 / 3:30");

		// For NeoSongInfo: progress values over 1..10 of 210s are round(sec/210*100):
		// sec 1->0 (same as initial 0!), 2->1, 3->1, 4->2, 5->2, 6->3, 7->3, 8->4, 9->4, 10->5 => 5 unique changes!
		assert.equal(infoEntry.feedbacks.length, 5, "NeoSongInfo should only emit setFeedback when rounded progress changes");
		assert.deepEqual(
			infoEntry.feedbacks.map((f) => f.progress.value),
			[1, 2, 3, 4, 5]
		);

		// Second instance appearing must still receive full feedback without suppression
		const infoEntry2 = createMockAction<NeoSongInfoSettings>("info-dedupe-2");
		await info.onWillAppear({
			action: infoEntry2,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);
		assert.equal(infoEntry2.feedbacks.length, 1, "Newly appearing instance must receive full feedback");
		assert.ok("artwork" in infoEntry2.feedbacks[0] && "text_canvas" in infoEntry2.feedbacks[0]);

		info.onWillDisappear({ action: infoEntry } as any);
		info.onWillDisappear({ action: infoEntry2 } as any);
		time.onWillDisappear({ action: timeEntry } as any);
	} finally {
		ApiClient.get = origGet;
	}
});

test("NeoSongInfo & NeoSongTime: updateAllInstances calls renderDataUri once across 3 smooth instances", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const origGet = ApiClient.get;
	const origRender = SvgScroller.prototype.renderDataUri;
	let renderCalls = 0;

	SvgScroller.prototype.renderDataUri = function () {
		renderCalls++;
		return origRender.call(this);
	};
	ApiClient.get = async () => makeSong({ title: "Short", artist: "Band", isPaused: true, songDuration: 180, elapsedSeconds: 30 });

	try {
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const info = new NeoSongInfo(store);
		const time = new NeoSongTime(store);

		const infoEntries = [1, 2, 3].map((i) => createMockAction<NeoSongInfoSettings>(`info-svg-${i}`));
		const timeEntries = [1, 2, 3].map((i) => createMockAction<NeoSongTimeSettings>(`time-svg-${i}`));

		for (const e of infoEntries) {
			await info.onWillAppear({
				action: e,
				payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
			} as any);
		}
		for (const e of timeEntries) {
			await time.onWillAppear({
				action: e,
				payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
			} as any);
		}

		// Now trigger a full batch update via VideoChanged on both actions
		renderCalls = 0;
		await ws.emit(DataTypes.VideoChanged, {
			song: makeSong({ title: "New Track", artist: "New Artist", isPaused: true, songDuration: 200 }),
			position: 0
		});

		// 1 render for NeoSongInfo (3 instances) + 1 render for NeoSongTime (3 instances) = 2 total
		assert.equal(renderCalls, 2, "Expected 1 renderDataUri() per action across 3 smooth instances (2 total)");

		// Verify all 3 instances in each action received identical text_canvas data URI
		const infoUris = infoEntries.map((e) => e.feedbacks.at(-1)?.text_canvas);
		assert.equal(infoUris[0], infoUris[1]);
		assert.equal(infoUris[1], infoUris[2]);
		assert.ok(infoUris[0]?.startsWith("data:image/svg+xml;base64,"));

		const timeUris = timeEntries.map((e) => e.feedbacks.at(-1)?.text_canvas);
		assert.equal(timeUris[0], timeUris[1]);
		assert.equal(timeUris[1], timeUris[2]);
		assert.ok(timeUris[0]?.startsWith("data:image/svg+xml;base64,"));

		for (const e of infoEntries) info.onWillDisappear({ action: e } as any);
		for (const e of timeEntries) time.onWillDisappear({ action: e } as any);
	} finally {
		SvgScroller.prototype.renderDataUri = origRender;
		ApiClient.get = origGet;
	}
});

test("NeoSongTime: onPlayerStateChanged updates state/time, syncs timer, and deduplicates subsequent same-second position", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const tracker = installIntervalTracker();
	const origGet = ApiClient.get;
	ApiClient.get = async () => makeSong({ title: "Short", artist: "Band", isPaused: true, songDuration: 120, elapsedSeconds: 30 });

	try {
		const ws = new FakeWsClient();
		const store = new PlayerStateStore(ws as any);
		const time = new NeoSongTime(store);
		const entry = createMockAction<NeoSongTimeSettings>("time-state");

		await time.onWillAppear({
			action: entry,
			payload: { settings: { scrollerType: "smooth", scrollSpeed: 5 } }
		} as any);
		assert.equal(tracker.activeIntervals.size, 0, "Paused with short text starts no timer");

		entry.feedbacks.length = 0;

		// Resume playback at 30s -> starts 1000ms timer and sends state + time
		await ws.emit(DataTypes.PlayerStateChanged, { isPlaying: true, position: 30 });
		assert.equal(tracker.activeIntervals.size, 1);
		assert.equal(tracker.scheduledDelays.at(-1), 1000);
		assert.equal(entry.feedbacks.length, 1);
		assert.equal(entry.feedbacks[0].state.value, "PLAYING");
		assert.equal(entry.feedbacks[0].time.value, "0:30 / 2:00");

		// Redundant PositionChanged at 30s should be deduplicated
		await ws.emit(DataTypes.PositionChanged, { position: 30 });
		assert.equal(entry.feedbacks.length, 1, "Same-second PositionChanged after state update should be skipped");

		// Pause playback -> stops timer and sends PAUSED state
		await ws.emit(DataTypes.PlayerStateChanged, { isPlaying: false, position: 30 });
		assert.equal(tracker.activeIntervals.size, 0, "Pausing with static text stops timer");
		assert.equal(entry.feedbacks.length, 2);
		assert.equal(entry.feedbacks[1].state.value, "PAUSED");

		// Switching scrollerType in onDidReceiveSettings always sends full feedback
		await time.onDidReceiveSettings({
			action: entry,
			payload: { settings: { scrollerType: "marquee", scrollSpeed: 5 } }
		} as any);
		assert.equal(entry.feedbacks.length, 3);
		assert.equal(entry.feedbacks[2].title, "Short");
		assert.equal(entry.feedbacks[2].time.value, "0:30 / 2:00");

		time.onWillDisappear({ action: entry } as any);
	} finally {
		ApiClient.get = origGet;
		tracker.restore();
	}
});
