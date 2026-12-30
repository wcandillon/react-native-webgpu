/* eslint-disable @typescript-eslint/no-shadow */
import React from "react";
import { StyleSheet, View } from "react-native";
import { Canvas } from "react-native-webgpu";
import { mat4, vec3, vec4 } from "wgpu-matrix";

import { useWebGPU } from "../components/useWebGPU";
import { mesh } from "../components/meshes/stanfordDragon";

const lightExtentMin = vec3.fromValues(-50, -30, -50);
const lightExtentMax = vec3.fromValues(50, 50, 50);

import {
  MAX_NUM_LIGHTS,
  TILE,
  fragmentDeferredRendering,
  fragmentGBuffersDebugView,
  fragmentWriteGBuffers,
  lightCulling,
  lightUpdate,
  vertexTextureQuad,
  vertexWriteGBuffers,
} from "./Shaders";

export function DeferedRendering() {
  const ref = useWebGPU(({ context, device, presentationFormat, canvas }) => {
    const aspect = canvas.width / canvas.height;
    context.configure({
      device,
      format: presentationFormat,
      alphaMode: "premultiplied",
    });

    // Create the model vertex buffer.
    const kVertexStride = 8;
    const vertexBuffer = device.createBuffer({
      // position: vec3, normal: vec3, uv: vec2
      size:
        mesh.positions.length * kVertexStride * Float32Array.BYTES_PER_ELEMENT,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true,
    });
    {
      const mapping = new Float32Array(vertexBuffer.getMappedRange());
      for (let i = 0; i < mesh.positions.length; ++i) {
        mapping.set(mesh.positions[i], kVertexStride * i);
        mapping.set(mesh.normals[i], kVertexStride * i + 3);
        mapping.set(mesh.uvs[i], kVertexStride * i + 6);
      }
      vertexBuffer.unmap();
    }

    // Create the model index buffer.
    const indexCount = mesh.triangles.length * 3;
    const indexBuffer = device.createBuffer({
      size: indexCount * Uint16Array.BYTES_PER_ELEMENT,
      usage: GPUBufferUsage.INDEX,
      mappedAtCreation: true,
    });
    {
      const mapping = new Uint16Array(indexBuffer.getMappedRange());
      for (let i = 0; i < mesh.triangles.length; ++i) {
        mapping.set(mesh.triangles[i], 3 * i);
      }
      indexBuffer.unmap();
    }

    // GBuffer texture render targets
    const gBufferTexture2DFloat16 = device.createTexture({
      size: [canvas.width, canvas.height],
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      format: "rgba16float",
    });
    const gBufferTextureAlbedo = device.createTexture({
      size: [canvas.width, canvas.height],
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      format: "bgra8unorm",
    });
    const depthTexture = device.createTexture({
      size: [canvas.width, canvas.height],
      format: "depth24plus",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    const gBufferTextureViews = [
      gBufferTexture2DFloat16.createView(),
      gBufferTextureAlbedo.createView(),
      depthTexture.createView(),
    ];

    const vertexBuffers: Iterable<GPUVertexBufferLayout> = [
      {
        arrayStride: Float32Array.BYTES_PER_ELEMENT * 8,
        attributes: [
          {
            // position
            shaderLocation: 0,
            offset: 0,
            format: "float32x3",
          },
          {
            // normal
            shaderLocation: 1,
            offset: Float32Array.BYTES_PER_ELEMENT * 3,
            format: "float32x3",
          },
          {
            // uv
            shaderLocation: 2,
            offset: Float32Array.BYTES_PER_ELEMENT * 6,
            format: "float32x2",
          },
        ],
      },
    ];

    const primitive: GPUPrimitiveState = {
      topology: "triangle-list",
      cullMode: "back",
    };

    const writeGBuffersPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module: device.createShaderModule({
          code: vertexWriteGBuffers,
        }),
        buffers: vertexBuffers,
      },
      fragment: {
        module: device.createShaderModule({
          code: fragmentWriteGBuffers,
        }),
        targets: [
          // normal
          { format: "rgba16float" },
          // albedo
          { format: "bgra8unorm" },
        ],
      },
      depthStencil: {
        depthWriteEnabled: true,
        depthCompare: "less",
        format: "depth24plus",
      },
      primitive,
    });

    const gBufferTexturesBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: "unfilterable-float",
          },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: "unfilterable-float",
          },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: "depth",
          },
        },
      ],
    });

    const lightsBufferBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: {
            type: "read-only-storage",
          },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: {
            type: "uniform",
          },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: {
            type: "uniform",
          },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: {
            type: "read-only-storage",
          },
        },
      ],
    });

    const gBuffersDebugViewPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [gBufferTexturesBindGroupLayout],
      }),
      vertex: {
        module: device.createShaderModule({
          code: vertexTextureQuad,
        }),
      },
      fragment: {
        module: device.createShaderModule({
          code: fragmentGBuffersDebugView,
        }),
        targets: [
          {
            format: presentationFormat,
          },
        ],
        constants: {
          canvasSizeWidth: canvas.width,
          canvasSizeHeight: canvas.height,
        },
      },
      primitive,
    });

    const deferredRenderPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [
          gBufferTexturesBindGroupLayout,
          lightsBufferBindGroupLayout,
        ],
      }),
      vertex: {
        module: device.createShaderModule({
          code: vertexTextureQuad,
        }),
      },
      fragment: {
        module: device.createShaderModule({
          code: fragmentDeferredRendering,
        }),
        targets: [
          {
            format: presentationFormat,
          },
        ],
      },
      primitive,
    });

    const writeGBufferPassDescriptor: GPURenderPassDescriptor = {
      colorAttachments: [
        {
          view: gBufferTextureViews[0],

          clearValue: [0.0, 0.0, 1.0, 1.0],
          loadOp: "clear",
          storeOp: "store",
        },
        {
          view: gBufferTextureViews[1],

          clearValue: [0, 0, 0, 1],
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: depthTexture.createView(),

        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    };

    const textureQuadPassDescriptor: GPURenderPassDescriptor = {
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-expect-error
      colorAttachments: [
        {
          // view is acquired and set in render loop.
          view: undefined,

          clearValue: [0, 0, 0, 1],
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    };

    const settings = {
      mode: "rendering",
      numLights: 128,
    };
    const configUniformBuffer = (() => {
      const buffer = device.createBuffer({
        size: Uint32Array.BYTES_PER_ELEMENT,
        mappedAtCreation: true,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      new Uint32Array(buffer.getMappedRange())[0] = settings.numLights;
      buffer.unmap();
      return buffer;
    })();

    const modelUniformBuffer = device.createBuffer({
      size: 4 * 16 * 2, // two 4x4 matrix
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const cameraUniformBuffer = device.createBuffer({
      size: 4 * 16 * 2, // two 4x4 matrix
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const sceneUniformBindGroup = device.createBindGroup({
      layout: writeGBuffersPipeline.getBindGroupLayout(0),
      entries: [
        {
          binding: 0,
          resource: {
            buffer: modelUniformBuffer,
          },
        },
        {
          binding: 1,
          resource: {
            buffer: cameraUniformBuffer,
          },
        },
      ],
    });

    const gBufferTexturesBindGroup = device.createBindGroup({
      layout: gBufferTexturesBindGroupLayout,
      entries: [
        {
          binding: 0,
          resource: gBufferTextureViews[0],
        },
        {
          binding: 1,
          resource: gBufferTextureViews[1],
        },
        {
          binding: 2,
          resource: gBufferTextureViews[2],
        },
      ],
    });

    // Lights data are uploaded in a storage buffer
    // which could be updated/culled/etc. with a compute shader
    const extent = vec3.sub(lightExtentMax, lightExtentMin);
    const lightDataStride = 8;
    const bufferSizeInByte =
      Float32Array.BYTES_PER_ELEMENT * lightDataStride * MAX_NUM_LIGHTS;
    const lightsBuffer = device.createBuffer({
      size: bufferSizeInByte,
      usage: GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    });

    // We randomaly populate lights randomly in a box range
    // And simply move them along y-axis per frame to show they are
    // dynamic lightings
    const lightData = new Float32Array(lightsBuffer.getMappedRange());
    const tmpVec4 = vec4.create();
    let offset = 0;
    for (let i = 0; i < MAX_NUM_LIGHTS; i++) {
      offset = lightDataStride * i;
      // position
      for (let i = 0; i < 3; i++) {
        tmpVec4[i] = Math.random() * extent[i] + lightExtentMin[i];
      }
      tmpVec4[3] = 1;
      lightData.set(tmpVec4, offset);
      // color
      tmpVec4[0] = Math.random() * 2;
      tmpVec4[1] = Math.random() * 2;
      tmpVec4[2] = Math.random() * 2;
      // radius
      tmpVec4[3] = 20.0;
      lightData.set(tmpVec4, offset + 4);
    }
    lightsBuffer.unmap();

    const lightExtentBuffer = device.createBuffer({
      size: 4 * 8,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const lightExtentData = new Float32Array(8);
    lightExtentData.set(lightExtentMin, 0);
    lightExtentData.set(lightExtentMax, 4);
    device.queue.writeBuffer(
      lightExtentBuffer,
      0,
      lightExtentData.buffer,
      lightExtentData.byteOffset,
      lightExtentData.byteLength,
    );

    const lightUpdateComputePipeline = device.createComputePipeline({
      layout: "auto",
      compute: {
        module: device.createShaderModule({
          code: lightUpdate,
        }),
      },
    });
    const columns = Math.ceil(canvas.width / TILE);
    const rows = Math.ceil(canvas.height / TILE);
    const lightTilesBuffer = device.createBuffer({
      size: columns * rows * (MAX_NUM_LIGHTS / 8),
      usage: GPUBufferUsage.STORAGE,
    });
    const lightCullingComputePipeline = device.createComputePipeline({
      layout: "auto",
      compute: {
        module: device.createShaderModule({
          code: lightCulling,
        }),
      },
    });
    const lightCullingDepthBindGroup = device.createBindGroup({
      layout: lightCullingComputePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: gBufferTextureViews[2] }],
    });
    const lightCullingBindGroup = device.createBindGroup({
      layout: lightCullingComputePipeline.getBindGroupLayout(1),
      entries: [
        lightsBuffer,
        configUniformBuffer,
        cameraUniformBuffer,
        lightTilesBuffer,
      ].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    const lightsBufferBindGroup = device.createBindGroup({
      layout: lightsBufferBindGroupLayout,
      entries: [
        {
          binding: 0,
          resource: {
            buffer: lightsBuffer,
          },
        },
        {
          binding: 1,
          resource: {
            buffer: configUniformBuffer,
          },
        },
        {
          binding: 2,
          resource: {
            buffer: cameraUniformBuffer,
          },
        },
        {
          binding: 3,
          resource: {
            buffer: lightTilesBuffer,
          },
        },
      ],
    });
    const lightsBufferComputeBindGroup = device.createBindGroup({
      layout: lightUpdateComputePipeline.getBindGroupLayout(0),
      entries: [
        {
          binding: 0,
          resource: {
            buffer: lightsBuffer,
          },
        },
        {
          binding: 1,
          resource: {
            buffer: configUniformBuffer,
          },
        },
        {
          binding: 2,
          resource: {
            buffer: lightExtentBuffer,
          },
        },
      ],
    });
    //--------------------

    // Scene matrices
    const eyePosition = vec3.fromValues(0, 50, -100);
    const upVector = vec3.fromValues(0, 1, 0);
    const origin = vec3.fromValues(0, 0, 0);

    const projectionMatrix = mat4.perspective(
      (2 * Math.PI) / 5,
      aspect,
      1,
      2000.0,
    );

    // Move the model so it's centered.
    const modelMatrix = mat4.translation([0, -45, 0]);
    device.queue.writeBuffer(modelUniformBuffer, 0, modelMatrix);
    const invertTransposeModelMatrix = mat4.invert(modelMatrix);
    mat4.transpose(invertTransposeModelMatrix, invertTransposeModelMatrix);
    const normalModelData = invertTransposeModelMatrix;
    device.queue.writeBuffer(
      modelUniformBuffer,
      64,
      normalModelData.buffer,
      normalModelData.byteOffset,
      normalModelData.byteLength,
    );

    // Rotates the camera around the origin based on time.
    function getCameraViewProjMatrix() {
      const rad = Math.PI * (Date.now() / 5000);
      const rotation = mat4.rotateY(mat4.translation(origin), rad);
      const rotatedEyePosition = vec3.transformMat4(eyePosition, rotation);

      const viewMatrix = mat4.lookAt(rotatedEyePosition, origin, upVector);

      return mat4.multiply(projectionMatrix, viewMatrix);
    }

    function frame() {
      const cameraViewProj = getCameraViewProjMatrix();
      device.queue.writeBuffer(
        cameraUniformBuffer,
        0,
        cameraViewProj.buffer,
        cameraViewProj.byteOffset,
        cameraViewProj.byteLength,
      );
      const cameraInvViewProj = mat4.invert(cameraViewProj);
      device.queue.writeBuffer(
        cameraUniformBuffer,
        64,
        cameraInvViewProj.buffer,
        cameraInvViewProj.byteOffset,
        cameraInvViewProj.byteLength,
      );

      const commandEncoder = device.createCommandEncoder();
      {
        // Write position, normal, albedo etc. data to gBuffers
        const gBufferPass = commandEncoder.beginRenderPass(
          writeGBufferPassDescriptor,
        );
        gBufferPass.setPipeline(writeGBuffersPipeline);
        gBufferPass.setBindGroup(0, sceneUniformBindGroup);
        gBufferPass.setVertexBuffer(0, vertexBuffer);
        gBufferPass.setIndexBuffer(indexBuffer, "uint16");
        gBufferPass.drawIndexed(indexCount);
        gBufferPass.end();
      }
      {
        // Update lights position
        const lightPass = commandEncoder.beginComputePass();
        lightPass.setPipeline(lightUpdateComputePipeline);
        lightPass.setBindGroup(0, lightsBufferComputeBindGroup);
        lightPass.dispatchWorkgroups(Math.ceil(MAX_NUM_LIGHTS / 64));
        // Find the lights that reach each tile
        lightPass.setPipeline(lightCullingComputePipeline);
        lightPass.setBindGroup(0, lightCullingDepthBindGroup);
        lightPass.setBindGroup(1, lightCullingBindGroup);
        lightPass.dispatchWorkgroups(
          Math.ceil(columns / 4),
          Math.ceil(rows / 4),
        );
        lightPass.end();
      }

      if (settings.mode === "gBuffers view") {
        // GBuffers debug view
        // Left: depth
        // Middle: normal
        // Right: albedo (use uv to mimic a checkerboard texture)
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-expect-error
        textureQuadPassDescriptor.colorAttachments[0].view = context
          .getCurrentTexture()
          .createView();
        const debugViewPass = commandEncoder.beginRenderPass(
          textureQuadPassDescriptor,
        );
        debugViewPass.setPipeline(gBuffersDebugViewPipeline);
        debugViewPass.setBindGroup(0, gBufferTexturesBindGroup);
        debugViewPass.draw(6);
        debugViewPass.end();
      } else {
        // Deferred rendering
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-expect-error
        textureQuadPassDescriptor.colorAttachments[0].view = context
          .getCurrentTexture()
          .createView();
        const deferredRenderingPass = commandEncoder.beginRenderPass(
          textureQuadPassDescriptor,
        );
        deferredRenderingPass.setPipeline(deferredRenderPipeline);
        deferredRenderingPass.setBindGroup(0, gBufferTexturesBindGroup);
        deferredRenderingPass.setBindGroup(1, lightsBufferBindGroup);
        deferredRenderingPass.draw(6);
        deferredRenderingPass.end();
      }
      device.queue.submit([commandEncoder.finish()]);
    }
    return frame;
  });

  return (
    <View style={style.container}>
      <Canvas ref={ref} style={style.webgpu} />
    </View>
  );
}

const style = StyleSheet.create({
  container: {
    flex: 1,
  },
  webgpu: {
    flex: 1,
  },
});
