#include "GPUDevice.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_set>
#include <utility>
#include <vector>

#include <ReactCommon/CallInvoker.h>

#include "dawn/native/DawnNative.h"

#include "Convertors.h"
#include "DawnBlobCache.h"
#include "JSIConverter.h"

#include "GPUFeatures.h"
#include "GPUInternalError.h"
#include "GPUOutOfMemoryError.h"
#include "GPUPipelineError.h"
#include "GPUValidationError.h"
#include "NativeFrameImport.h"
#include "SurfaceRegistry.h"
#include "WGPULogger.h"

namespace rnwgpu {

namespace {

// Hidden own properties used by device.lost. The promise cache lives on the
// device wrapper (the spec requires `lost` to return a stable promise) and
// the resolve function lives on the promise object itself, so both are traced
// by the GC as part of the device's JS object graph instead of being rooted
// from C++ (issue #445).
constexpr const char *kLostPromiseProp = "__rnwgpuLostPromise";
constexpr const char *kLostResolveProp = "__rnwgpuLostResolve";

void defineHiddenProperty(jsi::Runtime &runtime, const jsi::Object &target,
                          const char *name, const jsi::Value &value) {
  auto objectCtor = runtime.global().getPropertyAsObject(runtime, "Object");
  auto defineProperty =
      objectCtor.getPropertyAsFunction(runtime, "defineProperty");
  jsi::Object descriptor(runtime);
  descriptor.setProperty(runtime, "value", value);
  descriptor.setProperty(runtime, "enumerable", false);
  descriptor.setProperty(runtime, "writable", false);
  descriptor.setProperty(runtime, "configurable", false);
  defineProperty.call(runtime, target,
                      jsi::String::createFromUtf8(runtime, name), descriptor);
}

// Has Dawn write what its pipeline cache holds to the blob cache. Nothing is
// left to write once the device is lost or destroyed (Dawn drops the pipeline
// cache with the backend), and nothing is written once the cache has refused
// its data as too large. Any thread that may use the device.
void flushDawnPipelineCache(const wgpu::Device &device,
                            std::atomic<bool> &outgrown) {
  if (outgrown.load(std::memory_order_relaxed) ||
      dawn::native::IsDeviceLost(device.Get())) {
    return;
  }
  // Dawn stores on this thread, before PerformIdleTasks returns, and stores
  // nothing but the pipeline cache on idle: a store refused as too large on
  // the way is the pipeline cache's, and from then on serializing it (Dawn
  // copies the whole of it out of the driver, hashes it and copies it again)
  // would be for nothing.
  const uint64_t refused = DawnBlobCache::refusedStoresOnThisThread();
  dawn::native::PerformIdleTasks(device);
  if (DawnBlobCache::refusedStoresOnThisThread() != refused) {
    outgrown.store(true, std::memory_order_relaxed);
  }
}

// Rejects the promise of createRenderPipelineAsync() or
// createComputePipelineAsync() with a GPUPipelineError, as the spec has it:
// its reason tells an invalid descriptor from a driver that could not build
// the pipeline. Through `resolve`: a value factory that throws a JS error
// rejects the promise with that very error (see
// AsyncTaskHandle::State::schedule), where reject() makes a plain Error of a
// message. Any thread.
void rejectWithPipelineError(
    const async::AsyncTaskHandle::ResolveFunction &resolve,
    wgpu::CreatePipelineAsyncStatus status, std::string message) {
  resolve([status,
           message = std::move(message)](jsi::Runtime &runtime) -> jsi::Value {
    throw jsi::JSError(runtime,
                       GPUPipelineError::create(runtime, status, message));
  });
}

// Has Dawn give the memory it keeps for reuse on a device back to the system.
// Returns whether deletions still wait for submitted work to complete. Dawn
// does nothing for a device that is lost or destroyed, which it checks with
// the device locked. Any thread that may use the device.
bool reduceDawnMemoryUsage(const wgpu::Device &device) {
  // Not redundant with what ReduceMemoryUsage() does: it learns which work has
  // completed but leaves what waits for that work to a tick, and an idle app
  // does not tick.
  device.Tick();
  return dawn::native::ReduceMemoryUsage(device.Get());
}

} // namespace

void GPUDevice::flushPipelineCache() {
  // An imported device's cache is its owner's: nothing chained the blob cache
  // onto it, and its owner's own threads may be using it.
  if (_origin == Origin::Imported) {
    return;
  }
  flushDawnPipelineCache(_instance, *_pipelineCacheOutgrown);
}

void GPUDevice::flushPipelineCacheIfDue() {
  if (_origin == Origin::Imported ||
      _pipelineCacheOutgrown->load(std::memory_order_relaxed)) {
    return;
  }
  using Clock = std::chrono::steady_clock;
  static constexpr auto kInterval =
      std::chrono::duration_cast<Clock::duration>(std::chrono::seconds(10))
          .count();
  const auto now = Clock::now().time_since_epoch().count();
  auto last = _lastPipelineCacheFlush.load(std::memory_order_relaxed);
  if (now - last < kInterval) {
    return;
  }
  // Threads submitting at once (ImplicitDeviceSynchronization) race for the
  // flush, and the one that claims the time does it.
  if (!_lastPipelineCacheFlush.compare_exchange_strong(
          last, now, std::memory_order_relaxed)) {
    return;
  }
  // Off the submitting thread when Dawn's lock lets any thread use the
  // device. The job holds the device by its Dawn handle, not this wrapper: it
  // may outlive the wrapper, which must only go on its runtime's thread (see
  // flushPipelineCaches).
  if (_instance.HasFeature(wgpu::FeatureName::ImplicitDeviceSynchronization)) {
    DawnBlobCache::post(
        [device = _instance, outgrown = _pipelineCacheOutgrown] {
          flushDawnPipelineCache(device, *outgrown);
        });
    return;
  }
  flushPipelineCache();
}

std::vector<GPUDevice::LiveDevice> GPUDevice::liveDevices() {
  std::vector<LiveDevice> devices;
  std::lock_guard<std::mutex> lock(getRegistryMutex());
  for (const auto &entry : getRegistry()) {
    GPUDevice *device = entry.second;
    if (device->_origin == Origin::Imported ||
        device->weak_from_this().expired()) {
      continue;
    }
    devices.push_back({device->_instance, device->_pipelineCacheOutgrown,
                       device->_async, device->weak_from_this()});
  }
  return devices;
}

void GPUDevice::flushPipelineCaches() {
  for (const auto &live : liveDevices()) {
    // Dawn locks a device that synchronizes itself around the flush, so this
    // thread can do it, and does: the runtime's thread may be busy, and a
    // runtime that polls its mailbox would hold the job until its next
    // operation, which may never come before the process is killed.
    if (live.synchronizesItself()) {
      flushDawnPipelineCache(live.device, *live.pipelineCacheOutgrown);
      continue;
    }
    if (!live.async) {
      continue;
    }
    // A device used from its runtime's thread only is flushed there. Held
    // weakly: a device collected before its runtime gets to the job has
    // nothing left to flush, and the job must not keep it alive.
    live.async->post([weak = live.wrapper](jsi::Runtime &) {
      if (auto device = weak.lock()) {
        device->flushPipelineCache();
      }
    });
  }
}

bool GPUDevice::reduceMemoryUsage() {
  bool pending = false;
  for (const auto &live : liveDevices()) {
    if (live.synchronizesItself()) {
      pending |= reduceDawnMemoryUsage(live.device);
    }
  }
  return pending;
}

bool GPUDevice::reduceMemoryUsageOnRuntimeThreads() {
  bool asked = false;
  for (const auto &live : liveDevices()) {
    if (live.synchronizesItself() || !live.async) {
      continue;
    }
    asked = true;
    // Held weakly, as in flushPipelineCaches().
    live.async->post([weak = live.wrapper](jsi::Runtime &) {
      if (auto device = weak.lock()) {
        reduceDawnMemoryUsage(device->_instance);
      }
    });
  }
  return asked;
}

void GPUDevice::notifyDeviceLost(wgpu::DeviceLostReason reason,
                                 std::string message) {
  std::vector<PendingLostPromise> toResolve;
  std::shared_ptr<GPUDeviceLostInfo> info;
  {
    std::lock_guard<std::mutex> lock(_lostMutex);
    if (_lostSettled) {
      return;
    }

    _lostSettled = true;
    _lostInfo = std::make_shared<GPUDeviceLostInfo>(reason, std::move(message));
    info = _lostInfo;
    toResolve = std::move(_lostPromises);
    _lostPromises.clear();
  }

  if (toResolve.empty()) {
    return;
  }

  // Settle each promise on the thread of the runtime that read it, through
  // that runtime's context. The promises are held weakly: if the device graph
  // was collected in the meantime there is nothing to do, since nobody could
  // observe the resolution anyway. The shared_ptr is only there because
  // jsi::WeakObject is move-only and std::function requires a copyable
  // closure.
  for (auto &entry : toResolve) {
    auto context = entry.context.lock();
    if (context == nullptr) {
      continue;
    }
    auto pending = std::make_shared<jsi::WeakObject>(std::move(entry.promise));
    context->post([pending, info](jsi::Runtime &runtime) {
      auto locked = pending->lock(runtime);
      if (!locked.isObject()) {
        return;
      }
      auto promiseObj = locked.getObject(runtime);
      auto resolveProp = promiseObj.getProperty(runtime, kLostResolveProp);
      if (!resolveProp.isObject() ||
          !resolveProp.getObject(runtime).isFunction(runtime)) {
        return;
      }
      auto resolveFn = resolveProp.getObject(runtime).getFunction(runtime);
      resolveFn.call(runtime,
                     JSIConverter<std::shared_ptr<GPUDeviceLostInfo>>::toJSI(
                         runtime, info));
    });
  }
}

void GPUDevice::forceLossForTesting() {
  // wgpu::StringView view("forceLossForTesting invoked from JS");
  _instance.ForceLoss(wgpu::DeviceLostReason::Unknown,
                      "forceLossForTesting invoked from JS");
}

std::shared_ptr<GPUBuffer>
GPUDevice::createBuffer(std::shared_ptr<GPUBufferDescriptor> descriptor) {
  wgpu::BufferDescriptor desc;
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error(
        "GPUDevice::createBuffer(): Error with GPUBufferDescriptor");
  }
  if (desc.mappedAtCreation && desc.size % 4 != 0) {
    throw NamedError("RangeError",
                     "GPUDevice.createBuffer(): the size of a buffer that is "
                     "mapped at creation must be a multiple of 4");
  }
  auto result = _instance.CreateBuffer(&desc);
  // Dawn has no buffer to give when it cannot allocate the mapping.
  if (result == nullptr) {
    throw NamedError("RangeError",
                     "GPUDevice.createBuffer(): could not allocate a buffer "
                     "of " +
                         std::to_string(desc.size) +
                         " bytes that is mapped at creation");
  }
  return std::make_shared<GPUBuffer>(result, _async, _ticker,
                                     descriptor->label.value_or(""),
                                     static_cast<bool>(desc.mappedAtCreation));
}

std::shared_ptr<GPUSupportedLimits> GPUDevice::getLimits() {
  auto limits = GPUSupportedLimits::from(_instance);
  if (!limits) {
    throw std::runtime_error("failed to get device limits");
  }
  return limits;
}

std::shared_ptr<GPUAdapterInfo> GPUDevice::getAdapterInfo() {
  // The same info as the adapter's own (GPUAdapter::getInfo), which a device
  // keeps for as long as it lives, lost or destroyed included.
  return GPUAdapterInfo::fromAdapter(_instance.GetAdapter());
}

std::shared_ptr<GPUQueue> GPUDevice::getQueue() {
  std::call_once(_queueOnce, [this] {
    _queue = std::make_shared<GPUQueue>(_instance, _instance.GetQueue(), _async,
                                        _ticker, _videoFrameBlit, _label,
                                        weak_from_this());
  });
  return _queue;
}

std::shared_ptr<GPUCommandEncoder> GPUDevice::createCommandEncoder(
    std::optional<std::shared_ptr<GPUCommandEncoderDescriptor>> descriptor) {
  wgpu::CommandEncoderDescriptor desc;
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error("Error with GPUCommandEncoderDescriptor");
  }
  auto result = _instance.CreateCommandEncoder(&desc);
  return std::make_shared<GPUCommandEncoder>(
      result,
      descriptor.has_value() ? descriptor.value()->label.value_or("") : "");
}

void GPUDevice::destroy() {
  // The last chance to write what the pipelines added to Dawn's pipeline
  // cache: once destroyed, the device has nothing left to serialize.
  flushPipelineCache();
  // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
  // Any canvas surface holding a swapchain for this device must let go of it
  // while the device is alive (see SurfaceInfo::releaseSurfaceForDevice).
  SurfaceRegistry::getInstance().releaseSurfacesForDevice(_instance);
  _instance.Destroy();
  notifyDeviceLost(wgpu::DeviceLostReason::Destroyed, "device was destroyed");
}

std::shared_ptr<GPUTexture>
GPUDevice::createTexture(std::shared_ptr<GPUTextureDescriptor> descriptor) {
  wgpu::TextureDescriptor desc;
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error("Error with GPUTextureDescriptor");
  }
  auto texture = _instance.CreateTexture(&desc);
  return std::make_shared<GPUTexture>(texture, descriptor->label.value_or(""));
}

std::shared_ptr<GPUShaderModule> GPUDevice::createShaderModule(
    std::shared_ptr<GPUShaderModuleDescriptor> descriptor) {
  wgpu::ShaderSourceWGSL wgsl_desc{};
  wgpu::ShaderModuleDescriptor sm_desc{};
  Convertor conv;
  if (!conv(wgsl_desc.code, descriptor->code) ||
      !conv(sm_desc.label, descriptor->label)) {
    return {};
  }
  sm_desc.nextInChain = &wgsl_desc;
  if (descriptor->code.find('\0') != std::string::npos) {
    auto mod = _instance.CreateErrorShaderModule(
        &sm_desc, "The WGSL shader contains an illegal character '\\0'");
    return std::make_shared<GPUShaderModule>(mod, _async,
                                             descriptor->label.value_or(""));
  }
  auto module = _instance.CreateShaderModule(&sm_desc);
  return std::make_shared<GPUShaderModule>(module, _async,
                                           descriptor->label.value_or(""));
}

std::shared_ptr<GPURenderPipeline> GPUDevice::createRenderPipeline(
    std::shared_ptr<GPURenderPipelineDescriptor> descriptor) {
  wgpu::RenderPipelineDescriptor desc{};
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error("Error with GPURenderPipelineDescriptor");
  }
  // assert(desc.fragment != nullptr && "Fragment state must not be null");
  auto renderPipeline = _instance.CreateRenderPipeline(&desc);
  return std::make_shared<GPURenderPipeline>(renderPipeline,
                                             descriptor->label.value_or(""));
}

std::shared_ptr<GPUBindGroup>
GPUDevice::createBindGroup(std::shared_ptr<GPUBindGroupDescriptor> descriptor) {
  Convertor conv;
  wgpu::BindGroupDescriptor desc{};
  if (!conv(desc.label, descriptor->label) ||
      !conv(desc.layout, descriptor->layout) ||
      !conv(desc.entries, desc.entryCount, descriptor->entries)) {
    throw std::runtime_error(
        "GPUBindGroup::createBindGroup(): Error with GPUBindGroupDescriptor");
  }
  auto bindGroup = _instance.CreateBindGroup(&desc);
  return std::make_shared<GPUBindGroup>(bindGroup,
                                        descriptor->label.value_or(""));
}

std::shared_ptr<GPUSampler> GPUDevice::createSampler(
    std::optional<std::shared_ptr<GPUSamplerDescriptor>> descriptor) {
  wgpu::SamplerDescriptor desc;
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error("GPUDevice::createSampler(): Error with "
                             "GPUSamplerDescriptor");
  }
  auto sampler = _instance.CreateSampler(&desc);
  return std::make_shared<GPUSampler>(
      sampler,
      descriptor.has_value() ? descriptor.value()->label.value_or("") : "");
}

std::shared_ptr<GPUComputePipeline> GPUDevice::createComputePipeline(
    std::shared_ptr<GPUComputePipelineDescriptor> descriptor) {
  wgpu::ComputePipelineDescriptor desc;
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error("GPUDevice::createComputePipeline(): Error with "
                             "GPUComputePipelineDescriptor");
  }
  auto computePipeline = _instance.CreateComputePipeline(&desc);
  return std::make_shared<GPUComputePipeline>(computePipeline,
                                              descriptor->label.value_or(""));
}

std::shared_ptr<GPUQuerySet>
GPUDevice::createQuerySet(std::shared_ptr<GPUQuerySetDescriptor> descriptor) {
  wgpu::QuerySetDescriptor desc;
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error("GPUDevice::createQuerySet(): Error with "
                             "GPUQuerySetDescriptor");
  }
  auto querySet = _instance.CreateQuerySet(&desc);
  return std::make_shared<GPUQuerySet>(querySet,
                                       descriptor->label.value_or(""));
}

std::shared_ptr<GPURenderBundleEncoder> GPUDevice::createRenderBundleEncoder(
    std::shared_ptr<GPURenderBundleEncoderDescriptor> descriptor) {
  Convertor conv;

  wgpu::RenderBundleEncoderDescriptor desc{};
  if (!conv(desc.label, descriptor->label) ||
      !conv(desc.colorFormats, desc.colorFormatCount,
            descriptor->colorFormats) ||
      !conv(desc.depthStencilFormat, descriptor->depthStencilFormat) ||
      !conv(desc.sampleCount, descriptor->sampleCount) ||
      !conv(desc.depthReadOnly, descriptor->depthReadOnly) ||
      !conv(desc.stencilReadOnly, descriptor->stencilReadOnly)) {
    return {};
  }
  return std::make_shared<GPURenderBundleEncoder>(
      _instance.CreateRenderBundleEncoder(&desc),
      descriptor->label.value_or(""));
}

std::shared_ptr<GPUBindGroupLayout> GPUDevice::createBindGroupLayout(
    std::shared_ptr<GPUBindGroupLayoutDescriptor> descriptor) {
  Convertor conv;

  wgpu::BindGroupLayoutDescriptor desc{};
  if (!conv(desc.label, descriptor->label) ||
      !conv(desc.entries, desc.entryCount, descriptor->entries)) {
    return {};
  }
  return std::make_shared<GPUBindGroupLayout>(
      _instance.CreateBindGroupLayout(&desc), descriptor->label.value_or(""));
}

std::shared_ptr<GPUPipelineLayout> GPUDevice::createPipelineLayout(
    std::shared_ptr<GPUPipelineLayoutDescriptor> descriptor) {
  Convertor conv;

  wgpu::PipelineLayoutDescriptor desc{};
  if (!conv(desc, descriptor)) {
    return {};
  }
  return std::make_shared<GPUPipelineLayout>(
      _instance.CreatePipelineLayout(&desc), descriptor->label.value_or(""));
}

std::shared_ptr<GPUExternalTexture> GPUDevice::importExternalTexture(
    std::shared_ptr<GPUExternalTextureDescriptor> descriptor) {
  // The import / begin-access / descriptor-build logic, plus the matching
  // EndAccess, all live on GPUExternalTexture so the begin/end lifecycle stays
  // in one translation unit (see GPUExternalTexture.cpp).
  return GPUExternalTexture::Create(_instance, std::move(descriptor));
}

std::shared_ptr<GPUSharedTextureMemory> GPUDevice::importSharedTextureMemory(
    std::shared_ptr<GPUSharedTextureMemoryDescriptor> descriptor) {
  static constexpr const char *kCaller = "GPUDevice::importSharedTextureMemory";
  if (!descriptor || (!descriptor->source && descriptor->handle == nullptr)) {
    throw std::runtime_error(
        "GPUDevice::importSharedTextureMemory(): source (a NativeBuffer) or "
        "handle (a non-null native pointer) is required");
  }
  std::string label = descriptor->label.value_or("");
  wgpu::SharedTextureMemory memory;
  if (descriptor->source) {
    memory = native_frame::importMemory(_instance, descriptor->source->handle(),
                                        label, kCaller);
  } else {
    VideoFrameHandle frame;
    frame.handle = descriptor->handle;
    memory = native_frame::importMemory(_instance, frame, label, kCaller);
  }
  return std::make_shared<GPUSharedTextureMemory>(
      _instance, std::move(memory), std::move(label),
      std::move(descriptor->source));
}

std::shared_ptr<GPUSharedFence> GPUDevice::importSharedFence(
    std::shared_ptr<GPUSharedFenceDescriptor> descriptor) {
  if (!descriptor || descriptor->handle == nullptr) {
    throw std::runtime_error("GPUDevice::importSharedFence(): handle must be a "
                             "non-null native handle");
  }

  wgpu::SharedFenceDescriptor desc{};
  std::string label = descriptor->label.value_or("");
  if (!label.empty()) {
    desc.label = wgpu::StringView(label.c_str(), label.size());
  }

  // The chained platform descriptor must outlive the synchronous
  // ImportSharedFence() below; declare them all and chain the matching one.
  wgpu::SharedFenceMTLSharedEventDescriptor mtlDesc{};
  wgpu::SharedFenceSyncFDDescriptor syncFdDesc{};
  wgpu::SharedFenceVkSemaphoreOpaqueFDDescriptor vkFdDesc{};

  const std::string &type = descriptor->type;
  if (type == "mtl-shared-event") {
    // handle is an id<MTLSharedEvent> pointer.
    mtlDesc.sharedEvent = descriptor->handle;
    desc.nextInChain = &mtlDesc;
  } else if (type == "sync-fd") {
    // handle is an OS file descriptor.
    syncFdDesc.handle =
        static_cast<int>(reinterpret_cast<uintptr_t>(descriptor->handle));
    desc.nextInChain = &syncFdDesc;
  } else if (type == "vk-semaphore-opaque-fd") {
    vkFdDesc.handle =
        static_cast<int>(reinterpret_cast<uintptr_t>(descriptor->handle));
    desc.nextInChain = &vkFdDesc;
  } else {
    throw std::runtime_error(
        "GPUDevice::importSharedFence(): unsupported fence type '" + type +
        "' (expected 'mtl-shared-event', 'sync-fd' or "
        "'vk-semaphore-opaque-fd')");
  }

  auto fence = _instance.ImportSharedFence(&desc);
  if (fence == nullptr) {
    throw std::runtime_error(
        "GPUDevice::importSharedFence(): ImportSharedFence returned null - is "
        "the matching 'shared-fence-*' feature enabled on the device?");
  }
  return std::make_shared<GPUSharedFence>(_instance, std::move(fence),
                                          std::move(label));
}

async::AsyncTaskHandle GPUDevice::createComputePipelineAsync(
    jsi::Runtime &runtime,
    std::shared_ptr<GPUComputePipelineDescriptor> descriptor) {
  wgpu::ComputePipelineDescriptor desc{};
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error("GPUDevice::createComputePipeline(): Error with "
                             "GPUComputePipelineDescriptor");
  }

  auto label = std::string(
      descriptor->label.has_value() ? descriptor->label.value() : "");
  auto pipelineHolder = std::make_shared<GPUComputePipeline>(nullptr, label);

  // Post to the CALLING runtime's context so the promise settles on the
  // thread that requested it (see GPUBuffer::mapAsync).
  auto context =
      async::RuntimeContext::getOrCreate(runtime, _async->instance());
  return context->postTask(
      [device = _instance, desc, descriptor,
       pipelineHolder](const async::AsyncTaskHandle::ResolveFunction &resolve,
                       const async::AsyncTaskHandle::RejectFunction &) {
        (void)descriptor;
        return device.CreateComputePipelineAsync(
            &desc, wgpu::CallbackMode::AllowSpontaneous,
            [pipelineHolder, resolve](wgpu::CreatePipelineAsyncStatus status,
                                      wgpu::ComputePipeline pipeline,
                                      wgpu::StringView msg) {
              if (status == wgpu::CreatePipelineAsyncStatus::Success &&
                  pipeline) {
                pipelineHolder->_instance = pipeline;
                resolve([pipelineHolder](jsi::Runtime &runtime) mutable {
                  return JSIConverter<std::shared_ptr<GPUComputePipeline>>::
                      toJSI(runtime, pipelineHolder);
                });
              } else {
                std::string error = msg.length
                                        ? std::string(msg.data, msg.length)
                                        : "Failed to create compute pipeline";
                rejectWithPipelineError(resolve, status, std::move(error));
              }
            });
      },
      _ticker);
}

async::AsyncTaskHandle GPUDevice::createRenderPipelineAsync(
    jsi::Runtime &runtime,
    std::shared_ptr<GPURenderPipelineDescriptor> descriptor) {
  wgpu::RenderPipelineDescriptor desc{};
  Convertor conv;
  if (!conv(desc, descriptor)) {
    throw std::runtime_error(
        "GPUDevice::createRenderPipelineAsync(): Error with "
        "GPURenderPipelineDescriptor");
  }

  auto label = std::string(
      descriptor->label.has_value() ? descriptor->label.value() : "");
  auto pipelineHolder = std::make_shared<GPURenderPipeline>(nullptr, label);

  // Post to the CALLING runtime's context so the promise settles on the
  // thread that requested it (see GPUBuffer::mapAsync).
  auto context =
      async::RuntimeContext::getOrCreate(runtime, _async->instance());
  return context->postTask(
      [device = _instance, desc, descriptor,
       pipelineHolder](const async::AsyncTaskHandle::ResolveFunction &resolve,
                       const async::AsyncTaskHandle::RejectFunction &) {
        (void)descriptor;
        return device.CreateRenderPipelineAsync(
            &desc, wgpu::CallbackMode::AllowSpontaneous,
            [pipelineHolder, resolve](wgpu::CreatePipelineAsyncStatus status,
                                      wgpu::RenderPipeline pipeline,
                                      wgpu::StringView msg) {
              if (status == wgpu::CreatePipelineAsyncStatus::Success &&
                  pipeline) {
                pipelineHolder->_instance = pipeline;
                resolve([pipelineHolder](jsi::Runtime &runtime) mutable {
                  return JSIConverter<std::shared_ptr<GPURenderPipeline>>::
                      toJSI(runtime, pipelineHolder);
                });
              } else {
                std::string error = msg.length
                                        ? std::string(msg.data, msg.length)
                                        : "Failed to create render pipeline";
                rejectWithPipelineError(resolve, status, std::move(error));
              }
            });
      },
      _ticker);
}

void GPUDevice::pushErrorScope(wgpu::ErrorFilter filter) {
  _instance.PushErrorScope(filter);
}

async::AsyncTaskHandle GPUDevice::popErrorScope(jsi::Runtime &runtime) {
  auto device = _instance;

  // Post to the CALLING runtime's context so the promise settles on the
  // thread that requested it (see GPUBuffer::mapAsync).
  auto context =
      async::RuntimeContext::getOrCreate(runtime, _async->instance());
  return context->postTask([device](
                               const async::AsyncTaskHandle::ResolveFunction
                                   &resolve,
                               const async::AsyncTaskHandle::RejectFunction
                                   &reject) {
    return device.PopErrorScope(
        wgpu::CallbackMode::AllowSpontaneous,
        [resolve, reject](wgpu::PopErrorScopeStatus status,
                          wgpu::ErrorType type, wgpu::StringView message) {
          if (status == wgpu::PopErrorScopeStatus::Error ||
              status == wgpu::PopErrorScopeStatus::CallbackCancelled) {
            reject(NamedError("OperationError",
                              message.length
                                  ? std::string(message.data, message.length)
                                  : "GPUDevice.popErrorScope() failed"));
            return;
          }

          std::string messageString =
              message.length ? std::string(message.data, message.length) : "";

          switch (type) {
          case wgpu::ErrorType::NoError:
            resolve([](jsi::Runtime &runtime) mutable {
              return jsi::Value::null();
            });
            break;
          case wgpu::ErrorType::Validation: {
            auto error = std::make_shared<GPUValidationError>(messageString);
            resolve([error](jsi::Runtime &runtime) mutable {
              return JSIConverter<std::shared_ptr<GPUValidationError>>::toJSI(
                  runtime, error);
            });
            break;
          }
          case wgpu::ErrorType::OutOfMemory: {
            auto error = std::make_shared<GPUOutOfMemoryError>(messageString);
            resolve([error](jsi::Runtime &runtime) mutable {
              return JSIConverter<std::shared_ptr<GPUOutOfMemoryError>>::toJSI(
                  runtime, error);
            });
            break;
          }
          case wgpu::ErrorType::Internal:
          case wgpu::ErrorType::Unknown: {
            auto error = std::make_shared<GPUInternalError>(messageString);
            resolve([error](jsi::Runtime &runtime) mutable {
              return JSIConverter<std::shared_ptr<GPUInternalError>>::toJSI(
                  runtime, error);
            });
            break;
          }
          default:
            reject("Unhandled GPU error type");
            return;
          }
        });
  });
}

std::unordered_set<std::string> GPUDevice::getFeatures() {
  wgpu::SupportedFeatures supportedFeatures;
  _instance.GetFeatures(&supportedFeatures);
  std::unordered_set<std::string> result;
  for (size_t i = 0; i < supportedFeatures.featureCount; ++i) {
    std::string name;
    convertEnumToJSUnion(supportedFeatures.features[i], &name);
    result.insert(name);
  }
  return result;
}

jsi::Value GPUDevice::getLost(jsi::Runtime &runtime,
                              const jsi::Object &wrapper) {
  // The promise is cached on the wrapper, not natively: a strong native
  // reference would be a GC root, keeping the promise's .then reactions (and
  // anything they capture, e.g. a whole three.js renderer) alive forever
  // (issue #445).
  auto cached = wrapper.getProperty(runtime, kLostPromiseProp);
  if (cached.isObject()) {
    return cached;
  }

  auto promiseCtor = runtime.global().getPropertyAsObject(runtime, "Promise");

  std::shared_ptr<GPUDeviceLostInfo> settledInfo;
  {
    std::lock_guard<std::mutex> lock(_lostMutex);
    if (_lostSettled) {
      settledInfo = _lostInfo;
    }
  }

  jsi::Value promiseValue;
  if (settledInfo) {
    auto info = JSIConverter<std::shared_ptr<GPUDeviceLostInfo>>::toJSI(
        runtime, settledInfo);
    promiseValue = promiseCtor.getPropertyAsFunction(runtime, "resolve")
                       .callWithThis(runtime, promiseCtor, info);
  } else {
    // new Promise(executor): the executor runs synchronously inside the
    // constructor call, capturing the resolve function.
    auto capturedResolve = std::make_shared<jsi::Value>();
    auto executor = jsi::Function::createFromHostFunction(
        runtime, jsi::PropNameID::forUtf8(runtime, "lostExecutor"), 2,
        [capturedResolve](jsi::Runtime &rt, const jsi::Value & /*thisVal*/,
                          const jsi::Value *args, size_t count) -> jsi::Value {
          if (count > 0) {
            *capturedResolve = jsi::Value(rt, args[0]);
          }
          return jsi::Value::undefined();
        });
    auto promiseObj = promiseCtor.asFunction(runtime)
                          .callAsConstructor(runtime, executor)
                          .getObject(runtime);

    // Stash the resolve function on the promise itself so the GC traces it as
    // part of the promise graph.
    defineHiddenProperty(runtime, promiseObj, kLostResolveProp,
                         *capturedResolve);

    // Register a WEAK reference so notifyDeviceLost() can settle the promise
    // if it is still alive, on the thread of the runtime that read it,
    // through that runtime's context (see RuntimeContext::post).
    bool settledMeanwhile = false;
    if (_async) {
      auto context =
          async::RuntimeContext::getOrCreate(runtime, _async->instance());
      std::lock_guard<std::mutex> lock(_lostMutex);
      if (_lostSettled) {
        // The device was lost between the check above and now.
        settledMeanwhile = true;
        settledInfo = _lostInfo;
      } else {
        _lostPromises.push_back(
            PendingLostPromise{jsi::WeakObject(runtime, promiseObj), context});
      }
    }
    if (settledMeanwhile) {
      auto resolveFn =
          promiseObj.getPropertyAsFunction(runtime, kLostResolveProp);
      resolveFn.call(runtime,
                     JSIConverter<std::shared_ptr<GPUDeviceLostInfo>>::toJSI(
                         runtime, settledInfo));
    }
    promiseValue = jsi::Value(runtime, promiseObj);
  }

  defineHiddenProperty(runtime, wrapper, kLostPromiseProp, promiseValue);
  return promiseValue;
}

void GPUDevice::warnForeignListener(jsi::Runtime &runtime,
                                    const std::string &member) {
  if (_warnedForeignListener.exchange(true)) {
    return;
  }
  try {
    Logger::warnToJavascriptConsole(
        runtime, "[WebGPU] GPUDevice." + member +
                     " was used on a runtime other than the one the device "
                     "was created on: device events are only delivered there, "
                     "so this listener will never be called. Add it on the "
                     "runtime that created the device.");
  } catch (const jsi::JSIException &) {
    // A runtime without a console (a bare worklet runtime).
  }
}

void GPUDevice::addEventListener(jsi::Runtime &runtime, std::string type,
                                 jsi::Object callback, bool once) {
  // The context belongs to the runtime that requested the device, even
  // while another runtime is unboxing the same device on a different thread.
  if (&runtime != &_async->runtime()) {
    warnForeignListener(runtime, "addEventListener(\"" + type + "\")");
    return;
  }
  std::lock_guard<std::mutex> lock(_listenersMutex);
  auto &listeners = _eventListeners[type];
  for (const auto &listener : listeners) {
    if (!listener->isHandler &&
        jsi::Object::strictEquals(runtime, *listener->callback, callback)) {
      return;
    }
  }
  listeners.push_back(std::make_shared<EventListener>(EventListener{
      std::make_shared<jsi::Object>(std::move(callback)), false, once}));
}

void GPUDevice::removeEventListener(jsi::Runtime &runtime,
                                    const std::string &type,
                                    const jsi::Object &callback) {
  // Every listener is a function of the creation runtime (see
  // addEventListener): another runtime has none to remove.
  if (&runtime != &_async->runtime()) {
    return;
  }
  // Released after the lock.
  std::shared_ptr<EventListener> removed;
  {
    std::lock_guard<std::mutex> lock(_listenersMutex);
    auto it = _eventListeners.find(type);
    if (it == _eventListeners.end()) {
      return;
    }
    auto &listeners = it->second;
    for (auto listener = listeners.begin(); listener != listeners.end();
         ++listener) {
      if (!(*listener)->isHandler &&
          jsi::Object::strictEquals(runtime, *(*listener)->callback,
                                    callback)) {
        removed = std::move(*listener);
        listeners.erase(listener);
        break;
      }
    }
  }
}

jsi::Value GPUDevice::getOnUncapturedError(jsi::Runtime &runtime) {
  if (&runtime != &_async->runtime()) {
    return jsi::Value::null();
  }
  std::lock_guard<std::mutex> lock(_listenersMutex);
  for (const auto &listener : _eventListeners["uncapturederror"]) {
    if (listener->isHandler) {
      return jsi::Value(runtime, *listener->callback);
    }
  }
  return jsi::Value::null();
}

void GPUDevice::setOnUncapturedError(jsi::Runtime &runtime,
                                     const jsi::Value &value) {
  // Anything but a function removes the handler.
  std::shared_ptr<jsi::Object> callback;
  if (value.isObject()) {
    auto object = value.getObject(runtime);
    if (object.isFunction(runtime)) {
      callback = std::make_shared<jsi::Object>(std::move(object));
    }
  }
  if (&runtime != &_async->runtime()) {
    if (callback) {
      warnForeignListener(runtime, "onuncapturederror");
    }
    return;
  }
  // Released after the lock.
  std::shared_ptr<EventListener> removed;
  {
    std::lock_guard<std::mutex> lock(_listenersMutex);
    auto &listeners = _eventListeners["uncapturederror"];
    auto handler =
        std::find_if(listeners.begin(), listeners.end(),
                     [](const auto &listener) { return listener->isHandler; });
    if (handler == listeners.end()) {
      if (callback) {
        listeners.push_back(std::make_shared<EventListener>(
            EventListener{std::move(callback), true}));
      }
    } else if (callback) {
      // Swapped, so that the previous one is released after the lock too.
      std::swap((*handler)->callback, callback);
    } else {
      removed = std::move(*handler);
      listeners.erase(handler);
    }
  }
}

GPUDevice::MemoryUsage GPUDevice::getMemoryUsage() {
  // Both lock the device around the read when it synchronizes itself (the
  // default), and expect the thread of its runtime otherwise.
  const auto estimate =
      dawn::native::ComputeEstimatedMemoryUsageInfo(_instance.Get());
  const auto allocator = dawn::native::GetAllocatorMemoryInfo(_instance.Get());
  MemoryUsage usage;
  usage.textures = estimate.texturesUsage;
  usage.buffers = estimate.buffersUsage;
  usage.msaaTextures = estimate.msaaTexturesUsage;
  usage.depthStencilTextures = estimate.depthStencilTexturesUsage;
  usage.allocated = allocator.totalAllocatedMemory;
  usage.used = allocator.totalUsedMemory;
  return usage;
}

void GPUDevice::notifyUncapturedError(wgpu::ErrorType type,
                                      std::string message) {
  // Dawn reports an uncaptured error from whichever thread detects it. The
  // listeners run on the thread of the runtime the device was created on,
  // through its context (see RuntimeContext::post).
  if (!_async) {
    return;
  }
  auto self = shared_from_this();
  _async->post(
      [self, type, message = std::move(message)](jsi::Runtime &runtime) {
        self->deliverUncapturedError(runtime, type, message);
      });
}

void GPUDevice::deliverUncapturedError(jsi::Runtime &runtime,
                                       wgpu::ErrorType type,
                                       const std::string &message) {
  // The listeners as they are now, copied out of the lock: a listener may add
  // or remove listeners, itself included. All are functions of this runtime
  // (see addEventListener).
  std::vector<std::shared_ptr<EventListener>> listeners;
  {
    std::lock_guard<std::mutex> lock(_listenersMutex);
    auto it = _eventListeners.find("uncapturederror");
    if (it != _eventListeners.end()) {
      listeners = it->second;
    }
  }
  if (listeners.empty()) {
    return;
  }
  // What to call for a listener, null when it no longer listens: one removed by
  // a listener called before it is not called, as on an EventTarget, and the
  // event handler may have been set to another function. One added with `once`
  // stops listening here, before it is called.
  const auto callbackOf = [this](const std::shared_ptr<EventListener> &listener)
      -> std::shared_ptr<jsi::Object> {
    std::lock_guard<std::mutex> lock(_listenersMutex);
    auto &current = _eventListeners["uncapturederror"];
    auto it = std::find(current.begin(), current.end(), listener);
    if (it == current.end()) {
      return nullptr;
    }
    // `listeners` still holds it: nothing is released under the lock.
    if (listener->once) {
      current.erase(it);
    }
    return listener->callback;
  };

  // Create the appropriate error object based on type
  GPUErrorVariant error;
  switch (type) {
  case wgpu::ErrorType::Validation:
    error = std::make_shared<GPUValidationError>(message);
    break;
  case wgpu::ErrorType::OutOfMemory:
    error = std::make_shared<GPUOutOfMemoryError>(message);
    break;
  case wgpu::ErrorType::Internal:
  case wgpu::ErrorType::Unknown:
  default:
    error = std::make_shared<GPUInternalError>(message);
    break;
  }

  // Create the event object
  auto event = std::make_shared<GPUUncapturedErrorEvent>(std::move(error));
  auto eventValue =
      JSIConverter<std::shared_ptr<GPUUncapturedErrorEvent>>::toJSI(runtime,
                                                                    event);

  // Call all registered listeners, with the device as `this` (or the object
  // itself for one with a handleEvent method)
  auto thisValue =
      JSIConverter<std::shared_ptr<GPUDevice>>::toJSI(
          runtime, std::static_pointer_cast<GPUDevice>(shared_from_this()))
          .getObject(runtime);
  for (const auto &listener : listeners) {
    auto callback = callbackOf(listener);
    if (!callback) {
      continue;
    }
    try {
      if (callback->isFunction(runtime)) {
        callback->getFunction(runtime).callWithThis(runtime, thisValue,
                                                    eventValue);
      } else {
        // An EventListener object, whose method is looked up at each event.
        callback->getPropertyAsFunction(runtime, "handleEvent")
            .callWithThis(runtime, *callback, eventValue);
      }
    } catch (const std::exception &e) {
      // Log but don't throw - we don't want one listener to break others
      fprintf(stderr, "Error in uncapturederror listener: %s\n", e.what());
    }
  }
}

} // namespace rnwgpu
