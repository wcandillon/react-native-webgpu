#include "RNWebGPUManager.h"

#include "AnimationFrames.h"

#include "GPU.h"
#include "NativeBufferViewRegistry.h"
#include "NativeObject.h"
#include "RNWebGPU.h"

// GPU API classes (for instanceof support)
#include "GPUAdapter.h"
#include "GPUAdapterInfo.h"
#include "GPUBindGroup.h"
#include "GPUBindGroupLayout.h"
#include "GPUBuffer.h"
#include "GPUCanvasContext.h"
#include "GPUCommandBuffer.h"
#include "GPUCommandEncoder.h"
#include "GPUCompilationInfo.h"
#include "GPUCompilationMessage.h"
#include "GPUComputePassEncoder.h"
#include "GPUComputePipeline.h"
#include "GPUDevice.h"
#include "GPUDeviceLostInfo.h"
#include "GPUError.h"
#include "GPUExternalTexture.h"
#include "GPUInternalError.h"
#include "GPUOutOfMemoryError.h"
#include "GPUPipelineError.h"
#include "GPUPipelineLayout.h"
#include "GPUQuerySet.h"
#include "GPUQueue.h"
#include "GPURenderBundle.h"
#include "GPURenderBundleEncoder.h"
#include "GPURenderPassEncoder.h"
#include "GPURenderPipeline.h"
#include "GPUSampler.h"
#include "GPUShaderModule.h"
#include "GPUSharedFence.h"
#include "GPUSharedTextureMemory.h"
#include "GPUSupportedLimits.h"
#include "GPUTexture.h"
#include "GPUTextureView.h"
#include "GPUUncapturedErrorEvent.h"
#include "GPUValidationError.h"
#include "ImageBitmap.h"
#include "VideoFrame.h"
#include "VideoPlayer.h"

// Enums
#include "GPUBufferUsage.h"
#include "GPUColorWrite.h"
#include "GPUMapMode.h"
#include "GPUShaderStage.h"
#include "GPUTextureUsage.h"

#include <memory>
#include <utility>

namespace rnwgpu {

RNWebGPUManager::RNWebGPUManager(
    jsi::Runtime *jsRuntime,
    std::shared_ptr<facebook::react::CallInvoker> jsCallInvoker,
    std::shared_ptr<PlatformContext> platformContext)
    : _jsRuntime(jsRuntime), _jsCallInvoker(jsCallInvoker),
      _platformContext(platformContext) {

  // Register the main runtime + its CallInvoker: how async results reach the
  // main runtime, and the way to the UI runtime (see async::RuntimeContext).
  async::RuntimeContext::registerMainRuntime(_jsRuntime, _jsCallInvoker);

  // Expose the platform context to API objects created later without a
  // reference to it (GPUQueue::drawElementImageToTexture).
  PlatformContext::setCurrent(_platformContext);

  auto gpu = std::make_shared<GPU>(*_jsRuntime);
  auto rnWebGPU =
      std::make_shared<RNWebGPU>(gpu, _platformContext, _jsCallInvoker);
  _gpu = gpu->get();

  _jsRuntime->global().setProperty(*_jsRuntime, "RNWebGPU",
                                   RNWebGPU::create(*_jsRuntime, rnWebGPU));

  // Install constructors for instanceof support
  installConstructors(*_jsRuntime);

  // Install constant objects as plain JS objects with own properties
  _jsRuntime->global().setProperty(*_jsRuntime, "GPUBufferUsage",
                                   GPUBufferUsage::create(*_jsRuntime));
  _jsRuntime->global().setProperty(*_jsRuntime, "GPUColorWrite",
                                   GPUColorWrite::create(*_jsRuntime));
  _jsRuntime->global().setProperty(*_jsRuntime, "GPUMapMode",
                                   GPUMapMode::create(*_jsRuntime));
  _jsRuntime->global().setProperty(*_jsRuntime, "GPUShaderStage",
                                   GPUShaderStage::create(*_jsRuntime));
  _jsRuntime->global().setProperty(*_jsRuntime, "GPUTextureUsage",
                                   GPUTextureUsage::create(*_jsRuntime));

  // requestAnimationFrame paced by the display, on every runtime (see
  // src/animationFrame.ts). The source is the platform's, kept across reloads;
  // the HostObject is handed to other runtimes by reference, like the
  // helpers below.
  AnimationFrameDispatcher::shared().setSource(
      _platformContext->makeAnimationFrameSource());
  _jsRuntime->global().setProperty(
      *_jsRuntime, "__webgpuAnimationFrames",
      jsi::Object::createFromHostObject(
          *_jsRuntime, std::make_shared<AnimationFramesHostObject>()));

  // Install global helper functions for Worklets serialization
  // These are standalone functions that don't require RNWebGPU instance
  installWebGPUWorkletHelpers(*_jsRuntime);
}

void RNWebGPUManager::installConstructors(jsi::Runtime &runtime) {
  GPU::installConstructor(runtime);
  GPUAdapter::installConstructor(runtime);
  GPUAdapterInfo::installConstructor(runtime);
  GPUBindGroup::installConstructor(runtime);
  GPUBindGroupLayout::installConstructor(runtime);
  GPUBuffer::installConstructor(runtime);
  GPUCanvasContext::installConstructor(runtime);
  GPUCommandBuffer::installConstructor(runtime);
  GPUCommandEncoder::installConstructor(runtime);
  GPUCompilationInfo::installConstructor(runtime);
  GPUCompilationMessage::installConstructor(runtime);
  GPUComputePassEncoder::installConstructor(runtime);
  GPUComputePipeline::installConstructor(runtime);
  GPUDevice::installConstructor(runtime);
  GPUDeviceLostInfo::installConstructor(runtime);
  GPUError::installConstructor(runtime);
  GPUExternalTexture::installConstructor(runtime);
  GPUInternalError::installConstructor(runtime);
  GPUOutOfMemoryError::installConstructor(runtime);
  GPUValidationError::installConstructor(runtime);
  GPUUncapturedErrorEvent::installConstructor(runtime);
  GPUPipelineError::installConstructor(runtime);
  GPUPipelineLayout::installConstructor(runtime);
  GPUQuerySet::installConstructor(runtime);
  GPUQueue::installConstructor(runtime);
  GPURenderBundle::installConstructor(runtime);
  GPURenderBundleEncoder::installConstructor(runtime);
  GPURenderPassEncoder::installConstructor(runtime);
  GPURenderPipeline::installConstructor(runtime);
  GPUSampler::installConstructor(runtime);
  GPUSharedFence::installConstructor(runtime);
  GPUSharedTextureMemory::installConstructor(runtime);
  GPUShaderModule::installConstructor(runtime);
  GPUSupportedLimits::installConstructor(runtime);
  GPUTexture::installConstructor(runtime);
  GPUTextureView::installConstructor(runtime);
  ImageBitmap::installConstructor(runtime);
  VideoFrame::installConstructor(runtime);
  VideoPlayer::installConstructor(runtime);
}

void RNWebGPUManager::installWebGPUWorkletHelpers(jsi::Runtime &runtime) {
  // The serializer worklets and installWebGPU() capture this object by
  // closure; worklets passes a HostObject to every runtime by reference, so
  // installing it here, on the main runtime, is enough (see
  // WebGPUWorkletHelpers).
  runtime.global().setProperty(
      runtime, "__webgpuWorkletHelpers",
      jsi::Object::createFromHostObject(
          runtime, std::make_shared<WebGPUWorkletHelpers>(
                       &RNWebGPUManager::installConstructors)));
}

void RNWebGPUManager::flushPendingSurfaceTransition(
    std::shared_ptr<SurfaceInfo> info) {
  if (info == nullptr || _jsCallInvoker == nullptr) {
    return;
  }
  _jsCallInvoker->invokeAsync(
      [info = std::move(info)] { info->applyPendingAttach(); });
}

RNWebGPUManager::~RNWebGPUManager() {
  // Drop the canvas registry entries of this runtime's bundle: its canvases
  // never run their JS cleanup, and their ids are not handed out again (see
  // SurfaceRegistry::allocateContextId).
  SurfaceRegistry::getInstance().clear();
  // Same for the NativeBufferView entries: their buffers are freed once
  // their native views detach (or right away when there is none).
  NativeBufferViewRegistry::getInstance().releaseAllFromJS();
  if (PlatformContext::current() == _platformContext) {
    PlatformContext::setCurrent(nullptr);
  }
  _jsRuntime = nullptr;
  _jsCallInvoker = nullptr;
}

} // namespace rnwgpu
