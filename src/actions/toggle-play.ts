import {action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {PlayerStateChangeEvent, PlayerStateStore} from "../common/player-state-store";
import {findInstance, findInstanceIndex} from "../common/utils";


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
		//Add current instance to list
		let instance: Instance = {
			ev: ev,
		};
		this.instances.push(instance);
		this.store.registerVisibleInstance(ev.action.id, ["playback", "settings"]);

		const state = this.store.getState();
		if (ev.action.isKey()) {
			if (!state.settings.auth_ok) {
				await ev.action.setTitle("Please\nAuthorize");
			} else {
				await ev.action.setTitle("");
			}
		}

		if (state.isPlaying !== null) {
			await this.updateImage(state.isPlaying);
			return;
		}

		try {
			const songInfo = await this.store.ensureSongState();
			if (songInfo) {
				await this.updateImage(!songInfo.isPaused);
			}
		} catch {
			// Ignore transient fetch failures on appear
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<TogglePlaySettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);

		let instance = findInstance(this.instances, ev) as Instance;
		let instanceIndex = findInstanceIndex(this.instances, ev);

		if (instance && instanceIndex != null && instanceIndex >= 0) {
			this.instances.splice(instanceIndex, 1);
			return;
		}

		this.instances = this.instances.filter((item) => item.ev.action.id !== ev.action.id);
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
			for (let instance of this.instances) {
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
		for (let instance of this.instances) {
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