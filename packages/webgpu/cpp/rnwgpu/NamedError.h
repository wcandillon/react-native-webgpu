#pragma once

#include <stdexcept>
#include <string>
#include <utility>

namespace rnwgpu {

// An error that JS sees under a name of its own, for code that tells failures
// apart by `error.name`. Thrown from a host function or given to the reject
// function of an async operation, it becomes the JS error of makeJSError()
// (see jsi/JSErrors.h). A bare message makes a plain Error.
//
// "OperationError" and "AbortError" are the names of the DOMExceptions the
// WebGPU spec asks for; "TypeError" and "RangeError" are JS's own errors.
class NamedError : public std::runtime_error {
public:
  // NOLINTNEXTLINE(runtime/explicit)
  NamedError(const std::string &message)
      : std::runtime_error(message), _name("Error") {}
  // NOLINTNEXTLINE(runtime/explicit)
  NamedError(const char *message)
      : std::runtime_error(message), _name("Error") {}
  NamedError(std::string name, const std::string &message)
      : std::runtime_error(message), _name(std::move(name)) {}

  const std::string &name() const { return _name; }

private:
  std::string _name;
};

} // namespace rnwgpu
