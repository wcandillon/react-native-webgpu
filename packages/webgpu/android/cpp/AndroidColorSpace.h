#pragma once

#include <android/data_space.h>
#include <android/ndk-version.h>

#include <cstdint>

#include "PlatformContext.h"

namespace rnwgpu {

#if __NDK_MAJOR__ < 28
// NDK 28 prefixes the data space fields with ADATASPACE_ and hides their old
// names whenever <android/hardware_buffer.h> is included first
// (STANDARD_BT2020_CONSTANT_LUMINANCE keeps no old name at all). Older NDKs
// only have the old names.
constexpr int32_t ADATASPACE_STANDARD_MASK = STANDARD_MASK;
constexpr int32_t ADATASPACE_STANDARD_BT709 = STANDARD_BT709;
constexpr int32_t ADATASPACE_STANDARD_BT601_625 = STANDARD_BT601_625;
constexpr int32_t ADATASPACE_STANDARD_BT601_625_UNADJUSTED =
    STANDARD_BT601_625_UNADJUSTED;
constexpr int32_t ADATASPACE_STANDARD_BT601_525 = STANDARD_BT601_525;
constexpr int32_t ADATASPACE_STANDARD_BT601_525_UNADJUSTED =
    STANDARD_BT601_525_UNADJUSTED;
constexpr int32_t ADATASPACE_STANDARD_BT2020 = STANDARD_BT2020;
constexpr int32_t ADATASPACE_STANDARD_BT2020_CONSTANT_LUMINANCE =
    STANDARD_BT2020_CONSTANT_LUMINANCE;
constexpr int32_t ADATASPACE_STANDARD_DCI_P3 = STANDARD_DCI_P3;
constexpr int32_t ADATASPACE_TRANSFER_MASK = TRANSFER_MASK;
constexpr int32_t ADATASPACE_TRANSFER_LINEAR = TRANSFER_LINEAR;
constexpr int32_t ADATASPACE_TRANSFER_SMPTE_170M = TRANSFER_SMPTE_170M;
constexpr int32_t ADATASPACE_TRANSFER_GAMMA2_2 = TRANSFER_GAMMA2_2;
constexpr int32_t ADATASPACE_TRANSFER_GAMMA2_6 = TRANSFER_GAMMA2_6;
constexpr int32_t ADATASPACE_TRANSFER_GAMMA2_8 = TRANSFER_GAMMA2_8;
constexpr int32_t ADATASPACE_TRANSFER_SRGB = TRANSFER_SRGB;
constexpr int32_t ADATASPACE_TRANSFER_ST2084 = TRANSFER_ST2084;
constexpr int32_t ADATASPACE_TRANSFER_HLG = TRANSFER_HLG;
constexpr int32_t ADATASPACE_RANGE_MASK = RANGE_MASK;
constexpr int32_t ADATASPACE_RANGE_FULL = RANGE_FULL;
constexpr int32_t ADATASPACE_RANGE_LIMITED = RANGE_LIMITED;
constexpr int32_t ADATASPACE_RANGE_EXTENDED = RANGE_EXTENDED;
#endif

// The data spaces that predate the standard / transfer / range bit fields
// (HAL_DATASPACE_* in system/graphics.h, "legacy" since Android 6) as the
// field form the NDK header documents for them. Decoders still report them:
// a Pixel 8 on Android 17 tags every H.264 frame with the legacy BT.709
// value. The modern header no longer defines these constants.
inline int32_t canonicalDataSpace(int32_t dataSpace) {
  switch (dataSpace) {
  case 0x101: // HAL_DATASPACE_JFIF
    return ADATASPACE_STANDARD_BT601_625 | ADATASPACE_TRANSFER_SMPTE_170M |
           ADATASPACE_RANGE_FULL;
  case 0x102: // HAL_DATASPACE_BT601_625
    return ADATASPACE_STANDARD_BT601_625 | ADATASPACE_TRANSFER_SMPTE_170M |
           ADATASPACE_RANGE_LIMITED;
  case 0x103: // HAL_DATASPACE_BT601_525
    return ADATASPACE_STANDARD_BT601_525 | ADATASPACE_TRANSFER_SMPTE_170M |
           ADATASPACE_RANGE_LIMITED;
  case 0x104: // HAL_DATASPACE_BT709
    return ADATASPACE_STANDARD_BT709 | ADATASPACE_TRANSFER_SMPTE_170M |
           ADATASPACE_RANGE_LIMITED;
  case 0x200: // HAL_DATASPACE_SRGB_LINEAR
    return ADATASPACE_STANDARD_BT709 | ADATASPACE_TRANSFER_LINEAR |
           ADATASPACE_RANGE_FULL;
  case 0x201: // HAL_DATASPACE_SRGB
    return ADATASPACE_STANDARD_BT709 | ADATASPACE_TRANSFER_SRGB |
           ADATASPACE_RANGE_FULL;
  default:
    return dataSpace;
  }
}

// The color space a frame's data space declares (android/data_space.h, the
// value of Image.getDataSpace() or of the container's color info packed the
// same way). The standard gives the YCbCr matrix and the primaries; the
// transfer function and the range are what their names say. The fields a data
// space leaves unspecified stay unset, and ADATASPACE_UNKNOWN (0) sets nothing.
inline VideoFrameColorSpace colorSpaceFromDataSpace(int32_t dataSpace) {
  VideoFrameColorSpace colorSpace;
  dataSpace = canonicalDataSpace(dataSpace);
  switch (dataSpace & ADATASPACE_STANDARD_MASK) {
  case ADATASPACE_STANDARD_BT709:
    colorSpace.matrix = wgpu::ColorSpaceYCbCrMatrixDawn::Rec709;
    // BT.709 shares the sRGB primaries (Dawn's helper only knows them under
    // that name).
    colorSpace.primaries = wgpu::ColorSpacePrimariesDawn::SRGB;
    break;
  case ADATASPACE_STANDARD_BT601_625:
  case ADATASPACE_STANDARD_BT601_625_UNADJUSTED:
  case ADATASPACE_STANDARD_BT601_525:
  case ADATASPACE_STANDARD_BT601_525_UNADJUSTED:
    colorSpace.matrix = wgpu::ColorSpaceYCbCrMatrixDawn::Rec601;
    colorSpace.primaries = wgpu::ColorSpacePrimariesDawn::Rec601;
    break;
  case ADATASPACE_STANDARD_BT2020:
  case ADATASPACE_STANDARD_BT2020_CONSTANT_LUMINANCE:
    colorSpace.matrix = wgpu::ColorSpaceYCbCrMatrixDawn::Rec2020;
    colorSpace.primaries = wgpu::ColorSpacePrimariesDawn::Rec2020;
    break;
  case ADATASPACE_STANDARD_DCI_P3:
    colorSpace.matrix = wgpu::ColorSpaceYCbCrMatrixDawn::Rec709;
    colorSpace.primaries = wgpu::ColorSpacePrimariesDawn::DisplayP3;
    break;
  default:
    break;
  }
  switch (dataSpace & ADATASPACE_TRANSFER_MASK) {
  case ADATASPACE_TRANSFER_LINEAR:
    colorSpace.transfer = wgpu::ColorSpaceTransferDawn::Identity;
    break;
  case ADATASPACE_TRANSFER_SRGB:
  case ADATASPACE_TRANSFER_GAMMA2_2: // sRGB is the closest curve Dawn has
    colorSpace.transfer = wgpu::ColorSpaceTransferDawn::SRGB;
    break;
  case ADATASPACE_TRANSFER_SMPTE_170M:
    colorSpace.transfer = wgpu::ColorSpaceTransferDawn::SMPTE_170M;
    break;
  case ADATASPACE_TRANSFER_GAMMA2_6:
  case ADATASPACE_TRANSFER_GAMMA2_8: // BT.1886 (gamma 2.4) is the closest
    colorSpace.transfer = wgpu::ColorSpaceTransferDawn::BT_1886;
    break;
  case ADATASPACE_TRANSFER_ST2084:
    colorSpace.transfer = wgpu::ColorSpaceTransferDawn::PQ;
    break;
  case ADATASPACE_TRANSFER_HLG:
    colorSpace.transfer = wgpu::ColorSpaceTransferDawn::HLG;
    break;
  default:
    break;
  }
  switch (dataSpace & ADATASPACE_RANGE_MASK) {
  case ADATASPACE_RANGE_FULL:
  case ADATASPACE_RANGE_EXTENDED:
    colorSpace.range = wgpu::ColorSpaceYCbCrRangeDawn::Full;
    break;
  case ADATASPACE_RANGE_LIMITED:
    colorSpace.range = wgpu::ColorSpaceYCbCrRangeDawn::Narrow;
    break;
  default:
    break;
  }
  return colorSpace;
}

} // namespace rnwgpu
