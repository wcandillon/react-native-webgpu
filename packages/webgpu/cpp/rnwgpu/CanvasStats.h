#pragma once

#include <chrono>
#include <cstdint>
#include <optional>

#include "webgpu/webgpu_cpp.h"

namespace rnwgpu {

// All times are monotonic milliseconds. The surface registry binds the canvas
// id to its SurfaceInfo on the first context request or native surface attach,
// whichever comes first. Reconfiguring or replacing the window keeps it.
inline double canvasTimeMs() {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

struct CanvasFrameStats {
  double startedAt = canvasTimeMs();
  std::optional<double> timeToFirstFrame;
  uint64_t presented = 0;
  uint64_t acquired = 0;
  uint64_t offscreenAcquisitions = 0;
  uint64_t acquireFailures = 0;
  uint64_t presentFailures = 0;
  double totalAcquisitionTime = 0;
  double totalPresentationTime = 0;

  enum class Acquisition { Surface, Offscreen, SurfaceFailure };

  void onAcquire(Acquisition source, double duration) {
    acquired++;
    totalAcquisitionTime += duration;
    if (source != Acquisition::Surface) {
      offscreenAcquisitions++;
    }
    if (source == Acquisition::SurfaceFailure) {
      acquireFailures++;
    }
  }

  void onPresent(wgpu::Status status, double start, double end) {
    totalPresentationTime += end - start;
    if (status != wgpu::Status::Success) {
      presentFailures++;
      return;
    }
    if (!timeToFirstFrame) {
      timeToFirstFrame = end - startedAt;
    }
    presented++;
  }
};

// Copy only values under the surface lock. Building the JS snapshot takes
// neither a lock nor a reference to any Dawn object.
struct CanvasStats {
  double timestamp = canvasTimeMs();
  CanvasFrameStats frames;
  uint32_t width = 0;
  uint32_t height = 0;
  wgpu::TextureFormat format = wgpu::TextureFormat::Undefined;
  bool attached = false;
};

} // namespace rnwgpu
