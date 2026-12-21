#include <gtest/gtest.h>

#include "CanvasStats.h"

namespace {

using rnwgpu::CanvasFrameStats;
using Acquisition = CanvasFrameStats::Acquisition;

TEST(CanvasStats, DistinguishesDetachedFromFailedSurfaceAcquisitions) {
  CanvasFrameStats frames;
  frames.onAcquire(Acquisition::Offscreen, 0.5);
  frames.onAcquire(Acquisition::SurfaceFailure, 3);
  frames.onAcquire(Acquisition::Surface, 0.25);
  EXPECT_EQ(frames.acquired, 3u);
  EXPECT_EQ(frames.offscreenAcquisitions, 2u);
  EXPECT_EQ(frames.acquireFailures, 1u);
  EXPECT_EQ(frames.totalAcquisitionTime, 3.75);
  EXPECT_FALSE(frames.timeToFirstFrame);
}

TEST(CanvasStats, TimesFailuresButOnlySuccessfulPresentsSetTheFirstFrame) {
  CanvasFrameStats frames;
  frames.startedAt = 100;
  frames.onPresent(wgpu::Status::Error, 102, 103);
  EXPECT_EQ(frames.presentFailures, 1u);
  EXPECT_EQ(frames.presented, 0u);
  EXPECT_FALSE(frames.timeToFirstFrame);
  EXPECT_EQ(frames.totalPresentationTime, 1);

  frames.onPresent(wgpu::Status::Success, 110, 110.5);
  frames.onPresent(wgpu::Status::Success, 125, 127);
  EXPECT_EQ(frames.presentFailures, 1u);
  EXPECT_EQ(frames.presented, 2u);
  EXPECT_EQ(frames.timeToFirstFrame, 10.5);
  EXPECT_EQ(frames.totalPresentationTime, 3.5);
}

} // namespace
