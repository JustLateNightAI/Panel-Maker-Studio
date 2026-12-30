import assert from "node:assert/strict";
import { test } from "node:test";
import { type ComfyWorkflow, buildTextToImageWorkflow, buildImageToImageWorkflow, buildInpaintWorkflow, resolveJobLoader, discoverComfyOptions } from "../shared/comfy";
import { MODEL_FAMILIES, findMissingAssets, modelsForFamily, resolveLoaderConfig, isModelFamilyId } from "../shared/schema";

const builders = [buildTextToImageWorkflow, buildImageToImageWorkflow, buildInpaintWorkflow];
const input = { prompt: "a comic panel", negativePrompt: "watermark", sourceFilename: "source.png", maskFilename: "mask.png" };
const settings = { comfyUrl: "http://unused" };

function checkWires(graph: ComfyWorkflow) {
  for (const node of Object.values(graph)) {
    for (const value of Object.values(node.inputs)) {
      if (Array.isArray(value)) assert.ok(graph[value[0]], `Missing referenced node ${value[0]}`);
    }
  }
}

test("explicit VAE is wired to every encoder and decoder in all generation modes", () => {
  for (const family of ["sdxl", "anima", "krea2", "moss"] as const) {
    for (const build of builders) {
      const params = { modelFamily: family, seed: 42, vae: "custom-vae.safetensors" };
      const loader = resolveJobLoader(family, params, settings);
      const graph = build({ ...input, params, loader, arch: MODEL_FAMILIES[family].architecture });
      assert.equal(graph["31"].inputs.vae_name, params.vae);
      for (const node of Object.values(graph)) {
        if (["VAEDecode", "VAEEncode"].includes(node.class_type)) assert.deepEqual(node.inputs.vae, ["31", 0]);
      }
      checkWires(graph);
    }
  }
});

test("automatic VAE preserves the checkpoint VAE without a separate loader", () => {
  for (const build of builders) {
    const graph = build({ ...input, params: { seed: 42, vae: "automatic" }, arch: "sdxl", loader: { kind: "checkpoint", checkpoint: "sdxl.safetensors" } });
    assert.equal(graph["31"], undefined);
    for (const node of Object.values(graph)) {
      if (["VAEDecode", "VAEEncode"].includes(node.class_type)) assert.deepEqual(node.inputs.vae, ["1", 2]);
    }
  }
});

test("upscaling consumes decoded images and SaveImage consumes upscaled output", () => {
  for (const build of builders) {
    const base = { ...input, arch: "sdxl" as const, loader: { kind: "checkpoint" as const, checkpoint: "sdxl.safetensors" } };
    const graph = build({ ...base, params: { seed: 42, upscaleModel: "4x-review.pth" } });
    assert.equal(graph["100"].inputs.model_name, "4x-review.pth");
    assert.equal(graph["101"].class_type, "ImageUpscaleWithModel");
    const source = graph["101"].inputs.image;
    assert.ok(Array.isArray(source));
    assert.equal(graph[source[0]].class_type, "VAEDecode");
    const save = Object.values(graph).find((node) => node.class_type === "SaveImage")!;
    assert.deepEqual(save.inputs.images, ["101", 0]);
    assert.equal(build({ ...base, params: { upscaleModel: "none" } })["100"], undefined);
    checkWires(graph);
  }
});

test("MOSS native graph uses the official latent, text encoder, VAE and sampler defaults", () => {
  const loader = resolveLoaderConfig("moss", {});
  const graph = buildTextToImageWorkflow({ ...input, params: { seed: 42 }, arch: "moss", loader });
  assert.equal(graph["1"].inputs.unet_name, "moss_image_sft_int8_convrot.safetensors");
  assert.deepEqual(graph["30"].inputs, { clip_name: "qwen3.5_9b_w4a8_gptq.safetensors", type: "moss_image" });
  assert.equal(graph["31"].inputs.vae_name, "flux2-vae_small.safetensors");
  assert.equal(graph["4"].class_type, "EmptyFlux2LatentImage");
  assert.deepEqual(graph["4"].inputs, { width: 1024, height: 1024, batch_size: 1 });
  assert.equal(graph["5"].inputs.steps, 25);
  assert.equal(graph["5"].inputs.cfg, 2.5);
  assert.equal(graph["5"].inputs.sampler_name, "er_sde");
  assert.equal(graph["5"].inputs.scheduler, "simple");
  assert.equal(graph["20"], undefined); // MOSS does not use FluxGuidance.
  assert.equal(graph["32"], undefined); // SLG is opt-in, as in the SFT template.
  checkWires(graph);
});

test("MOSS SLG and model-only LoRA reach the sampler in every mode", () => {
  const loader = resolveLoaderConfig("moss", {});
  for (const build of builders) {
    const graph = build({ ...input, params: { mossSlg: true, lora: "moss-style.safetensors", batch: 2 }, arch: "moss", loader });
    assert.equal(graph["80"].class_type, "LoraLoaderModelOnly");
    assert.deepEqual(graph["32"].inputs.model, ["80", 0]);
    assert.equal(graph["32"].inputs.single_layers, "22");
    assert.deepEqual(Object.values(graph).find((node) => node.class_type === "KSampler")!.inputs.model, ["32", 0]);
    checkWires(graph);
  }
});

test("MOSS overrides and missing-asset checks use the actual files selected for the job", () => {
  const configured = { mossCheckpoint: "custom-moss.safetensors", mossClip: "custom-qwen.safetensors", mossVae: "custom-vae.safetensors" };
  const loader = resolveLoaderConfig("moss", configured, { PANEL_MOSS_CHECKPOINT: "env-model.safetensors" });
  assert.equal(loader.checkpoint, configured.mossCheckpoint);
  assert.equal(resolveLoaderConfig("moss", {}, { PANEL_MOSS_CLIP: "env-qwen.safetensors" }).kind, "unet");
  const options = { checkpoints: [], diffusionModels: [configured.mossCheckpoint], textEncoders: [configured.mossClip], vaes: ["job-vae.safetensors"] };
  assert.deepEqual(findMissingAssets("moss", configured, options, {}, { vae: "job-vae.safetensors" }), []);
  assert.equal(findMissingAssets("moss", configured, options)[0].filename, configured.mossVae);
  assert.equal(findMissingAssets("moss", configured, options, {}, { model: "missing.safetensors" })[0].filename, "missing.safetensors");
});

test("model comparisons select the inventory for the chosen family", () => {
  const options = { checkpoints: ["sdxl.safetensors"], diffusionModels: ["anima.safetensors", "krea2.safetensors", "moss.safetensors"] };
  assert.deepEqual(modelsForFamily("sdxl", options), options.checkpoints);
  for (const family of ["anima", "krea2", "moss"] as const) assert.deepEqual(modelsForFamily(family, options), options.diffusionModels);
  assert.equal(isModelFamilyId("toString"), false);
});

test("discovery exposes MOSS support so outdated ComfyUI can be detected before queueing", async () => {
  const options = await discoverComfyOptions("http://mock", async (url) => url.endsWith("/embeddings") ? [] : {
    CLIPLoader: { input: { required: { type: [["moss_image"]], clip_name: [["qwen.safetensors"]] } } },
    EmptyFlux2LatentImage: {},
  });
  assert.equal(options.ok, true);
  assert.ok(options.clipTypes.includes("moss_image"));
  assert.ok(options.nodes.includes("EmptyFlux2LatentImage"));
});
