#pragma once

#include <memory>
#include <mutex>

#include "webgpu/webgpu_cpp.h"

#include "DawnEventPump.h"

namespace rnwgpu::async {

class RuntimeContext;

/**
 * Has one device asked about its work (see DawnEventPump for why and when):
 * what a poll of that device is, and which thread makes it. Made with the
 * device's wrapper and shared with what starts asynchronous work on it (its
 * queue, its buffers), which keeps the device alive with them, as in Dawn's
 * Node binding.
 *
 * A poll is a tick of the device (dawn::native::DeviceTick), which never
 * waits:
 *
 * - On the pump's thread when Dawn locks the device itself
 *   (ImplicitDeviceSynchronization, the default).
 * - On the thread of the runtime the device was made on otherwise, the only
 *   one that may use it: the pump posts the tick there, one at a time.
 *
 * Which devices are polled:
 *
 * - While an operation is awaited (operationStarted): any device whose queue
 *   events do not complete by themselves, this library's or an imported one.
 *   Dawn tells with the device's spontaneous_queue_events toggle, which only
 *   Metal sets today: nothing polls for a promise there.
 * - After a submit (workSubmitted): the devices this library made, on every
 *   backend. An imported device is its owner's to keep tidy.
 */
class DeviceTicker : public std::enable_shared_from_this<DeviceTicker> {
public:
  // `context`: the runtime the device's wrapper was made on. `owned`: whether
  // this library made the device (requestDevice), rather than imported it.
  DeviceTicker(wgpu::Device device, std::weak_ptr<RuntimeContext> context,
               bool owned);

  // An operation someone awaits is in flight on the device, its Dawn callback
  // not run yet. The device is polled until the returned token goes; null
  // when nothing needs to poll for it. Throws when a poll is needed and no
  // thread could be had to make it. Any thread that may use the device.
  [[nodiscard]] std::shared_ptr<void> operationStarted();

  // queue.submit(): once nothing else is submitted for a while, the device
  // is polled until Dawn has nothing left on it. Any thread.
  void workSubmitted();

private:
  // A poll of the device, made once: the pump copies it when it does not
  // know the device yet.
  const DawnEventPump::Poll &poll();

  wgpu::Device _device;
  std::weak_ptr<RuntimeContext> _context;
  const bool _owned;
  // Dawn locks the device itself: any thread may tick it.
  const bool _synchronized;
  // The device's queue events complete without anyone asking.
  const bool _spontaneous;
  std::once_flag _pollOnce;
  DawnEventPump::Poll _poll;
};

} // namespace rnwgpu::async
