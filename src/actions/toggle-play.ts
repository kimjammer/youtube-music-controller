import {action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {PlayerStateChangeEvent, PlayerStateStore} from "../common/player-state-store";
import {findInstanceIndex} from "../common/utils";


/**
 * Toggle between playing/pausing the current song
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.toggle-play" })
export class TogglePlay extends SingletonAction<TogglePlaySettings> {
	private instances: Instance[] = [];

	constructor(private readonly store: PlayerStateStore) {
		super();
		this.store.subscribe(this.onStateChange.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<TogglePlaySettings>): Promise<void> {
		// Add or replace current instance in list (deduplicated by action ID)
		let instance: Instance = {
			ev: ev,
		};
		const existingIndex = findInstanceIndex(this.instances, ev);
		if (existingIndex != null && existingIndex >= 0) {
			this.instances[existingIndex] = instance;
		} else {
			this.instances.push(instance);
		}
		this.store.registerVisibleInstance(ev.action.id, ["playback", "settings"]);

		const state = this.store.getState();
		if (this.instances.includes(instance) && ev.action.isKey()) {
			if (!state.settings.auth_ok) {
				await ev.action.setTitle("Please\nAuthorize");
			} else {
				await ev.action.setTitle("");
			}
		}

		if (!this.instances.includes(instance)) return;

		if (state.isPlaying !== null) {
			await this.updateImage(state.isPlaying);
			return;
		}

		try {
			const songInfo = await this.store.ensureSongState();
			if (!this.instances.includes(instance)) return;
			if (songInfo) {
				await this.updateImage(!songInfo.isPaused);
			}
		} catch {
			// Ignore transient fetch failures on appear
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<TogglePlaySettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);
		const instanceIndex = findInstanceIndex(this.instances, ev);
		if (instanceIndex == null || instanceIndex < 0) return;

		this.instances.splice(instanceIndex, 1);
	}

	override async onKeyDown(ev: KeyDownEvent<TogglePlaySettings>): Promise<void> {
		try {
			await ApiClient.post(Endpoints.TogglePlay);
		} catch (error) {
			await ev.action.showAlert();

		}
	}

	private async onStateChange(event: PlayerStateChangeEvent): Promise<void> {
		if (event.reason === "settings") {
			for (let instance of [...this.instances]) {
				if (!this.instances.includes(instance)) continue;
				if (!instance.ev.action.isKey()) continue;
				if (!event.state.settings.auth_ok) {
					await instance.ev.action.setTitle("Please\nAuthorize");
				} else {
					await instance.ev.action.setTitle("");
				}
			}
			return;
		}

		if (
			event.reason === "player-info" ||
			event.reason === "player-state-changed" ||
			event.reason === "video-changed"
		) {
			if (event.state.isPlaying !== null) {
				await this.updateImage(event.state.isPlaying);
			}
		}
	}

	private async updateImage(isPlaying: boolean) {
		for (let instance of [...this.instances]) {
			if (!this.instances.includes(instance)) continue;
			if (!instance.ev.action.isKey()) continue;
			if (isPlaying) {
				await instance.ev.action.setImage("imgs/actions/toggle-play/pause");
			} else {
				await instance.ev.action.setImage("imgs/actions/toggle-play/play");
			}
		}
	}
}

/**
 * Settings for {@link TogglePlay}.
 */
type TogglePlaySettings = {
};

type Instance = {
	ev: WillAppearEvent<TogglePlaySettings>;
}