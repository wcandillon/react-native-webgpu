import { AssetRegistry, Image, Platform } from "react-native";

import { android } from "../app.json";

// The examples fetch() their assets. Metro serves them over HTTP in a debug
// build. In a release build they are resources of the app, which
// resolveAssetSource names in a way that only <Image> understands: give them a
// URL that fetch() understands too.
// - Android: a resource name, instead of a URL.
// - iOS: a file of the app, but React Native keeps the images among them from
//   fetch(). It recognizes them by the path of the app: spell it differently.
// The browser override lives in resolveAssetSourcePolyfill.web.js.
const drawables = ["gif", "jpeg", "jpg", "png", "webp"];

if (Platform.OS === "android") {
  const { resolveAssetSource } = Image;
  Image.resolveAssetSource = (source) => {
    const resolved = resolveAssetSource(source);
    if (typeof source !== "number" || resolved.uri.includes(":")) {
      return resolved;
    }
    const { type } = AssetRegistry.getAssetByID(source);
    const folder = drawables.includes(type) ? "drawable" : "raw";
    return {
      ...resolved,
      uri: `android.resource://${android.package}/${folder}/${resolved.uri}`,
    };
  };
}
if (Platform.OS === "ios") {
  const { resolveAssetSource } = Image;
  Image.resolveAssetSource = (source) => {
    const resolved = resolveAssetSource(source);
    return {
      ...resolved,
      uri: resolved.uri.replace(/^file:\/\/\//, "file:///./"),
    };
  };
}
