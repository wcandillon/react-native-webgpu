# Monitoring the examples

Release builds of the example app report to a [Rétine](https://retine.dev)
project: the GPU and driver of the device, the errors and losses of the GPU
devices, uncaught JavaScript errors, the time to the first frame of each canvas,
the time between its frames, and what `canvasRef.current.getStats()` counted.
Devices and canvases are reported under the name of their screen.

Debug builds, CI, macOS and the web version report nothing, and neither do the
Tests and Diagnostics screens, which make the GPU fail on purpose. To turn it off
in a release build, bundle with `CI=true` (which opens the app on its tests) or
make `enabled` false in `src/monitoring/retine.ts`.

The project is the one of `retine.json`; without a `projectId` nothing is
reported. Its key is public: it can only add reports, not read them. To replace
it, run `retine projects rotate-key` and commit the new one; the builds made with
the old key then stop reporting.

```sh
export RETINE_APP_VERSION=$(git describe --tags)   # to compare releases
npx react-native bundle --entry-file index.js --platform android --dev false \
  --reset-cache --bundle-output dist/main.android.jsbundle --assets-dest dist/res
(cd android && ./gradlew assembleRelease)
```

`--reset-cache` matters: Babel inlines these variables, and Metro's cache does
not know it. `RETINE_ENDPOINT` replaces the endpoint of `retine.json`.

`metro.config.js` gives the examples the `Canvas` of `src/monitoring`, which wraps
the one of React Native WebGPU. The devices are observed where the examples and
their libraries request them, see `src/monitoring/retine.ts`.
