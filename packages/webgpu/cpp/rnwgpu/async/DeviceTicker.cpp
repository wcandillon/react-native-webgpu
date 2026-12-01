#include "DeviceTicker.h"

#include <atomic>
#include <cstring>
#include <memory>
#include <utility>

#include "dawn/native/DawnNative.h"

#include "RuntimeContext.h"

namespace rnwgpu::async {

namespace {

bool hasToggle(const wgpu::Device &device, const char *name) {
  for (const char *toggle : dawn::native::GetTogglesUsed(device.Get())) {
    if (std::strcmp(toggle, name) == 0) {
      return true;
    }
  }
  return false;
}

} // namespace

DeviceTicker::DeviceTicker(wgpu::Device device,
                           std::weak_ptr<RuntimeContext> context, bool owned)
    : _device(std::move(device)), _context(std::move(context)), _owned(owned),
      _synchronized(
          _device.HasFeature(wgpu::FeatureName::ImplicitDeviceSynchronization)),
      _spontaneous(hasToggle(_device, "spontaneous_queue_events")) {}

std::shared_ptr<void> DeviceTicker::operationStarted() {
  if (_spontaneous) {
    return nullptr;
  }
  if (_synchronized) {
    return DawnEventPump::shared().operationStarted({_device.Get(), nullptr},
                                                    poll());
  }
  auto context = _context.lock();
  if (context == nullptr) {
    // The runtime that could tick the device is gone, and its promises with
    // it.
    return nullptr;
  }
  return DawnEventPump::shared().operationStarted(
      {_device.Get(), context.get()}, poll());
}

void DeviceTicker::workSubmitted() {
  if (!_owned) {
    return;
  }
  if (_synchronized) {
    DawnEventPump::shared().workSubmitted({_device.Get(), nullptr}, poll());
    return;
  }
  if (auto context = _context.lock()) {
    DawnEventPump::shared().workSubmitted({_device.Get(), context.get()},
                                          poll());
  }
}

const DawnEventPump::Poll &DeviceTicker::poll() {
  std::call_once(_pollOnce, [this] {
    if (_synchronized) {
      _poll = [device = _device]() {
        return dawn::native::DeviceTick(device.Get());
      };
      return;
    }
    // The tick is the runtime thread's to make, so the pump posts it there:
    // one at a time, so that a busy runtime does not find a pile of them,
    // and without waking a runtime that polls its mailbox, which is polling
    // already while it awaits a promise. What Dawn answers there is not
    // waited for: the poll says there is work left, and the lazy polls
    // after a submit are all made, a handful of them. The poll holds this
    // ticker, and its device, weakly: their last reference must go on the
    // runtime's thread, not on the pump's.
    auto posted = std::make_shared<std::atomic<bool>>(false);
    _poll = [weak = weak_from_this(), weakContext = _context, posted]() {
      auto context = weakContext.lock();
      if (context == nullptr || weak.expired()) {
        return false;
      }
      if (posted->exchange(true, std::memory_order_acq_rel)) {
        return true;
      }
      context->post(
          [weak, posted](jsi::Runtime &) {
            posted->store(false, std::memory_order_release);
            if (auto self = weak.lock()) {
              dawn::native::DeviceTick(self->_device.Get());
            }
          },
          RuntimeContext::Wake::No);
      return true;
    };
  });
  return _poll;
}

} // namespace rnwgpu::async
