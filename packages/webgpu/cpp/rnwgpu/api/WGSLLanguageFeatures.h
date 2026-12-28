#pragma once

#include "webgpu/webgpu_cpp.h"

namespace rnwgpu {

// Every value of wgpu::WGSLLanguageFeatureName with its WGSL name. Dawn adds
// some on milestone upgrades; SpecParity.spec.ts diffs this list against the
// enum in the installed webgpu_cpp.h and fails when one is missing.
#define RNWGPU_FOR_EACH_WGSL_LANGUAGE_FEATURE(V)                               \
  V(ReadonlyAndReadwriteStorageTextures,                                       \
    "readonly_and_readwrite_storage_textures")                                 \
  V(Packed4x8IntegerDotProduct, "packed_4x8_integer_dot_product")              \
  V(UnrestrictedPointerParameters, "unrestricted_pointer_parameters")          \
  V(PointerCompositeAccess, "pointer_composite_access")                        \
  V(UniformBufferStandardLayout, "uniform_buffer_standard_layout")             \
  V(SubgroupId, "subgroup_id")                                                 \
  V(TextureAndSamplerLet, "texture_and_sampler_let")                           \
  V(SubgroupUniformity, "subgroup_uniformity")                                 \
  V(TextureFormatsTier1, "texture_formats_tier1")                              \
  V(LinearIndexing, "linear_indexing")                                         \
  V(ImmediateAddressSpace, "immediate_address_space")                          \
  V(BufferView, "buffer_view")                                                 \
  V(SwizzleAssignment, "swizzle_assignment")                                   \
  V(FragmentDepth, "fragment_depth")                                           \
  V(ChromiumTestingUnimplemented, "chromium_testing_unimplemented")            \
  V(ChromiumTestingUnsafeExperimental, "chromium_testing_unsafe_experimental") \
  V(ChromiumTestingExperimental, "chromium_testing_experimental")              \
  V(ChromiumTestingShippedWithKillswitch,                                      \
    "chromium_testing_shipped_with_killswitch")                                \
  V(ChromiumTestingShipped, "chromium_testing_shipped")                        \
  V(SizedBindingArray, "sized_binding_array")                                  \
  V(TexelBuffers, "texel_buffers")                                             \
  V(ChromiumPrint, "chromium_print")                                           \
  V(MultisampledArrayTextures, "multisampled_array_textures")

// Null for a feature this list does not know about.
inline const char *
wgslLanguageFeatureName(wgpu::WGSLLanguageFeatureName feature) {
  switch (feature) {
#define RNWGPU_WGSL_LANGUAGE_FEATURE_CASE(Enum, Name)                          \
  case wgpu::WGSLLanguageFeatureName::Enum:                                    \
    return Name;
    RNWGPU_FOR_EACH_WGSL_LANGUAGE_FEATURE(RNWGPU_WGSL_LANGUAGE_FEATURE_CASE)
#undef RNWGPU_WGSL_LANGUAGE_FEATURE_CASE
  default:
    return nullptr;
  }
}

} // namespace rnwgpu
