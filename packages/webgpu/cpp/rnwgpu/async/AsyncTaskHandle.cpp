#include "AsyncTaskHandle.h"

#include <memory>
#include <string>
#include <utility>

#include <ReactCommon/CallInvoker.h>

#include "Promise.h"
#include "RuntimeContext.h"

namespace rnwgpu::async {

using Action = std::function<void(jsi::Runtime &, rnwgpu::Promise &)>;

struct AsyncTaskHandle::State
    : public std::enable_shared_from_this<AsyncTaskHandle::State> {
  explicit State(std::shared_ptr<RuntimeContext> context)
      : context(std::move(context)) {}

  void settle(Action action);
  void attachPromise(const std::shared_ptr<rnwgpu::Promise> &promise);
  void schedule(Action action);

  ResolveFunction createResolveFunction();
  RejectFunction createRejectFunction();

  std::shared_ptr<rnwgpu::Promise> currentPromise();

  std::mutex mutex;
  std::shared_ptr<RuntimeContext> context;
  std::shared_ptr<rnwgpu::Promise> promise;
  std::optional<Action> pendingAction;
  bool settled = false;
  std::shared_ptr<State> keepAlive;
};

// MARK: - State helpers

void AsyncTaskHandle::State::settle(Action action) {
  std::optional<Action> actionToSchedule;

  {
    std::lock_guard<std::mutex> lock(mutex);
    if (settled) {
      return;
    }
    settled = true;

    if (promise) {
      actionToSchedule = std::move(action);
    } else {
      pendingAction = std::move(action);
    }
  }

  if (actionToSchedule.has_value()) {
    schedule(std::move(*actionToSchedule));
  }
}

void AsyncTaskHandle::State::attachPromise(
    const std::shared_ptr<rnwgpu::Promise> &newPromise) {
  std::optional<Action> actionToSchedule;
  {
    std::lock_guard<std::mutex> lock(mutex);
    promise = newPromise;
    keepAlive = shared_from_this();
    if (pendingAction.has_value()) {
      actionToSchedule = std::move(pendingAction);
      pendingAction.reset();
    }
  }

  if (actionToSchedule.has_value()) {
    schedule(std::move(*actionToSchedule));
  }
}

void AsyncTaskHandle::State::schedule(Action action) {
  auto promiseRef = currentPromise();
  if (!promiseRef) {
    return;
  }

  if (!context) {
    // No context (shouldn't happen): best-effort inline settle.
    action(promiseRef->runtime, *promiseRef);
    std::lock_guard<std::mutex> lock(mutex);
    keepAlive.reset();
    return;
  }

  // Any thread here: the settle (the only JSI-touching work) runs on the
  // owning runtime's thread, however the context reaches it. A settle that
  // throws (a value factory that cannot make its value, say) rejects the
  // promise rather than leaving it pending, and ends the operation all the
  // same, so that a runtime polling its mailbox stops.
  auto self = shared_from_this();
  context->post([self, action = std::move(action),
                 promiseRef](jsi::Runtime &runtime) mutable {
    try {
      action(runtime, *promiseRef);
    } catch (const jsi::JSError &error) {
      try {
        // The JS error itself (a RangeError for a typed array too large,
        // say), name and stack kept.
        promiseRef->reject(error);
      } catch (...) {
        // Rejected already, or the runtime refused: nothing more to do.
      }
    } catch (const NamedError &error) {
      try {
        promiseRef->reject(error);
      } catch (...) {
        // Rejected already, or the runtime refused: nothing more to do.
      }
    } catch (const std::exception &error) {
      try {
        promiseRef->reject(error.what());
      } catch (...) {
        // Rejected already, or the runtime refused: nothing more to do.
      }
    }
    if (self->context) {
      self->context->onTaskSettled();
    }
    std::lock_guard<std::mutex> lock(self->mutex);
    self->keepAlive.reset();
  });
}

AsyncTaskHandle::ResolveFunction
AsyncTaskHandle::State::createResolveFunction() {
  auto weakSelf = std::weak_ptr<State>(shared_from_this());
  return [weakSelf](ValueFactory factory) {
    if (auto self = weakSelf.lock()) {
      ValueFactory resolvedFactory =
          factory ? std::move(factory) : [](jsi::Runtime &runtime) {
            return jsi::Value::undefined();
          };
      self->settle(
          [factory = std::move(resolvedFactory)](
              jsi::Runtime &runtime, rnwgpu::Promise &promise) mutable {
            auto value = factory(runtime);
            promise.resolve(std::move(value));
          });
    }
  };
}

AsyncTaskHandle::RejectFunction AsyncTaskHandle::State::createRejectFunction() {
  auto weakSelf = std::weak_ptr<State>(shared_from_this());
  return [weakSelf](NamedError reason) {
    if (auto self = weakSelf.lock()) {
      self->settle([reason = std::move(reason)](jsi::Runtime & /*runtime*/,
                                                rnwgpu::Promise &promise) {
        promise.reject(reason);
      });
    }
  };
}

std::shared_ptr<rnwgpu::Promise> AsyncTaskHandle::State::currentPromise() {
  std::lock_guard<std::mutex> lock(mutex);
  return promise;
}

// MARK: - AsyncTaskHandle

AsyncTaskHandle::AsyncTaskHandle() = default;

AsyncTaskHandle::AsyncTaskHandle(std::shared_ptr<State> state)
    : _state(std::move(state)) {}

bool AsyncTaskHandle::valid() const { return _state != nullptr; }

AsyncTaskHandle
AsyncTaskHandle::create(const std::shared_ptr<RuntimeContext> &context) {
  auto state = std::make_shared<State>(context);
  state->keepAlive = state;
  return AsyncTaskHandle(std::move(state));
}

AsyncTaskHandle::ResolveFunction
AsyncTaskHandle::createResolveFunction() const {
  if (!_state) {
    return [](ValueFactory) {};
  }
  return _state->createResolveFunction();
}

AsyncTaskHandle::RejectFunction AsyncTaskHandle::createRejectFunction() const {
  if (!_state) {
    return [](NamedError) {};
  }
  return _state->createRejectFunction();
}

void AsyncTaskHandle::attachPromise(
    const std::shared_ptr<rnwgpu::Promise> &promise) const {
  if (_state) {
    _state->attachPromise(promise);
  }
}

} // namespace rnwgpu::async
