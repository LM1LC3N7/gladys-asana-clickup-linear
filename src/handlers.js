// -----------------------------------------------------------------------------
// The SDK handlers, wired to the app. Shared by index.js and the tests, so the
// tests run the exact wiring of the container.
// -----------------------------------------------------------------------------

import { ACTIONS, SCENE_ACTION } from './constants.js';

export function registerHandlers(gladys, app, logger) {
  const quiet = (what) => (err) => logger?.error(`${what} failed (${err?.name ?? 'Error'})`);

  // --- Discovery and device lifecycle: never a reading ----------------------------
  gladys.onScanRequest(async () => app.scan());
  gladys.onDeviceCreated(async () => app.deviceCreated());
  // An update (renamed, room changed...) makes the SDK forget the values: sent again.
  gladys.onDeviceUpdated(async () => app.deviceCreated());

  // --- Scene action, button, configuration ------------------------------------------
  gladys.onSceneAction(SCENE_ACTION, (fields) => app.sceneCreate(fields));
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());
  gladys.onConfigUpdated((config) => app.configUpdated(config));

  // --- Connection lifecycle ---------------------------------------------------------
  // A disconnection stops nothing: a reading or a creation in flight finishes
  // and is counted; a reconnection never reads sooner than the interval.
  gladys.on('connected', () => {
    app.connected().catch(quiet('Start'));
  });
}
