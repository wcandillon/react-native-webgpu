const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const path = require('path');
const getWebMetroConfig = require('./getWebMetroConfig');

const root = path.resolve(__dirname, '../..');
const threePackagePath = path.resolve(root, 'node_modules/three');

// @react-three/fiber may be hoisted to the monorepo root or kept in the app's
// own node_modules, so resolve it instead of assuming a fixed location.
const r3fPath = path.dirname(
  require.resolve("@react-three/fiber/package.json"),
);
const defaultConfig = getDefaultConfig(__dirname);

// The examples get the Canvas of src/monitoring, which observes the one of React
// Native WebGPU in the builds that report to Rétine (see src/monitoring/retine.ts).
const srcPath = path.resolve(__dirname, 'src') + path.sep;
const monitoringPath = path.resolve(__dirname, 'src/monitoring') + path.sep;
const isMonitored = ({ originModulePath }, moduleName, platform) =>
  process.env.CI !== 'true' &&
  platform !== 'web' &&
  moduleName === 'react-native-webgpu' &&
  originModulePath.startsWith(srcPath) &&
  !originModulePath.startsWith(monitoringPath);

const customConfig = {
  watchFolders: [root],
  resolver: {
    ...defaultConfig.resolver,
    extraNodeModules: {
      'three': threePackagePath,
    },
    resolveRequest: (context, moduleName, platform) => {
      if (moduleName.startsWith('three/addons/')) {
        return {
          filePath: path.resolve(threePackagePath, 'examples/jsm/' + moduleName.replace('three/addons/', '') + '.js'),
          type: 'sourceFile',
        };
      }
      if (moduleName === 'three' || moduleName === 'three/webgpu') {
        return {
          filePath: path.resolve(threePackagePath, 'build/three.webgpu.js'),
          type: 'sourceFile',
        };
      }
      if (moduleName === 'three/tsl') {
        return {
          filePath: path.resolve(threePackagePath, 'build/three.tsl.js'),
          type: 'sourceFile',
        };
      }

      if (moduleName === "@react-three/fiber") {
        //Just use the vanilla web build of react three fiber, not the stale "native" code path which has not been kept up to date.
        return {
          filePath: path.resolve(r3fPath, "dist/react-three-fiber.esm.js"),
          type: "sourceFile",
        };
      }
      if (isMonitored(context, moduleName, platform)) {
        return {
          filePath: monitoringPath + 'webgpu.ts',
          type: 'sourceFile',
        };
      }
      // Let Metro handle other modules
      return context.resolveRequest(context, moduleName, platform);
    },
    assetExts: [...defaultConfig.resolver.assetExts, 'glb', 'gltf', 'jpg', 'bin', 'hdr'],
  },

  transformer: {
    ...defaultConfig.transformer,
    getTransformOptions: async () => ({
      transform: {
        experimentalImportSupport: false,
        inlineRequires: true,
      },
    }),
  },
};

const metroConfig = mergeConfig(defaultConfig, customConfig);

module.exports = !!process.env.IS_WEB_BUILD ? getWebMetroConfig(metroConfig) : metroConfig;
