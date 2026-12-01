#!/bin/sh
# Re-downloads the Dolby Atmos and Dolby Vision logos (from Wikimedia Commons) used in
# the popup's format badges into netflix-atmos/brand/. Dolby's trademarks; used only to
# identify the formats playing. Without them the popup falls back to its own badges.
set -e
cd "$(dirname "$0")/.."
sh tools/download-verified.sh "https://upload.wikimedia.org/wikipedia/commons/a/a8/Dolby_Atmos_%28logo%29.svg" \
  6dd4b66b72e6cbea70660d914daa5b49542b0dd38792185d986247ee98632d93 netflix-atmos/brand/dolby-atmos.svg 262144
sh tools/download-verified.sh "https://upload.wikimedia.org/wikipedia/commons/3/3f/Dolby_Vision_%28logo%29.svg" \
  2ec59f358894fb5f58d11610817ce2acfac8137e053f25904f5146fb69fea6e7 netflix-atmos/brand/dolby-vision.svg 262144
echo "Saved brand logos to netflix-atmos/brand/"
