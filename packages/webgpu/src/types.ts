type SurfacePointer = bigint;

export interface NativeCanvas {
  surface: SurfacePointer;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  // No-op DOM-compatibility stubs so web renderers (Three.js,
  // react-three-fiber) can treat the canvas like an HTMLCanvasElement.
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
  dispatchEvent(event: Event): void;
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
}

export type RNCanvasContext = GPUCanvasContext & {
  /**
   * Present the current frame.
   *
   * Call this after `queue.submit()` on every runtime: the main JS runtime, the
   * Reanimated UI runtime, and dedicated worklet runtimes (e.g.
   * `createWorkletRuntime` / `scheduleOnRuntime`, or a Vision Camera frame
   * processor). It runs synchronously on the calling thread, so the frame is
   * presented from whichever thread did the rendering.
   */
  present: () => void;
};

/** A synchronous snapshot of a single canvas. All times are in milliseconds. */
export interface CanvasStats {
  /** Monotonic time of this read. Subtract two timestamps to get an interval. */
  readonly timestamp: number;
  /** Cumulative for the native canvas. Null on web, where the browser presents. */
  readonly frames: {
    /** From native canvas creation to the first successful present, or null until then. */
    readonly timeToFirstFrame: number | null;
    /** Frames handed to the window, including an offscreen frame copied on attach. */
    readonly presented: number;
    /** Drawing buffers acquired by the renderer, including offscreen ones. */
    readonly acquired: number;
    /** Acquisitions that returned a fallback texture. */
    readonly offscreenAcquisitions: number;
    /** Offscreen acquisitions caused by a failed surface acquisition after retries. */
    readonly acquireFailures: number;
    /** Frame presentations for which Dawn returned an error. */
    readonly presentFailures: number;
    /** CPU time acquiring drawing buffers, including retries and fallback. */
    readonly totalAcquisitionTime: number;
    /** CPU time in native presentation attempts, including the scheduling wait. */
    readonly totalPresentationTime: number;
  } | null;
  /** Current drawing buffer, or null without a known configuration. */
  readonly surface: {
    readonly pixelWidth: number;
    readonly pixelHeight: number;
    readonly format: GPUTextureFormat;
    /** One tightly packed color buffer, excluding padding and other buffers. */
    readonly bytesPerBuffer: number;
    /** Whether a window surface is active. True for a mounted web canvas. */
    readonly attached: boolean;
  } | null;
}

export interface CanvasRef {
  getContextId: () => number;
  /** Read the canvas counters and drawing buffer without resetting anything. */
  getStats(): CanvasStats;
  getContext(contextName: "webgpu"): RNCanvasContext | null;
  getNativeSurface: () => NativeCanvas;
}

// Pixel layout of a NativeBuffer. NOT the WebCodecs `VideoPixelFormat`
// enum — these are the two native surface layouts we support, lower-cased to
// avoid being mistaken for the spec values ("NV12", "BGRA", …).
export type NativeBufferPixelFormat = "bgra8" | "nv12";

// A native, GPU-shareable buffer: a video or camera frame, or a buffer made
// with createNativeBuffer() to render into and show in a NativeBufferView. It
// exists without any GPU device; a device imports it to draw into it or to
// sample it (importSharedTextureMemory, importExternalTexture).
//
// NOT the WebCodecs `VideoFrame`: there is no `close()`/`format`/`timestamp`,
// the surface is referenced by a raw native pointer, and disposal is
// `release()`. The same name as VisionCamera's `NativeBuffer` (a pointer and
// release()), which createNativeBufferFromPointer() wraps into this one.
//
//   - handle is the raw pointer (IOSurfaceRef on Apple, AHardwareBuffer* on
//     Android) encoded as a BigInt. Pass it to
//     GPUDevice.importSharedTextureMemory.
//   - pixelFormat describes the surface layout: 'bgra8' for a sampled
//     GPUTexture; 'nv12' (biplanar Y + CbCr) for the importExternalTexture
//     path.
//   - acquireFenceFd is the sync fd the producer of the frame (the decoder,
//     the camera) signals once it has written the buffer, as a BigInt, on
//     Android; null when the frame has none (Apple platforms, a released
//     frame). importExternalTexture() waits for it on its own; with
//     importSharedTextureMemory(), pass it to beginAccess() through
//     importSharedFence({ type: "sync-fd", handle }). The frame owns the descriptor: import it
//     before release(), and never close it.
//   - release() drops the underlying backing object (a CVPixelBuffer on Apple).
//     The frame is also released when the JS wrapper is garbage-collected; call
//     release() eagerly when you know you're done.
export interface NativeBuffer {
  readonly handle: bigint;
  readonly width: number;
  readonly height: number;
  readonly pixelFormat: NativeBufferPixelFormat;
  readonly acquireFenceFd: bigint | null;
  release(): void;
}

// The color space of a YUV frame, the way its producer reports it: the YCbCr
// matrix and range that encode the samples, and the primaries and transfer
// function of the RGB they encode. Each member is optional; what is left out
// comes from the frame, then from the platform's best guess for the buffer.
export interface NativeBufferColorSpace {
  matrix?: "identity" | "rec601" | "rec709" | "rec2020";
  range?: "identity" | "narrow" | "full";
  primaries?: "srgb" | "rec709" | "rec601" | "rec2020" | "display-p3";
  transfer?:
    | "identity"
    | "srgb"
    | "display-p3"
    | "smpte-170m"
    | "hlg"
    | "pq"
    | "bt-1886";
}

// A 2D size, as { width, height } or [width, height].
export type GPUExtent2D = { width: number; height: number } | [number, number];

// GPUExternalTextureDescriptor with a native buffer as the source: what
// GPUDevice.importExternalTexture() takes on React Native, where there is no
// HTMLVideoElement or WebCodecs VideoFrame. The other members (label,
// colorSpace, and the rotation / mirrored extensions) are the same.
//
// The source is either
//   - a NativeBuffer, imported for this external texture alone: the access
//     begins here and ends at destroy(), like a web external texture, or
//   - a texture from GPUSharedTextureMemory.createTexture(), for a buffer
//     imported once: the external texture can be kept for every frame of the
//     buffer, and is sampled only between the memory's beginAccess() and
//     endAccess().
export interface GPUNativeExternalTextureDescriptor extends Omit<
  GPUExternalTextureDescriptor,
  "source"
> {
  source: NativeBuffer | GPUTexture;
  // Overrides the members of the frame's own color space, for a buffer that
  // carries none (one wrapped from another library) or reports it wrong.
  sourceColorSpace?: NativeBufferColorSpace;
  // The part of the frame the external texture shows, the whole frame by
  // default (Dawn's cropOrigin / cropSize).
  cropOrigin?: GPUOrigin2D;
  cropSize?: GPUExtent2D;
}

// A decoded video, modeled on HTMLMediaElement: play(), pause(), paused,
// currentTime (in seconds, assign it to seek), duration, volume and loop work
// as on the web. Frames are pulled instead of displayed: poll
// copyLatestFrame() on every render tick to obtain the most recently decoded
// frame as an IOSurface/AHardwareBuffer-backed NativeBuffer (null between
// frames, so callers can skip the import work).
export interface VideoPlayer {
  copyLatestFrame(): NativeBuffer | null;
  play(): void;
  pause(): void;
  // Stops playback and releases the decoder. Frames already copied stay
  // valid until they are released.
  release(): void;
  readonly paused: boolean;
  // The playback position in seconds. Assign it to seek, also while paused:
  // the next copyLatestFrame() then returns the frame at the new position.
  currentTime: number;
  // The length in seconds, 0 until the metadata has loaded.
  readonly duration: number;
  // 0 to 1.
  volume: number;
  // Restart from the beginning at the end of the stream. Unlike on the web,
  // it defaults to true.
  loop: boolean;
  // The coded size of the frames in pixels, 0 until the metadata has loaded.
  readonly videoWidth: number;
  readonly videoHeight: number;
  // The clockwise rotation to apply when displaying the frames: a video
  // recorded in portrait stores landscape frames with a rotation. Pass it as
  // the `rotation` of importExternalTexture().
  readonly rotation: 0 | 90 | 180 | 270;
  // The nominal frame rate of the video track, 0 if unknown.
  readonly frameRate: number;
}

// The source info of GPUQueue.copyExternalImageToTexture() for a native
// frame (a React Native extension of GPUCopyExternalImageSourceInfo). The
// frame is rendered into the destination through an external texture, which
// converts YUV to RGB and applies `rotation` and `mirrored` (the extension of
// importExternalTexture), so the destination needs
// GPUTextureUsage.RENDER_ATTACHMENT. `origin` and the copy size are in the
// upright frame, after rotation.
export interface GPUCopyExternalNativeFrameSourceInfo {
  source: NativeBuffer;
  origin?: GPUOrigin2D;
  flipY?: boolean;
  rotation?: 0 | 90 | 180 | 270;
  mirrored?: boolean;
}

export interface CreateTestVideoPlayerOptions {
  // The layout of the frames on Apple platforms:
  // 'bgra8' (default): single-plane BGRA surfaces, for importSharedTextureMemory
  // and a regular sampled GPUTexture.
  // 'nv12': biplanar Y + CbCr surfaces, for GPUDevice.importExternalTexture.
  // On Android the decoder always writes its native YUV layout (reported as
  // 'nv12'), which only importExternalTexture samples; the option is ignored.
  pixelFormat?: NativeBufferPixelFormat;
}

// A React Native view to draw with GPUQueue.drawElementImageToTexture: a host
// component ref (`useRef` object), the host instance itself (`ref.current`),
// or the numeric tag returned by findNodeHandle. On worklet runtimes (no
// findNodeHandle) pass the instance or the tag.
export type GPUDrawElementImageSourceView =
  number | { current: unknown } | React.Component | object;

// The source argument of drawElementImageToTexture, modeled on the
// html-in-canvas proposal's GPUDrawElementImageSource. The optional rectangle
// selects the part of the view to draw, in the view's own coordinate space
// and in density-independent points (React Native layout units); it defaults
// to the whole view.
export interface GPUDrawElementImageSource {
  source: GPUDrawElementImageSourceView;
  sourceX?: number;
  sourceY?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  // iOS only (default true): flush pending layout and layer changes before
  // drawing, so a snapshot taken right after a state change reflects it. Pass
  // false to draw the last committed frame instead, which skips a round trip
  // to the render server; the choice for repeated captures. Android renders
  // the views' current display lists either way.
  afterScreenUpdates?: boolean;
}

// The destination argument of drawElementImageToTexture:
// GPUCopyExternalImageDestInfo plus the pixel size of the region the view is
// drawn into. `size` defaults to the source rectangle's natural pixel size
// (points times the device pixel ratio); pass it explicitly to scale the view
// to the destination region.
export interface GPUDrawElementImageDestination extends GPUCopyExternalImageDestInfo {
  size?: GPUExtent3DStrict;
}

export type GPUSharedTextureMemoryDescriptor = {
  label?: string;
} & (
  | {
      // The buffer to import. The memory keeps it alive, and the textures
      // created from it carry its color space for importExternalTexture().
      source: NativeBuffer;
      handle?: undefined;
    }
  | {
      // A raw native handle (IOSurfaceRef on Apple, AHardwareBuffer* on
      // Android) as a BigInt, which the caller keeps alive for as long as the
      // memory (and the textures created from it) are in use.
      handle: bigint;
      source?: undefined;
    }
);

// The kind of native synchronization primitive a GPUSharedFence wraps, matching
// the shared-fence-* device feature names. Limited to the kinds react-native-webgpu
// targets (iOS/Metal and Android/Vulkan); importSharedFence accepts these and
// export() reports them.
export type GPUSharedFenceType =
  "mtl-shared-event" | "sync-fd" | "vk-semaphore-opaque-fd";

export interface GPUSharedFenceDescriptor {
  // The fence kind to import. Must match a shared-fence-* feature enabled on
  // the device.
  type: GPUSharedFenceType;
  // The raw native handle as a BigInt: an id<MTLSharedEvent> pointer for
  // "mtl-shared-event", or an OS file descriptor for the *-fd kinds.
  handle: bigint;
  label?: string;
}

export interface GPUSharedFenceExportInfo {
  type: GPUSharedFenceType;
  // An id<MTLSharedEvent> pointer (Apple) or file descriptor (Android), as a
  // BigInt. The caller takes ownership; e.g. an exported sync-fd must be
  // closed once consumed.
  handle: bigint;
}

// A native GPU synchronization primitive shared across queues/APIs. Produced by
// GPUSharedTextureMemory.endAccess(), consumed by beginAccess(), or imported
// from a consumer's fence with GPUDevice.importSharedFence().
export interface GPUSharedFence {
  readonly __brand: "GPUSharedFence";
  label: string;
  // Throws, after a validation error says why, if the fence was destroyed or
  // Dawn can't export it.
  export(): GPUSharedFenceExportInfo;
  // Releases the fence now (closing its sync fd on Android) rather than when
  // the object is garbage collected. A later use is a validation error, and
  // export() and beginAccess() then throw.
  destroy(): void;
}

// A fence and the timeline value to wait for. Binary fences (sync-fd on
// Vulkan) must use 1n: Dawn rejects any other value.
export interface GPUSharedFenceState {
  fence: GPUSharedFence;
  signaledValue: bigint;
}

// The result of GPUSharedTextureMemory.endAccess(): each fence is signaled at
// its signaledValue once Dawn's GPU work for the access completes.
export interface GPUSharedTextureMemoryEndAccessState {
  initialized: boolean;
  fences: GPUSharedFenceState[];
}

// Non-standard, Dawn-only device toggles. Mirrors Dawn's DawnTogglesDescriptor
// and is chained onto the native device descriptor at requestDevice time.
// Pass it via the (augmented) GPUDeviceDescriptor: adapter.requestDevice({
// dawnToggles: { enabledToggles: ["dump_shaders"] } }). Toggle names are open
// strings (see Dawn's Toggles.cpp); these flags are Dawn-specific and
// non-portable.
export interface GPUDawnTogglesDescriptor {
  enabledToggles?: string[];
  disabledToggles?: string[];
}

// A heap of the adapter's memory, as GPUAdapterInfo.memoryHeaps lists them.
// Not in the spec: Chromium's GPUMemoryHeapInfo, which it exposes under its
// "WebGPU Developer Features" flag.
export interface GPUMemoryHeapInfo {
  // The size of the heap, in bytes.
  readonly size: number;
  // What the heap is, as bit flags (Chromium's GPUHeapProperty):
  // DEVICE_LOCAL = 1, HOST_VISIBLE = 2, HOST_COHERENT = 4, HOST_UNCACHED = 8,
  // HOST_CACHED = 16.
  readonly properties: number;
}

// What getGpuMemory() returns: the memory a device holds, in bytes.
export interface GpuMemory {
  // The textures alive on the device, as Dawn estimates them from their size
  // and format. Dawn counts only one depth slice per mip of a 3D texture.
  // A destroyed texture is not counted.
  readonly textures: number;
  // The buffers alive on the device.
  readonly buffers: number;
  // The share of `textures` that multisampled textures take.
  readonly msaaTextures: number;
  // The share of `textures` that depth and stencil textures take.
  readonly depthStencilTextures: number;
  // What Dawn's allocator took from the driver. It allocates by blocks and
  // keeps the memory of destroyed resources for reuse, so this is at least
  // `used`, and what purgeGpuResources() brings down. Vulkan only: 0 on
  // Metal, where Dawn has no allocator of its own.
  readonly allocated: number;
  // What resources use of `allocated`. Vulkan only: 0 on Metal.
  readonly used: number;
}

// A piece of shared GPU memory backed by a native surface. Use createTexture()
// to obtain a regular GPUTexture that aliases the surface's pixels. The
// returned texture must be bracketed by beginAccess/endAccess around any
// command-buffer submission that uses it.
export interface GPUSharedTextureMemory {
  readonly __brand: "GPUSharedTextureMemory";
  label: string;
  createTexture(descriptor?: GPUTextureDescriptor): GPUTexture;
  // `initialized` declares whether the surface already holds meaningful pixels
  // (true for an incoming video/camera frame, false if the next pass will fully
  // overwrite it). Optional `fences` are wait fences: Dawn waits for each to
  // reach its signaledValue before writing the surface. Throws if the access
  // could not begin.
  beginAccess(
    texture: GPUTexture,
    initialized: boolean,
    fences?: GPUSharedFenceState[],
  ): void;
  // Ends the access and returns the fences Dawn produced for it. Throws if the
  // access could not be ended.
  endAccess(texture: GPUTexture): GPUSharedTextureMemoryEndAccessState;
  // Releases the memory (the imported native buffer) now rather than when the
  // object is garbage collected. End the access first (a destroy() during one
  // is a validation error, and the access stays open) and destroy the textures
  // created from it. A later use is a validation error: createTexture() then
  // returns an invalid texture, beginAccess() and endAccess() throw.
  destroy(): void;
}

/**
 * The options of `createNativeBufferFromPointer()`.
 */
export interface CreateNativeBufferFromPointerOptions {
  /**
   * How to read a YUV buffer that carries no color information of its own
   * (an AHardwareBuffer from a MediaCodec ImageReader, for instance), as
   * `sourceColorSpace` in `importExternalTexture()`. The members it sets
   * replace what the buffer says.
   */
  colorSpace?: NativeBufferColorSpace;
}

/**
 * The options of `createNativeBuffer()`. The buffer holds premultiplied
 * pixels.
 */
export interface CreateNativeBufferOptions {
  /**
   * Defaults to the preferred canvas format of the platform:
   * `"rgba8unorm"` on Android, `"bgra8unorm"` on Apple platforms.
   * `"rgba16float"` works on both; it gives more precision, not extended
   * range: a `NativeBufferView` shows values in [0, 1] and clamps the rest.
   */
  format?: "rgba8unorm" | "bgra8unorm" | "rgba16float";
  /** The primaries of the values. Defaults to `"srgb"`. */
  colorSpace?: PredefinedColorSpace;
}
