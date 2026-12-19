import {DidReceiveSettingsEvent, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";

interface Instance {
	ev: WillAppearEvent<any>;
}

export function findInstance(instances: Instance[], ev: WillAppearEvent<any> | WillDisappearEvent<any> | DidReceiveSettingsEvent<any>) {
	const actionId = ev.action?.id;
	if (actionId) {
		return instances.find((instance) => instance.ev.action?.id === actionId);
	}

	// Fallback when action.id is absent: match non-multi-action keys by coordinates
	if (ev.payload?.isInMultiAction || !ev.payload?.coordinates) return;

	// Find coordinates
	let col = ev.payload.coordinates.column;
	let row = ev.payload.coordinates.row;

	// Find instance
	return instances.find((instance) => {
		return !instance.ev.payload?.isInMultiAction &&
			instance.ev.payload?.coordinates?.column === col &&
			instance.ev.payload?.coordinates?.row === row;
	});
}

export function findInstanceIndex(instances: Instance[], ev: WillAppearEvent<any> | WillDisappearEvent<any> | DidReceiveSettingsEvent<any>) {
	const actionId = ev.action?.id;
	if (actionId) {
		return instances.findIndex((instance) => instance.ev.action?.id === actionId);
	}

	// Fallback when action.id is absent: match non-multi-action keys by coordinates
	if (ev.payload?.isInMultiAction || !ev.payload?.coordinates) return;

	// Find coordinates
	let col = ev.payload.coordinates.column;
	let row = ev.payload.coordinates.row;

	// Find instance
	return instances.findIndex((instance) => {
		return !instance.ev.payload?.isInMultiAction &&
			instance.ev.payload?.coordinates?.column === col &&
			instance.ev.payload?.coordinates?.row === row;
	});
}