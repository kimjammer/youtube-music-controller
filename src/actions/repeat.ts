import {action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {PlayerStateChangeEvent, PlayerStateStore} from "../common/player-state-store";
import {findInstance, findInstanceIndex} from "../common/utils";

/**
 * Repeat Song
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.repeat" })
export class Repeat extends SingletonAction<RepeatSettings> {
	private instances: Instance[] = [];

	constructor(private readonly store: PlayerStateStore) {
		super();
		this.store.subscribe(this.onStateChange.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<RepeatSettings>): Promise<void> {
		//Add current instance to list
		let instance: Instance = {
			ev: ev,
		};
		this.instances.push(instance);
		this.store.registerVisibleInstance(ev.action.id, ["repeat"]);

		const state = this.store.getState();
		if (state.repeat !== null) {
			await this.updateImage(state.repeat);
			return;
		}

		try {
			const repeatMode = await this.store.ensureRepeatState();
			if (repeatMode) {
				await this.updateImage(repeatMode);
			}
		} catch {
			// Ignore transient fetch failures on appear
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<RepeatSettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);

		let instance = findInstance(this.instances, ev) as Instance;
		let instanceIndex = findInstanceIndex(this.instances, ev);

		if (instance && instanceIndex != null && instanceIndex >= 0) {
			this.instances.splice(instanceIndex, 1);
			return;
		}

		this.instances = this.instances.filter((item) => item.ev.action.id !== ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<RepeatSettings>): Promise<void> {
		try {
			await ApiClient.post(Endpoints.Repeat, { "iteration": 1});
		} catch (error) {
			await ev.action.showAlert();
		}
	}

	private async onStateChange(event: PlayerStateChangeEvent): Promise<void> {
		if (event.reason === "player-info" || event.reason === "repeat-changed") {
			if (event.state.repeat !== null) {
				await this.updateImage(event.state.repeat);
			}
		}
	}

	private async updateImage(mode: string) {
		for (let instance of this.instances) {
			if (!instance.ev.action.isKey()) continue;
			if (mode === "NONE") {
				await instance.ev.action.setImage("imgs/actions/repeat/repeat-off");
			} else if (mode === "ONE") {
				await instance.ev.action.setImage("imgs/actions/repeat/repeat-one");
			} else {
				await instance.ev.action.setImage("imgs/actions/repeat/repeat");
			}
		}
	}
}

/**
 * Settings for {@link Repeat}.
 */
type RepeatSettings = {
};

type Instance = {
	ev: WillAppearEvent<RepeatSettings>;
}