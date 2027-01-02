// Installs navigator.gpu and the WebGPU classes. A bare import: inlineRequires
// would defer one with bindings to its first use.
import "react-native-webgpu";

import { init } from "@retine/react-native";
import { Platform } from "react-native";

import config from "../../retine.json";

import {
  currentScreen,
  focusedRoutes,
  isTesting,
  mountedRoutes,
  navigationRef,
} from "./navigation";

// Release builds report to the project of retine.json, whose key is public: it
// can only add reports. CI, macOS and the web do not report. The variables are
// inlined by Babel when the app is bundled, see monitoring/README.md.
const enabled =
  !__DEV__ &&
  process.env.CI !== "true" &&
  (Platform.OS === "ios" || Platform.OS === "android") &&
  config.projectId !== "";

export const retine = enabled
  ? init({
      ...config,
      endpoint: process.env.RETINE_ENDPOINT || config.endpoint,
      app: { name: "example", version: process.env.RETINE_APP_VERSION },
      performance: true,
      screen: currentScreen,
    })
  : null;

/** What stops observing each device, with the route that requested it. */
const observed = new Set<{ route: string; stop: () => void }>();

const observeDevice = (device: GPUDevice, adapter: GPUAdapter) => {
  const route = focusedRoutes().pop();
  if (!retine || !route || isTesting()) {
    return;
  }
  const stop = retine.observe(device, { adapter, name: currentScreen() });
  observed.add({ route: route.key, stop });
};

// Rétine keeps the devices it observes alive: let go of those of the screens
// that are gone, or they would never be garbage collected.
const releaseDevices = () => {
  const mounted = mountedRoutes();
  observed.forEach((entry) => {
    if (!mounted.has(entry.route)) {
      entry.stop();
      observed.delete(entry);
    }
  });
};

/**
 * Each example requests its own device, some of them through a library
 * (Three.js, TypeGPU, TensorFlow.js): observe them where they all come from.
 * The app gets the promise of the original method, untouched.
 */
const observeDevices = () => {
  const { requestAdapter } = GPU.prototype;
  GPU.prototype.requestAdapter = function (this: GPU, options) {
    const request = requestAdapter.call(this, options);
    request.then(
      (adapter) => retine?.reportAdapter(adapter, options),
      (error) => retine?.reportAdapterError(error, options),
    );
    return request;
  };
  const { requestDevice } = GPUAdapter.prototype;
  GPUAdapter.prototype.requestDevice = function (this: GPUAdapter, descriptor) {
    const request = requestDevice.call(this, descriptor);
    request.then(
      (device) => observeDevice(device, this),
      (error) => {
        if (!isTesting()) {
          retine?.captureError(error, { source: currentScreen() });
        }
      },
    );
    return request;
  };
  navigationRef.addListener("state", releaseDevices);
};

export const startMonitoring = () => {
  if (!retine) {
    return;
  }
  observeDevices();
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    retine.captureError(error);
    retine.flush();
    previous(error, isFatal);
  });
};
