#!/usr/bin/env bash
# Builds the Release app and installs it on one iPhone. Release carries its JavaScript, so it needs no Metro bundler
# and never shows "No script URL provided". Usage (from mobile-app/):
#   IOS_DEVICE=<device id> APPLE_TEAM_ID=<team id> APP_BUNDLE_ID=<bundle id> EXPO_PUBLIC_SERVER_URL=https://mail.example.com npm run ios:device
# Find the device id with: xcrun devicectl list devices   (the Identifier column)
# Set APP_FREE_TEAM=1 for a free Apple developer team (no push, no passkeys). See docs/mobile-app.md.
set -euo pipefail

: "${IOS_DEVICE:?Set IOS_DEVICE to the device Identifier from: xcrun devicectl list devices}"
: "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID to your Apple developer team id}"

cd "$(dirname "$0")/.."
export APPLE_TEAM_ID
: "${APP_BUNDLE_ID:?Set APP_BUNDLE_ID to your own bundle id, for example com.example.astralmail}"
export APP_BUNDLE_ID

# A fresh project every time: the app config sets the Release run action, the team and (free team) the entitlements.
npx expo prebuild --platform ios --clean

xcodebuild \
  -workspace ios/AstralMail.xcworkspace \
  -scheme AstralMail \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath ios/build \
  -allowProvisioningUpdates \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  build

APP="ios/build/Build/Products/Release-iphoneos/AstralMail.app"
xcrun devicectl device install app --device "$IOS_DEVICE" "$APP"
xcrun devicectl device process launch --terminate-existing --device "$IOS_DEVICE" "$APP_BUNDLE_ID"
