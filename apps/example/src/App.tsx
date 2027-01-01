import "./resolveAssetSourcePolyfill";

import type { LinkingOptions } from "@react-navigation/native";
import { NavigationContainer } from "@react-navigation/native";
import { createStackNavigator } from "@react-navigation/stack";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import type { Routes } from "./Route";
import { Home } from "./Home";
import { Tests } from "./Tests";
import { useAssets } from "./components/useAssets";
import { navigationRef } from "./monitoring/navigation";
import { startMonitoring } from "./monitoring/retine";
import {
  Cube,
  TexturedCube,
  FractalCube,
  InstancedCube,
  Cubemap,
} from "./Cube";
import { HelloTriangle, HelloTriangleMSAA } from "./Triangle";
import { ImageBlur } from "./ImageBlur";
import { ImageBitmapOptionsDemo } from "./ImageBitmapOptions";
import { RenderBundles } from "./RenderBundles";
import { ABuffer } from "./ABuffer";
import { OcclusionQuery } from "./OcclusionQuery";
import { ComputeBoids } from "./ComputeBoids";
// TODO: Restore MNIST when Skia supports SDK-based Dawn preparation.
// import { MNISTInference } from "./MNISTInference";
import { Wireframe } from "./Wireframe";
import { Resize } from "./Resize";
import { Particules } from "./Particles";
import { Lotus } from "./Lotus";
import { DeferedRendering, ShadowMapping } from "./ShadowMapping";
import { SamplerParameters } from "./Sampler";
import { ReversedZ } from "./ReversedZ";
import { ThreeJS } from "./ThreeJS";
import { GradientTiles } from "./GradientTiles";
import { CanvasAPI } from "./CanvasAPI";
import { Tensorflow } from "./Tensorflow";
import { ComputeToys } from "./ComputeToys";
import { Reanimated } from "./Reanimated";
import { FramePacing } from "./FramePacing/FramePacing";
import { AsyncStarvation } from "./Diagnostics/AsyncStarvation";
import { DeviceLostHang } from "./Diagnostics/DeviceLostHang";
import { DiagnosticsList } from "./Diagnostics/DiagnosticsList";
import { WorkletRequestAdapter } from "./Diagnostics/WorkletRequestAdapter";
import { ReloadLifecycle } from "./Diagnostics/ReloadLifecycle";
import { ContextEdgeCases } from "./Diagnostics/ContextEdgeCases";
import { ViewFormatsUseAfterFree } from "./Diagnostics/ViewFormatsUseAfterFree";
import { RenderAfterUnmount } from "./Diagnostics/RenderAfterUnmount";
import { BackgroundDetach } from "./Diagnostics/BackgroundDetach";
import { SurfaceChurn } from "./Diagnostics/SurfaceChurn";
import { TransparencyMode } from "./Diagnostics/TransparencyMode";
import { SurfaceViewOverlay } from "./Diagnostics/SurfaceViewOverlay";
import { DeviceDestroyBeforeDetach } from "./Diagnostics/DeviceDestroyBeforeDetach";
import { StorageBufferVertices } from "./StorageBufferVertices";
import { SharedTextureMemory } from "./SharedTextureMemory";
import { ImportExternalTexture } from "./ImportExternalTexture";
import { VisionCamera } from "./VisionCamera";
import { SixteenBitTextures } from "./SixteenBitTextures";
import { ViewSnapshot } from "./ViewSnapshot";
import { NativeBufferView } from "./NativeBufferView";
// TODO: Restore this demo when Skia supports SDK-based Dawn preparation.
// import { IconBenchmark } from "./IconBenchmark";

// The two lines below are needed by three.js
import "fast-text-encoding";
window.parent = window;
const CI = process.env.CI === "true";

startMonitoring();

const Stack = createStackNavigator<Routes>();

// Deep links, one path per screen.
const linking: LinkingOptions<Routes> = {
  config: {
    screens: {
      Home: "",
      HelloTriangle: "hello-triangle",
      HelloTriangleMSAA: "hello-triangle-msaa",
      ImageBlur: "image-blur",
      ImageBitmapOptions: "image-bitmap-options",
      ComputeToys: "compute-toys",
      ThreeJS: "three-js",
      Tensorflow: "tensorflow",
      CanvasAPI: "canvas-api",
      Cube: "cube",
      InstancedCube: "instanced-cube",
      TexturedCube: "textured-cube",
      FractalCube: "fractal-cube",
      Cubemap: "cubemap",
      SamplerParameters: "sampler-parameters",
      RenderBundles: "render-bundles",
      ReversedZ: "reversed-z",
      ABuffer: "a-buffer",
      OcclusionQuery: "occlusion-query",
      // MNISTInference: "mnist-inference",
      ComputeBoids: "compute-boids",
      ShadowMapping: "shadow-mapping",
      DeferedRendering: "deferred-rendering",
      Wireframe: "wireframe",
      Particles: "particles",
      Lotus: "lotus",
      Resize: "resize",
      Tests: "tests",
      GradientTiles: "gradient-tiles",
      Reanimated: "reanimated",
      FramePacing: "frame-pacing",
      Diagnostics: "diagnostics",
      AsyncStarvation: "diagnostics/async-starvation",
      DeviceLostHang: "diagnostics/device-lost-hang",
      WorkletRequestAdapter: "diagnostics/worklet-request-adapter",
      ReloadLifecycle: "diagnostics/reload-lifecycle",
      ContextEdgeCases: "diagnostics/context-edge-cases",
      ViewFormatsUseAfterFree: "diagnostics/view-formats-use-after-free",
      RenderAfterUnmount: "diagnostics/render-after-unmount",
      BackgroundDetach: "diagnostics/background-detach",
      SurfaceChurn: "diagnostics/surface-churn",
      TransparencyMode: "diagnostics/transparency-mode",
      SurfaceViewOverlay: "diagnostics/surface-view-overlay",
      DeviceDestroyBeforeDetach: "diagnostics/device-destroy-before-detach",
      StorageBufferVertices: "storage-buffer-vertices",
      SharedTextureMemory: "shared-texture-memory",
      ImportExternalTexture: "import-external-texture",
      VisionCamera: "vision-camera",
      SixteenBitTextures: "sixteen-bit-textures",
      ViewSnapshot: "view-snapshot",
      NativeBufferView: "native-buffer-view",
      // IconBenchmark: "icon-benchmark",
    },
  },
  // react-native-test-app registers its bundle id as the iOS URL scheme, and
  // iOS is the one platform where a URL is the only way to drive the app
  // from outside: accept it next to rnwebgpu://. Prefixes match
  // case-sensitively, so both spellings are listed.
  prefixes: [
    "rnwebgpu://",
    "com.microsoft.ReactTestApp://",
    "com.microsoft.reacttestapp://",
  ],
};

function App() {
  const assets = useAssets();
  if (assets === null) {
    return null;
  }
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <NavigationContainer ref={navigationRef} linking={linking}>
        <Stack.Navigator
          initialRouteName={CI ? "Tests" : "Home"}
          screenOptions={{ cardStyle: { flex: 1 } }}
        >
          <Stack.Screen name="Home" component={Home} />
          <Stack.Screen name="HelloTriangle" component={HelloTriangle} />
          <Stack.Screen
            name="HelloTriangleMSAA"
            component={HelloTriangleMSAA}
          />
          <Stack.Screen name="ImageBlur" component={ImageBlur} />
          <Stack.Screen
            name="ImageBitmapOptions"
            component={ImageBitmapOptionsDemo}
          />
          <Stack.Screen name="ComputeToys" component={ComputeToys} />
          <Stack.Screen name="ThreeJS" component={ThreeJS} />
          <Stack.Screen name="Tensorflow" component={Tensorflow} />
          <Stack.Screen name="CanvasAPI" component={CanvasAPI} />
          <Stack.Screen name="Cube" component={Cube} />
          <Stack.Screen name="InstancedCube" component={InstancedCube} />
          <Stack.Screen name="TexturedCube" component={TexturedCube} />
          <Stack.Screen name="FractalCube" component={FractalCube} />
          <Stack.Screen name="Cubemap" component={Cubemap} />
          <Stack.Screen
            name="SamplerParameters"
            component={SamplerParameters}
          />
          <Stack.Screen name="RenderBundles" component={RenderBundles} />
          <Stack.Screen name="ReversedZ" component={ReversedZ} />
          <Stack.Screen name="ABuffer" component={ABuffer} />
          <Stack.Screen name="OcclusionQuery" component={OcclusionQuery} />
          {/* <Stack.Screen name="MNISTInference" component={MNISTInference} /> */}
          <Stack.Screen name="ComputeBoids" component={ComputeBoids} />
          <Stack.Screen name="ShadowMapping" component={ShadowMapping} />
          <Stack.Screen name="DeferedRendering" component={DeferedRendering} />
          <Stack.Screen name="Wireframe" component={Wireframe} />
          <Stack.Screen name="Particles" component={Particules} />
          <Stack.Screen name="Lotus" component={Lotus} />
          <Stack.Screen name="Resize" component={Resize} />
          <Stack.Screen name="Tests">
            {(props) => <Tests {...props} assets={assets} />}
          </Stack.Screen>
          <Stack.Screen name="GradientTiles" component={GradientTiles} />
          <Stack.Screen name="Reanimated" component={Reanimated} />
          <Stack.Screen
            name="FramePacing"
            component={FramePacing}
            options={{ title: "Frame Pacing" }}
          />
          <Stack.Screen
            name="Diagnostics"
            component={DiagnosticsList}
            options={{ title: "Tests" }}
          />
          <Stack.Screen name="AsyncStarvation" component={AsyncStarvation} />
          <Stack.Screen name="DeviceLostHang" component={DeviceLostHang} />
          <Stack.Screen
            name="WorkletRequestAdapter"
            component={WorkletRequestAdapter}
          />
          <Stack.Screen name="ReloadLifecycle" component={ReloadLifecycle} />
          <Stack.Screen name="ContextEdgeCases" component={ContextEdgeCases} />
          <Stack.Screen
            name="ViewFormatsUseAfterFree"
            component={ViewFormatsUseAfterFree}
          />
          <Stack.Screen
            name="RenderAfterUnmount"
            component={RenderAfterUnmount}
          />
          <Stack.Screen name="BackgroundDetach" component={BackgroundDetach} />
          <Stack.Screen name="SurfaceChurn" component={SurfaceChurn} />
          <Stack.Screen name="TransparencyMode" component={TransparencyMode} />
          <Stack.Screen
            name="SurfaceViewOverlay"
            component={SurfaceViewOverlay}
          />
          <Stack.Screen
            name="DeviceDestroyBeforeDetach"
            component={DeviceDestroyBeforeDetach}
          />
          <Stack.Screen
            name="StorageBufferVertices"
            component={StorageBufferVertices}
          />
          <Stack.Screen
            name="SharedTextureMemory"
            component={SharedTextureMemory}
          />
          <Stack.Screen
            name="ImportExternalTexture"
            component={ImportExternalTexture}
          />
          <Stack.Screen name="VisionCamera" component={VisionCamera} />
          <Stack.Screen
            name="SixteenBitTextures"
            component={SixteenBitTextures}
          />
          <Stack.Screen name="ViewSnapshot" component={ViewSnapshot} />
          <Stack.Screen name="NativeBufferView" component={NativeBufferView} />
          {/* <Stack.Screen name="IconBenchmark" component={IconBenchmark} /> */}
        </Stack.Navigator>
      </NavigationContainer>
    </GestureHandlerRootView>
  );
}

// eslint-disable-next-line import/no-default-export
export default App;
