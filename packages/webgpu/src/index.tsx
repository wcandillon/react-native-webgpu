/// <reference types="@webgpu/types" />
// Must stay the FIRST import, and a bare one: it installs the native module
// (`./main/installNative.ts`; the web variant loads the RNWebGPU polyfill),
// and `./constants` reads the globals it installs while being evaluated.
// Putting it here, rather than relying on `./main` being exported before
// `./constants` below, makes the order of the `export *` lines irrelevant. A
// bare import is never deferred by `inlineRequires`, and `import/order --fix`
// never moves an import across one.
import "./main/installNative";

import type {
  GPUDrawElementImageDestination,
  GPUDrawElementImageSource,
  GPUSharedFence,
  GPUSharedFenceDescriptor,
  GPUSharedFenceState,
  CreateNativeBufferOptions,
  CreateNativeBufferFromPointerOptions,
  GPUDawnTogglesDescriptor,
  GPUMemoryHeapInfo,
  GpuMemory,
  GPUNativeExternalTextureDescriptor,
  GPUSharedTextureMemory,
  GPUSharedTextureMemoryDescriptor,
  GPUCopyExternalNativeFrameSourceInfo,
  CanvasStats,
  NativeCanvas,
  RNCanvasContext,
  VideoPlayer,
  NativeBuffer,
  NativeBufferPixelFormat,
} from "./types";

export * from "./main";
export * from "./constants";
export { installWebGPU } from "./install";
export { requestAnimationFrame, cancelAnimationFrame } from "./animationFrame";
export type {
  NativeBuffer,
  VideoPlayer,
  GPUSharedFence,
  GPUSharedFenceDescriptor,
  GPUSharedFenceExportInfo,
  GPUSharedFenceState,
  GPUSharedFenceType,
  GPUSharedTextureMemory,
  GPUSharedTextureMemoryDescriptor,
  GPUSharedTextureMemoryEndAccessState,
  NativeBufferPixelFormat,
  CreateTestVideoPlayerOptions,
  GPUCopyExternalNativeFrameSourceInfo,
  GPUDawnTogglesDescriptor,
  GPUMemoryHeapInfo,
  GpuMemory,
  GPUNativeExternalTextureDescriptor,
  NativeBufferColorSpace,
  GPUExtent2D,
  GPUDrawElementImageDestination,
  GPUDrawElementImageSource,
  GPUDrawElementImageSourceView,
  CreateNativeBufferOptions,
} from "./types";

declare global {
  interface Navigator {
    gpu: GPU;
  }

  var navigator: Navigator;

  // The native animation frames, see src/animationFrame.ts. Undefined on web.
  var __webgpuAnimationFrames:
    | {
        request: (callback: (timestamp: number) => void) => number;
        cancel: (handle: number) => void;
      }
    | undefined;

  var RNWebGPU: {
    gpu: GPU;
    fabric: boolean;
    // The id a Canvas about to mount registers under, unique for the life of
    // the process (the native surface registry outlives a reload).
    allocateContextId: () => number;
    getCanvasStats: (contextId: number) => CanvasStats;
    getNativeSurface: (contextId: number) => NativeCanvas;
    MakeWebGPUCanvasContext: (
      contextId: number,
      width: number,
      height: number,
    ) => RNCanvasContext;
    // A canvas context presenting to a native window that is not a WebGPU
    // view, e.g. a MediaCodec encoder's input Surface: an ANativeWindow*
    // (Android) or a CAMetalLayer* (Apple).
    MakeWebGPUCanvasContextFromNativeWindow: (
      window: bigint,
      width: number,
      height: number,
    ) => RNCanvasContext;
    // Retires a canvas context; called by Canvas on unmount (the Canvas owns
    // the native registry entry for its contextId).
    destroyContext: (contextId: number) => void;
    DecodeToUTF8: (buffer: NodeJS.ArrayBufferView | ArrayBuffer) => string;
    createImageBitmap: typeof createImageBitmap;
    loadVideoFrame: (path: string) => NativeBuffer;
    // A synthetic frame: an RGB gradient ('bgra8', the default) or a biplanar
    // YUV frame ('nv12', BT.709 limited range, red on the left half and green
    // on the right) that exercises the color conversion of
    // importExternalTexture.
    createTestVideoFrame: (
      width: number,
      height: number,
      pixelFormat?: NativeBufferPixelFormat,
    ) => NativeBuffer;
    // Wrap a NativeBuffer.pointer (CVPixelBufferRef on iOS / AHardwareBuffer*
    // on Android) into a NativeBuffer. Matches the shape used by libraries
    // that emit NativeBuffer (e.g. react-native-vision-camera).
    createNativeBufferFromPointer: (
      pointer: bigint,
      options?: CreateNativeBufferFromPointerOptions,
    ) => NativeBuffer;
    // Wrap an externally created WGPUDevice pointer (e.g. Skia's Graphite
    // device from Skia.getNativeDevice()) into a GPUDevice. Requires the
    // exporter to link this process's single Dawn copy.
    importDevice: (pointer: bigint) => GPUDevice;
    purgeGpuResources: () => void;
    // Prefer the getGpuMemory() export, which is also there on the web.
    getGpuMemory: (device: GPUDevice) => GpuMemory;
    // Wrap an externally created WGPUTexture pointer into a GPUTexture,
    // taking ownership of one reference (pair with producers that return a
    // +1 pointer, e.g. Skia.Image.MakeGPUTextureFromImage()).
    adoptTexture: (pointer: bigint) => GPUTexture;
    // Prefer the createTestVideoPlayer() export, which takes an options object.
    createTestVideoPlayer: (
      source: string,
      pixelFormat?: NativeBufferPixelFormat,
    ) => VideoPlayer;
    writeTestVideoFile: () => string;
    // An empty native buffer (AHardwareBuffer / IOSurface) to render into
    // through importSharedTextureMemory() and display in a NativeBufferView.
    // Prefer the createNativeBuffer() export.
    createNativeBuffer: (
      width: number,
      height: number,
      options?: CreateNativeBufferOptions,
    ) => NativeBuffer;
    // The NativeBufferView registry (see NativeBufferView.tsx).
    allocateNativeBufferViewId: () => number;
    retainNativeBufferView: (viewId: number) => void;
    releaseNativeBufferView: (viewId: number) => void;
    presentNativeBuffer: (
      viewId: number,
      // On the web, the native buffer is a canvas image source.
      frame: NativeBuffer | CanvasImageSource,
      done?: { fences: GPUSharedFenceState[] } | null,
    ) => void;
  };

  // Non-spec: what Chromium adds to GPUAdapterInfo under its "WebGPU Developer
  // Features" flag, with its names and its values, so that the same code
  // reads them in Chrome with the flag on. Always there on iOS and Android,
  // hence optional for the web.
  interface GPUAdapterInfo {
    // The graphics API Dawn runs on: "metal" on Apple platforms, "vulkan" on
    // Android.
    readonly backend?: string;
    // "discrete GPU", "integrated GPU", "CPU" (a software adapter, for which
    // isFallbackAdapter is true) or "unknown".
    readonly type?: string;
    // The version of the Vulkan driver, as the driver encodes it
    // (VkPhysicalDeviceProperties.driverVersion); null on Metal.
    readonly vkDriverVersion?: number | null;
    // The memory heaps of the adapter, a new array on each read. On Android,
    // what the Vulkan driver reports; empty on iOS, where Dawn does not tell.
    readonly memoryHeaps?: GPUMemoryHeapInfo[];
  }

  interface GPUTexture {
    // Non-spec RN extension: raw WGPUTexture handle as a BigInt for
    // pointer-based interop (Skia.Image.MakeImageFromGPUTexture reads it).
    // Borrowed: keep this GPUTexture alive while the pointer is in use.
    readonly nativePointer: bigint;
  }

  interface GPUDevice {
    // Non-spec RN extension: the source of an external texture is a
    // NativeBuffer, or a texture of a GPUSharedTextureMemory, instead of the
    // web's HTMLVideoElement / VideoFrame. Overloads the spec signature,
    // which stays available for the web implementation.
    importExternalTexture(
      descriptor: GPUNativeExternalTextureDescriptor,
    ): GPUExternalTexture;
    importSharedTextureMemory(
      descriptor: GPUSharedTextureMemoryDescriptor,
    ): GPUSharedTextureMemory;
    importSharedFence(descriptor: GPUSharedFenceDescriptor): GPUSharedFence;
  }

  // Non-spec RN extension modeled on the html-in-canvas proposal's
  // GPUQueue.drawElementImageToTexture: rasterizes a native React Native view
  // (the "element") and writes the pixels into `destination.texture`, which
  // must be rgba8unorm or bgra8unorm (or their -srgb variants) with
  // GPUTextureUsage.COPY_DST. Unlike the web API it returns a Promise: the
  // view is rasterized on the platform UI thread, and the texture write is
  // issued right before the promise resolves, so submit work that samples the
  // texture after awaiting it. Snapshot the view with `collapsable={false}`
  // so React Native does not optimize the host view away.
  //
  // What is captured is what the platform renders for the view hierarchy
  // (iOS: UIView.drawViewHierarchyInRect; Android API 29+: HardwareRenderer
  // over the views' display lists, older: View.draw into a software canvas).
  // On Android, SurfaceView content (a WebGPU Canvas with
  // `android={{ backingView: "SurfaceView" }}`, video players) is not part of
  // the hierarchy and comes out blank; keep the default TextureView for a
  // canvas that must be captured.
  interface GPUQueue {
    drawElementImageToTexture(
      source: GPUDrawElementImageSource,
      destination: GPUDrawElementImageDestination,
    ): Promise<void>;
    // Non-spec extension: a NativeBuffer (from createTestVideoPlayer,
    // createNativeBufferFromPointer or createTestVideoFrame) as the copy
    // source. The frame is rendered into the destination on the GPU through
    // an external texture, which converts YUV to RGB and applies `rotation`
    // and `mirrored`; the destination needs GPUTextureUsage.RENDER_ATTACHMENT
    // and an rgba8unorm, bgra8unorm (or -srgb), rgba16float or rgb10a2unorm
    // format. The frame can be released as soon as the call returns.
    copyExternalImageToTexture(
      source: GPUCopyExternalNativeFrameSourceInfo,
      destination: GPUCopyExternalImageDestInfo,
      copySize: GPUExtent3DStrict,
    ): undefined;
  }

  // In the spec, not in @webgpu/types yet: "core" (the default) or
  // "compatibility", which also finds the GPUs that miss a core limit.
  interface GPURequestAdapterOptions {
    featureLevel?: string;
  }

  // Non-standard, Dawn-only. Lets callers set Dawn device-stage toggles at
  // device creation: adapter.requestDevice({ dawnToggles: { ... } }).
  interface GPUDeviceDescriptor {
    dawnToggles?: GPUDawnTogglesDescriptor;
    // Non-spec RN extension. Dawn's "implicit-device-synchronization" feature
    // is requested by default so one device can be handed from the JS thread
    // to a worklet runtime; it locks device and child-object calls with a
    // per-device mutex (command encoding excluded: never share an encoder
    // across threads). Setting this to false disables the locking; only do so
    // for a device that will never be touched from a worklet runtime.
    implicitDeviceSynchronization?: boolean;
  }

  // Non-spec extension: how the native surface presents frames. Defaults to
  // "fifo", which is also used, with a warning, when the surface does not
  // support the requested mode. Ignored on the web.
  interface GPUCanvasConfiguration {
    presentMode?: "fifo" | "fifo-relaxed" | "immediate" | "mailbox";
  }

  // Non-spec extension: camera frames arrive in the sensor's native
  // orientation, which differs between iOS and Android. `rotation` (degrees,
  // one of 0/90/180/270) and `mirrored` (horizontal flip) are baked into the
  // sampling transform by Dawn, so the shader sees an upright frame. Maps
  // directly onto VisionCamera's `frame.orientation` / `frame.isMirrored`.
  interface GPUExternalTextureDescriptor {
    rotation?: 0 | 90 | 180 | 270;
    mirrored?: boolean;
  }

  // Non-spec extension: a GPUExternalTexture imported from a native surface
  // holds an open shared-memory access window on that surface until this
  // wrapper is destroyed. Call destroy() right after the queue.submit() that
  // sampled it (never before) to release the surface back to its producer
  // immediately, instead of waiting for garbage collection. Forgetting to call
  // it is not fatal (GC still cleans up), but it can starve a producer's buffer
  // pool (e.g. a camera/video player) and pile up GPU resources.
  interface GPUExternalTexture {
    destroy(): void;
  }

  // Extend createImageBitmap to accept ArrayBuffer/TypedArray (encoded image bytes)
  function createImageBitmap(
    image: ArrayBuffer | ArrayBufferView,
    options?: ImageBitmapOptions,
  ): Promise<ImageBitmap>;
}
