#include "GPUShaderModule.h"

#include <memory>
#include <string>
#include <utility>

#include "JSIConverter.h"

namespace rnwgpu {

async::AsyncTaskHandle
GPUShaderModule::getCompilationInfo(jsi::Runtime &runtime) {
  auto module = _instance;

  // Post to the CALLING runtime's context so the promise settles on the
  // thread that requested it (see GPUBuffer::mapAsync).
  auto context =
      async::RuntimeContext::getOrCreate(runtime, _async->instance());
  return context->postTask(
      [module](const async::AsyncTaskHandle::ResolveFunction &resolve,
               const async::AsyncTaskHandle::RejectFunction &reject) {
        auto result = std::make_shared<GPUCompilationInfo>();
        return module.GetCompilationInfo(
            wgpu::CallbackMode::AllowSpontaneous,
            [result, resolve,
             reject](wgpu::CompilationInfoRequestStatus status,
                     const wgpu::CompilationInfo *compilationInfo) {
              if (status != wgpu::CompilationInfoRequestStatus::Success ||
                  compilationInfo == nullptr) {
                reject("Failed to get compilation info");
                return;
              }

              result->_messages.reserve(compilationInfo->messageCount);
              for (size_t i = 0; i < compilationInfo->messageCount; ++i) {
                const auto &wgpuMessage = compilationInfo->messages[i];
                GPUCompilationMessageData message;
                message.message = wgpuMessage.message.length
                                      ? std::string(wgpuMessage.message.data,
                                                    wgpuMessage.message.length)
                                      : "";
                message.type = wgpuMessage.type;
                message.lineNum = wgpuMessage.lineNum;
                message.linePos = wgpuMessage.linePos;
                message.offset = wgpuMessage.offset;
                message.length = wgpuMessage.length;
                // Dawn counts UTF-8 bytes, and chains the same positions in
                // UTF-16 code units, which JS strings are made of.
                for (const auto *chained = wgpuMessage.nextInChain;
                     chained != nullptr; chained = chained->nextInChain) {
                  if (chained->sType ==
                      wgpu::SType::DawnCompilationMessageUtf16) {
                    const auto *utf16 = reinterpret_cast<
                        const wgpu::DawnCompilationMessageUtf16 *>(chained);
                    message.linePos = utf16->linePos;
                    message.offset = utf16->offset;
                    message.length = utf16->length;
                    break;
                  }
                }
                result->_messages.push_back(std::move(message));
              }

              resolve([result](jsi::Runtime &runtime) mutable {
                return JSIConverter<std::shared_ptr<GPUCompilationInfo>>::toJSI(
                    runtime, result);
              });
            });
      });
}

} // namespace rnwgpu
