#pragma once

#include <atomic>
#include <cstddef>
#include <exception>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>

#include <jsi/jsi.h>

#include "AsyncTaskHandle.h"

#include "webgpu/webgpu_cpp.h"

namespace jsi = facebook::jsi;

namespace facebook::react {
class CallInvoker;
} // namespace facebook::react

namespace rnwgpu::async {

class DeviceTicker;

/**
 * How asynchronous WebGPU operations get back to the JS runtime that
 * requested them. One per (JS runtime, Dawn instance), made on first use and
 * kept in the runtime's runtimeData, so that it lives exactly as long as the
 * runtime. A runtime usually has one, for the shared WebGPURuntime instance;
 * a device passed to importDevice() can live on another instance, which then
 * gets a context of its own.
 *
 * Completion: nothing waits in Dawn (see DawnEventPump for why). Dawn
 * operations are registered with CallbackMode::AllowSpontaneous, so that Dawn
 * runs their callback as soon as it learns that they are done, on whichever
 * thread that is: here in postTask() when the operation is complete already
 * or once its commands are flushed, a Dawn worker (a pipeline compiled), the
 * thread Metal reports a command buffer's completion on, or any thread that
 * ticks the device, which a submit does. Where nothing reports the GPU's
 * completions (Vulkan), the operation's device is ticked until the callback
 * has run (see DeviceTicker).
 *
 * Settling: a callback runs on any of those threads, possibly inside a call
 * into Dawn and with Dawn's device lock held (or wherever a non-Dawn
 * operation finishes, see GPUQueue::drawElementImageToTexture), so it never
 * touches JSI nor Dawn; it hands a settle action to post(), which runs it on
 * the runtime's own thread. Promises settle in the order their operations
 * complete. How depends on the runtime:
 *
 * - The main React Native runtime: its CallInvoker (registerMainRuntime).
 * - Any other runtime (the Reanimated UI runtime, createWorkletRuntime, a
 *   Vision Camera frame processor, a runtime without worklets'
 *   `__RUNTIME_KIND` marker that is not the main one): nothing posts to it
 *   from native, but the runtime has a setTimeout. Actions go into a
 *   mailbox, and a timer armed on the runtime itself when an operation
 *   starts (postTask runs on that thread) drains the mailbox, re-arming
 *   itself while an operation is outstanding. The runtime polls its mailbox
 *   meanwhile, which lasts only as long as the operations do, and never
 *   waits for the main JS thread: on the UI runtime the timer is one frame
 *   of worklets' requestAnimationFrame. A spontaneous event (device.lost,
 *   an uncaptured error) posted while nothing is outstanding is delivered
 *   with the next operation.
 * - The Reanimated UI runtime, ahead of its timer: through the main
 *   runtime, where `__webgpuScheduleOnUI` (installed by
 *   registerWebGPUForReanimated) hands a native function to worklets'
 *   scheduleOnUI, which drains the mailbox on the UI runtime right away
 *   (wakeUI). Best effort, and what delivers a spontaneous event there
 *   while nothing is outstanding; a busy main JS thread only delays this
 *   wake, never the timer.
 *
 * A runtime nothing can settle on gets no promise at all: postTask() throws,
 * rather than handing out one that never settles. That is the main runtime
 * without its CallInvoker (see canSettle), and any other runtime without a
 * setTimeout (see armTick).
 *
 * The runtime owns its context; the functions handed to its setTimeout and
 * to worklets only borrow it (weak_ptr), so that a wake or a tick left queued
 * when the runtime goes away finds nothing to do, and a wake that worklets
 * runs on a UI runtime created since (a reload) drains nothing there.
 *
 * Threading contract: postTask() runs on the runtime's thread (it is the
 * entry point of every async method, called with the calling runtime, see
 * GPUBuffer::mapAsync); post() runs on any thread.
 */
class RuntimeContext : public std::enable_shared_from_this<RuntimeContext> {
public:
  using TaskCallback = std::function<std::optional<wgpu::Future>(
      const AsyncTaskHandle::ResolveFunction &,
      const AsyncTaskHandle::RejectFunction &)>;
  using Job = std::function<void(jsi::Runtime &)>;

  RuntimeContext(jsi::Runtime &runtime, wgpu::Instance instance);

  // The calling runtime's context for `instance`, created on first use and
  // kept in the runtime's runtimeData for the runtime's lifetime.
  static std::shared_ptr<RuntimeContext>
  getOrCreate(jsi::Runtime &runtime, const wgpu::Instance &instance);

  // Register the main JS runtime and its CallInvoker: how the main runtime
  // is reached, and the way to the UI runtime. Called once from
  // RNWebGPUManager on install.
  static void
  registerMainRuntime(jsi::Runtime *runtime,
                      std::shared_ptr<facebook::react::CallInvoker> invoker);

  // What reaches a runtime from native code, for code other than promises
  // (see AnimationFrames): the main runtime, through mainInvoker(); the
  // Reanimated UI runtime; any other runtime, through its own timers.
  enum class RuntimeKind { Main, UI, Other };
  static RuntimeKind runtimeKindOf(jsi::Runtime &runtime);
  // The main runtime's CallInvoker, null before it is registered.
  static std::shared_ptr<facebook::react::CallInvoker> mainInvoker();

  // The wgpu::Instance served by this context on its owning runtime.
  const wgpu::Instance &instance() const { return _instance; }

  // The runtime this context belongs to. Safe for pointer-identity checks from
  // any thread; only touch JSI through it on the runtime's own thread.
  jsi::Runtime &runtime() const { return _runtime; }

  // Starts an asynchronous operation whose promise settles on this runtime:
  // `callback` gets the resolve and reject functions, starts the work, and
  // returns its Dawn future, if the work is Dawn's. Dawn is asked about the
  // future once, here (see complete), and `ticker`, the one of the
  // operation's device, has the device asked from then on until one of the
  // two functions is called. It may be left out for work that is complete as
  // soon as it is started (requestAdapter, popErrorScope) and for work that
  // is not Dawn's. Called on the runtime's thread. Throws when nothing could
  // settle the promise (see canSettle).
  AsyncTaskHandle postTask(const TaskCallback &callback,
                           const std::shared_ptr<DeviceTicker> &ticker = {});

  // Whether a job posted here reaches the runtime at all: false on the main
  // runtime before its CallInvoker is registered.
  bool canSettle() const;

  // Whether a posted job is worth waking the runtime for, ahead of what it
  // does by itself. Only the UI runtime knows the difference (see wakeUI):
  // the main runtime is always reached at once, the others only poll.
  enum class Wake { Yes, No };

  // Runs `job` on this runtime's thread, later, with the runtime. Any thread.
  void post(Job job, Wake wake = Wake::Yes);

  // Invoked by a settle action once it has run, on the runtime's thread.
  void onTaskSettled();

private:
  enum class Kind { Main, UI, Mailbox };

  static jsi::UUID runtimeDataUUID();
  static Kind kindOf(jsi::Runtime &runtime);

  // Asks Dawn about `future` without waiting, and returns whether it is
  // complete, its callback run. Dawn submits the commands the future waits
  // for on the way (the clear of a buffer mapped for the first time, say),
  // which nothing else would. On the runtime's thread.
  bool complete(wgpu::Future future);

  // False when no tick can run on the runtime: it has no setTimeout, or
  // calling it threw.
  bool armTick(jsi::Runtime &runtime);
  std::exception_ptr drainMailbox(jsi::Runtime &runtime);
  void wakeUI();

  jsi::Runtime &_runtime;
  wgpu::Instance _instance;
  const Kind _kind;
  // The mailbox and its timer (Kind::UI and Kind::Mailbox).
  std::atomic<std::size_t> _outstanding{0};
  std::atomic<bool> _tickArmed{false};
  std::mutex _mailboxMutex;
  std::vector<Job> _mailbox;
  // A wake through __webgpuScheduleOnUI not run yet (Kind::UI).
  std::atomic<bool> _wakePending{false};
};

} // namespace rnwgpu::async
