#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <thread>

#include "DawnEventPump.h"

namespace {

using rnwgpu::DawnEventPump;
using std::chrono::microseconds;
using std::chrono::milliseconds;

using Policy = DawnEventPump::Policy;
using Source = DawnEventPump::Source;

int deviceA = 0;
int deviceB = 0;
const Source kA{&deviceA, nullptr};
const Source kB{&deviceB, nullptr};

// Polls every millisecond while an operation is awaited, and lazily every
// `idle` after work nobody awaits.
Policy fastPolicy(milliseconds idle = milliseconds(10),
                  milliseconds linger = milliseconds(10)) {
  Policy policy;
  for (auto &step : policy.awaited) {
    step.interval = milliseconds(1);
  }
  policy.idle.fill(idle);
  policy.linger = linger;
  return policy;
}

template <typename Predicate>
bool eventually(Predicate predicate,
                milliseconds timeout = milliseconds(5000)) {
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  while (!predicate()) {
    if (std::chrono::steady_clock::now() > deadline) {
      return false;
    }
    std::this_thread::sleep_for(microseconds(200));
  }
  return true;
}

// The number of polls once they have stopped coming, or -1 when they keep
// coming for longer than `timeout`.
int settled(const std::atomic<int> &polls,
            milliseconds quiet = milliseconds(60),
            milliseconds timeout = milliseconds(5000)) {
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  int last = polls.load();
  while (std::chrono::steady_clock::now() < deadline) {
    std::this_thread::sleep_for(quiet);
    const int now = polls.load();
    if (now == last) {
      return now;
    }
    last = now;
  }
  return -1;
}

TEST(DawnEventPumpPolicy, IntervalFollowsTheSteps) {
  Policy policy;
  policy.awaited = {{
      {milliseconds(1), microseconds(100)},
      {milliseconds(4), microseconds(250)},
      {milliseconds(32), milliseconds(1)},
      {milliseconds(128), milliseconds(2)},
      {DawnEventPump::Duration::max(), milliseconds(4)},
  }};
  EXPECT_EQ(policy.awaitedInterval(milliseconds(0)), microseconds(100));
  EXPECT_EQ(policy.awaitedInterval(microseconds(999)), microseconds(100));
  EXPECT_EQ(policy.awaitedInterval(milliseconds(1)), microseconds(250));
  EXPECT_EQ(policy.awaitedInterval(milliseconds(31)), milliseconds(1));
  EXPECT_EQ(policy.awaitedInterval(milliseconds(100)), milliseconds(2));
  EXPECT_EQ(policy.awaitedInterval(std::chrono::hours(1)), milliseconds(4));
}

TEST(DawnEventPumpPolicy, DefaultsPollLessOftenTheLongerAnOperationLasts) {
  Policy policy;
  auto previous = DawnEventPump::Duration::zero();
  for (const auto &step : policy.awaited) {
    EXPECT_GT(step.interval, previous);
    previous = step.interval;
  }
  EXPECT_EQ(policy.awaited.back().until, DawnEventPump::Duration::max());
  // A render loop submits again before the first lazy poll is due.
  EXPECT_GE(policy.idle.front(), milliseconds(50));
}

TEST(DawnEventPump, PollsWhileAnOperationIsInFlight) {
  DawnEventPump pump(fastPolicy());
  std::atomic<int> polls{0};
  auto operation = pump.operationStarted(kA, [&polls] {
    polls++;
    return true;
  });
  ASSERT_NE(operation, nullptr);
  EXPECT_TRUE(eventually([&polls] { return polls >= 5; }));

  operation.reset();
  const int after = settled(polls);
  std::this_thread::sleep_for(milliseconds(50));
  EXPECT_EQ(polls.load(), after);
}

TEST(DawnEventPump, PollsUntilTheLastOperationIsOver) {
  DawnEventPump pump(fastPolicy());
  std::atomic<int> polls{0};
  auto poll = [&polls] {
    polls++;
    return true;
  };
  auto first = pump.operationStarted(kA, poll);
  auto second = pump.operationStarted(kA, poll);
  EXPECT_TRUE(eventually([&polls] { return polls >= 3; }));

  first.reset();
  const int withOneLeft = polls.load();
  EXPECT_TRUE(eventually([&] { return polls >= withOneLeft + 3; }));

  second.reset();
  const int after = settled(polls);
  std::this_thread::sleep_for(milliseconds(50));
  EXPECT_EQ(polls.load(), after);
}

TEST(DawnEventPump, BacksOffWhileOperationsKeepComing) {
  // An operation that lasts, and short ones started one after the other
  // meanwhile (a readback per frame over long GPU work): the polls go by how
  // long the device has been awaited, not by the latest operation.
  Policy policy = fastPolicy();
  policy.awaited = {{
      {milliseconds(20), milliseconds(1)},
      {milliseconds(40), milliseconds(1)},
      {milliseconds(60), milliseconds(1)},
      {milliseconds(80), milliseconds(1)},
      {DawnEventPump::Duration::max(), milliseconds(25)},
  }};
  DawnEventPump pump(policy);
  std::atomic<int> polls{0};
  auto poll = [&polls] {
    polls++;
    return true;
  };
  auto lasting = pump.operationStarted(kA, poll);
  std::this_thread::sleep_for(milliseconds(150));
  const int before = polls.load();
  for (int i = 0; i < 30; i++) {
    pump.operationStarted(kA, poll).reset();
    std::this_thread::sleep_for(milliseconds(10));
  }
  // About 300 ms: a poll for each of the 30 operations and one every 25 ms,
  // where a poll every millisecond would make about 300.
  EXPECT_LT(polls.load() - before, 100);
}

TEST(DawnEventPump, KeepsThePollOfASourceItKnows) {
  DawnEventPump pump(fastPolicy());
  std::atomic<int> first{0};
  std::atomic<int> second{0};
  auto a = pump.operationStarted(kA, [&first] {
    first++;
    return true;
  });
  auto b = pump.operationStarted(kA, [&second] {
    second++;
    return true;
  });
  EXPECT_TRUE(eventually([&first] { return first >= 5; }));
  EXPECT_EQ(second.load(), 0);
}

TEST(DawnEventPump, PollsEachSource) {
  DawnEventPump pump(fastPolicy());
  std::atomic<int> a{0};
  std::atomic<int> b{0};
  auto operationA = pump.operationStarted(kA, [&a] {
    a++;
    return true;
  });
  auto operationB = pump.operationStarted(kB, [&b] {
    b++;
    return true;
  });
  EXPECT_TRUE(eventually([&] { return a >= 3 && b >= 3; }));

  operationA.reset();
  const int afterA = settled(a);
  const int beforeB = b.load();
  EXPECT_TRUE(eventually([&] { return b >= beforeB + 3; }));
  EXPECT_EQ(a.load(), afterA);
}

TEST(DawnEventPump, PollsLazilyAfterWorkUntilDawnHasNothingLeft) {
  DawnEventPump pump(fastPolicy());
  std::atomic<int> polls{0};
  // Dawn has work left for three polls, then none.
  pump.workSubmitted(kA, [&polls] { return ++polls < 4; });
  EXPECT_TRUE(eventually([&polls] { return polls >= 4; }));
  std::this_thread::sleep_for(milliseconds(100));
  EXPECT_EQ(polls.load(), 4);
}

TEST(DawnEventPump, GivesUpOnWorkThatNeverEnds) {
  Policy policy = fastPolicy(milliseconds(5));
  DawnEventPump pump(policy);
  std::atomic<int> polls{0};
  auto poll = [&polls] {
    polls++;
    return true;
  };
  pump.workSubmitted(kA, poll);
  const int expected = static_cast<int>(policy.idle.size());
  EXPECT_TRUE(eventually([&] { return polls >= expected; }));
  std::this_thread::sleep_for(milliseconds(100));
  EXPECT_EQ(polls.load(), expected);

  // More work starts it over.
  pump.workSubmitted(kA, poll);
  EXPECT_TRUE(eventually([&] { return polls >= 2 * expected; }));
  std::this_thread::sleep_for(milliseconds(100));
  EXPECT_EQ(polls.load(), 2 * expected);
}

TEST(DawnEventPump, DoesNotPollWhileWorkKeepsComing) {
  // A render loop: a submit every 10 ms, the first lazy poll 250 ms after
  // the last one.
  DawnEventPump pump(fastPolicy(milliseconds(250)));
  std::atomic<int> polls{0};
  for (int frame = 0; frame < 40; frame++) {
    pump.workSubmitted(kA, [&polls] {
      polls++;
      return false;
    });
    std::this_thread::sleep_for(milliseconds(10));
  }
  EXPECT_EQ(polls.load(), 0);
  // Then the loop stops, and Dawn is asked once: it has nothing left.
  EXPECT_TRUE(eventually([&polls] { return polls >= 1; }));
  std::this_thread::sleep_for(milliseconds(600));
  EXPECT_EQ(polls.load(), 1);
}

TEST(DawnEventPump, PollsOftenAgainWhenAnOperationFollowsWork) {
  DawnEventPump pump(fastPolicy(milliseconds(2000)));
  std::atomic<int> polls{0};
  auto poll = [&polls] {
    polls++;
    return true;
  };
  pump.workSubmitted(kA, poll);
  auto operation = pump.operationStarted(kA, poll);
  // Far sooner than the lazy poll.
  EXPECT_TRUE(eventually([&polls] { return polls >= 5; }, milliseconds(1000)));
}

TEST(DawnEventPump, AsksAboutWorkThatCameDuringAPoll) {
  DawnEventPump pump(fastPolicy());
  std::atomic<int> polls{0};
  DawnEventPump::Poll poll;
  poll = [&] {
    // Dawn has nothing left, but work comes in before the pump hears it.
    if (++polls == 1) {
      pump.workSubmitted(kA, [] { return false; });
    }
    return false;
  };
  pump.workSubmitted(kA, poll);
  EXPECT_TRUE(eventually([&polls] { return polls >= 2; }));
}

TEST(DawnEventPump, APollMayStartAndFinishOperations) {
  DawnEventPump pump(fastPolicy());
  std::atomic<int> polls{0};
  // The token is stored before a poll can end it: the first poll may come
  // before operationStarted has returned it.
  std::mutex mutex;
  std::shared_ptr<void> operation;
  std::shared_ptr<void> nested;
  std::atomic<bool> done{false};
  {
    std::lock_guard<std::mutex> lock(mutex);
    operation = pump.operationStarted(kA, [&] {
      // What a Dawn callback run by a tick does: it ends its operation, and
      // the JS it settles starts others.
      const int poll = ++polls;
      if (poll == 1) {
        nested = pump.operationStarted(kB, [] { return true; });
        pump.workSubmitted(kA, [] { return true; });
      } else if (poll == 2) {
        std::shared_ptr<void> ended;
        {
          std::lock_guard<std::mutex> lock(mutex);
          ended.swap(operation);
        }
        ended.reset();
        nested.reset();
        done = true;
      }
      return false;
    });
  }
  EXPECT_TRUE(eventually([&done] { return done.load(); }));
  std::lock_guard<std::mutex> lock(mutex);
  EXPECT_EQ(operation, nullptr);
}

TEST(DawnEventPump, DropsAPollOnItsOwnThread) {
  DawnEventPump pump(fastPolicy());
  struct Probe {
    std::atomic<bool> &dropped;
    std::atomic<std::thread::id> &thread;
    ~Probe() {
      thread = std::this_thread::get_id();
      dropped = true;
    }
  };
  std::atomic<bool> dropped{false};
  std::atomic<std::thread::id> thread{};
  std::atomic<std::thread::id> pollThread{};
  {
    auto probe = std::make_shared<Probe>(Probe{dropped, thread});
    // The temporary above is gone, and with it a first "drop".
    dropped = false;
    auto operation = pump.operationStarted(kA, [probe, &pollThread] {
      pollThread = std::this_thread::get_id();
      return false;
    });
    probe.reset();
    EXPECT_TRUE(eventually(
        [&pollThread] { return pollThread.load() != std::thread::id(); }));
    // Finished here, on the test's thread: the poll does not go with it.
    operation.reset();
    EXPECT_FALSE(dropped.load());
  }
  EXPECT_TRUE(eventually([&dropped] { return dropped.load(); }));
  EXPECT_EQ(thread.load(), pollThread.load());
  EXPECT_NE(thread.load(), std::this_thread::get_id());
}

TEST(DawnEventPump, KeepsASourceForTheNextOperation) {
  DawnEventPump pump(fastPolicy(milliseconds(10), milliseconds(2000)));
  std::atomic<int> first{0};
  std::atomic<int> second{0};
  pump.operationStarted(kA,
                        [&first] {
                          first++;
                          return false;
                        })
      .reset();
  // Within the linger: the source, and its poll, are still there.
  auto operation = pump.operationStarted(kA, [&second] {
    second++;
    return false;
  });
  EXPECT_TRUE(eventually([&first] { return first >= 3; }));
  EXPECT_EQ(second.load(), 0);
}

} // namespace
