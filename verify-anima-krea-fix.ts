// Exercise all three generation modes against a simulated ComfyUI inventory.
// Import the workflow module directly so verification never opens the studio database.
import {
  buildTextToImageWorkflow,
  buildImageToImageWorkflow,
  buildInpaintWorkflow,
  resolveJobLoader,
  discoverComfyOptions,
} from "./shared/comfy";
import {
  DEFAULT_ENDPOINT_SETTINGS,
  resolveLoaderConfig,
  findMissingAssets,
} from "./shared/schema";

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) {
    console.log(`  ok  - ${name}`);
  } else {
    failures++;
    console.error(`  FAIL - ${name}`, extra !== undefined ? JSON.stringify(extra) : "");
  }
}

const TEXT_ENCODERS = [
  "custom-krea-encoder.safetensors",
  "qwen3vl_4b_fp8_scaled.safetensors",
  "qwen_3_06b_base.safetensors",
  "custom-anima-encoder.safetensors",
  "t5xxl_fp16.safetensors",
]; // NB: no clip_l.safetensors
const VAES = ["ae.safetensors", "custom-vae.safetensors", "qwen_image_vae.safetensors", "pixel_space"]; // no sdxl_vae
const DIFFUSION_MODELS = ["anima-base-v1.0.safetensors", "krea2_turbo_fp8_scaled.safetensors", "some-other-unet.safetensors"];
const CHECKPOINTS = ["sdxl-base-1.0.safetensors", "anything-v5.safetensors"];

function makeObjectInfo() {
  return {
    CheckpointLoaderSimple: { input: { required: { ckpt_name: [CHECKPOINTS] } } },
    UNETLoader: { input: { required: { unet_name: [DIFFUSION_MODELS], weight_dtype: [["default", "fp8_e4m3fn"]] } } },
    CLIPLoader: { input: { required: { clip_name: [TEXT_ENCODERS], type: [["qwen_image", "krea2", "flux", "sdxl"]] } } },
    DualCLIPLoader: { input: { required: { clip_name1: [TEXT_ENCODERS], clip_name2: [TEXT_ENCODERS], type: [["flux", "sdxl"]] } } },
    VAELoader: { input: { required: { vae_name: [VAES] } } },
    KSampler: { input: { required: { sampler_name: [["euler", "euler_ancestral"]], scheduler: [["simple", "karras", "normal"]] } } },
    LoraLoader: { input: { required: { lora_name: [[]] } } },
    ControlNetLoader: { input: { required: { control_net_name: [[]] } } },
    UpscaleModelLoader: { input: { required: { model_name: [[]] } } },
    IPAdapterModelLoader: { input: { required: { ipadapter_file: [[]] } } },
    CLIPVisionLoader: { input: { required: { clip_name: [[]] } } },
    IPAdapterAdvanced: {},
  };
}

async function main() {
  console.log("discovery:");
  const options = await discoverComfyOptions("http://mock", async (url) => {
    if (url.endsWith("/object_info")) return makeObjectInfo();
    if (url.endsWith("/embeddings")) return [];
    throw new Error(`unexpected fetch ${url}`);
  });

  check("discovery ok", options.ok === true);
  check("checkpoints kept separate", JSON.stringify(options.checkpoints) === JSON.stringify(CHECKPOINTS), options.checkpoints);
  check("diffusion_models kept separate", JSON.stringify(options.diffusionModels) === JSON.stringify(DIFFUSION_MODELS), options.diffusionModels);
  check("textEncoders discovered from CLIPLoader.clip_name", JSON.stringify(options.textEncoders) === JSON.stringify(TEXT_ENCODERS), options.textEncoders);
  check("vaes discovered", JSON.stringify(options.vaes) === JSON.stringify(VAES), options.vaes);
  check("no leakage: checkpoints not in diffusion", !options.diffusionModels.some((m) => CHECKPOINTS.includes(m)));

  const emptySettings = DEFAULT_ENDPOINT_SETTINGS;

  // --- SDXL unchanged ---
  console.log("\nsdxl (must be byte-for-byte unchanged):");
  const sdxlLoader = resolveJobLoader("sdxl", {}, emptySettings);
  const sdxlWf = buildTextToImageWorkflow({ prompt: "hi", negativePrompt: "", params: { cfg: 6.5 }, arch: "sdxl", loader: sdxlLoader });
  check("sdxl node 1 = CheckpointLoaderSimple", sdxlWf["1"].class_type === "CheckpointLoaderSimple");
  check("sdxl has no DualCLIPLoader/CLIPLoader/VAELoader", !Object.values(sdxlWf).some((n) => ["DualCLIPLoader", "CLIPLoader", "VAELoader", "UNETLoader"].includes(n.class_type)));
  check("sdxl 7 nodes", Object.keys(sdxlWf).length === 7, Object.keys(sdxlWf));
  const positive = sdxlWf["5"].inputs.positive;
  check("sdxl positive conditioning ['2',0]", Array.isArray(positive) && positive[0] === "2" && positive[1] === 0, positive);

  // --- Anima: single CLIPLoader, qwen defaults, all present ---
  console.log("\nanima (single CLIPLoader; qwen_3_06b_base + qwen_image_vae):");
  const animaResolved = resolveLoaderConfig("anima", emptySettings);
  check("anima resolves to unet", animaResolved.kind === "unet");
  check("anima checkpoint default anima-base-v1.0", animaResolved.kind === "unet" && animaResolved.checkpoint === "anima-base-v1.0.safetensors", animaResolved);
  check("anima clip is SINGLE mode", animaResolved.kind === "unet" && animaResolved.clip.mode === "single");
  check("anima clip name qwen_3_06b_base", animaResolved.kind === "unet" && animaResolved.clip.mode === "single" && animaResolved.clip.name === "qwen_3_06b_base.safetensors");
  check("anima vae qwen_image_vae", animaResolved.kind === "unet" && animaResolved.vae === "qwen_image_vae.safetensors");
  const animaMissing = findMissingAssets("anima", emptySettings, options);
  check("anima: no missing assets (all installed)", animaMissing.length === 0, animaMissing);

  const animaLoader = resolveJobLoader("anima", {}, emptySettings);
  for (const [mode, w] of [
    ["text2image", buildTextToImageWorkflow({ prompt: "a", negativePrompt: "", params: { cfg: 6 }, arch: "sdxl", loader: animaLoader })],
    ["img2img", buildImageToImageWorkflow({ prompt: "a", negativePrompt: "", params: { cfg: 6 }, arch: "sdxl", loader: animaLoader, sourceFilename: "src.png" })],
    ["inpaint", buildInpaintWorkflow({ prompt: "a", negativePrompt: "", params: { cfg: 6 }, arch: "sdxl", loader: animaLoader, sourceFilename: "src.png", maskFilename: "mask.png" })],
  ] as const) {
    check(`anima/${mode} node 1 = UNETLoader(anima-base-v1.0)`, w["1"].class_type === "UNETLoader" && w["1"].inputs.unet_name === "anima-base-v1.0.safetensors");
    check(`anima/${mode} node 30 = CLIPLoader (NOT DualCLIPLoader)`, w["30"].class_type === "CLIPLoader");
    check(`anima/${mode} CLIPLoader clip_name qwen_3_06b_base`, w["30"].inputs.clip_name === "qwen_3_06b_base.safetensors");
    check(`anima/${mode} node 31 = VAELoader(qwen_image_vae)`, w["31"].class_type === "VAELoader" && w["31"].inputs.vae_name === "qwen_image_vae.safetensors");
    check(`anima/${mode} no FluxGuidance`, !Object.values(w).some((n) => n.class_type === "FluxGuidance"));
  }

  // --- Krea 2: missing custom encoder -> block ---
  console.log("\nkrea2 (override encoder NOT installed -> must block):");
  const kreaResolved = resolveLoaderConfig("krea2", emptySettings);
  check("krea2 clip is SINGLE mode", kreaResolved.kind === "unet" && kreaResolved.clip.mode === "single");
  check("krea2 clip name qwen3vl_4b", kreaResolved.kind === "unet" && kreaResolved.clip.mode === "single" && kreaResolved.clip.name === "qwen3vl_4b_fp8_scaled.safetensors");
  check("krea2 type krea2", kreaResolved.kind === "unet" && kreaResolved.clip.mode === "single" && kreaResolved.clip.type === "krea2");
  check("krea2 vae qwen_image_vae", kreaResolved.kind === "unet" && kreaResolved.vae === "qwen_image_vae.safetensors");
  const kreaMissing = findMissingAssets("krea2", { krea2Clip: "not-installed-encoder.safetensors" }, options);
  check("krea2: detects missing override encoder", kreaMissing.some((m) => m.filename === "not-installed-encoder.safetensors" && m.kind === "textEncoder"), kreaMissing);
  check("krea2: default encoder NOT reported missing (installed)", findMissingAssets("krea2", emptySettings, options).length === 0, findMissingAssets("krea2", emptySettings, options));

  // --- Krea 2 defaults -> CLIPLoader type krea2, no Flux DualCLIP ---
  console.log("\nkrea2 (defaults -> valid CLIPLoader type krea2):");
  const kreaLoader = resolveJobLoader("krea2", {}, emptySettings);
  for (const [mode, w] of [
    ["text2image", buildTextToImageWorkflow({ prompt: "a", negativePrompt: "", params: {}, arch: "sdxl", loader: kreaLoader })],
    ["img2img", buildImageToImageWorkflow({ prompt: "a", negativePrompt: "", params: {}, arch: "sdxl", loader: kreaLoader, sourceFilename: "src.png" })],
    ["inpaint", buildInpaintWorkflow({ prompt: "a", negativePrompt: "", params: {}, arch: "sdxl", loader: kreaLoader, sourceFilename: "src.png", maskFilename: "mask.png" })],
  ] as const) {
    check(`krea2/${mode} node 1 = UNETLoader(krea2_turbo)`, w["1"].class_type === "UNETLoader" && w["1"].inputs.unet_name === "krea2_turbo_fp8_scaled.safetensors");
    check(`krea2/${mode} node 30 = CLIPLoader (NOT DualCLIPLoader)`, w["30"].class_type === "CLIPLoader");
    check(`krea2/${mode} clip_name qwen3vl_4b`, w["30"].inputs.clip_name === "qwen3vl_4b_fp8_scaled.safetensors");
    check(`krea2/${mode} CLIPLoader type krea2`, w["30"].inputs.type === "krea2");
    check(`krea2/${mode} node 31 = VAELoader(qwen_image_vae)`, w["31"].class_type === "VAELoader" && w["31"].inputs.vae_name === "qwen_image_vae.safetensors");
    check(`krea2/${mode} no FluxGuidance`, !Object.values(w).some((n) => n.class_type === "FluxGuidance"));
    check(`krea2/${mode} no DualCLIPLoader`, !Object.values(w).some((n) => n.class_type === "DualCLIPLoader"));
  }

  // --- overrides via Settings ---
  console.log("\noverrides (Settings):");
  const overridden = resolveLoaderConfig("anima", { animaClip: "custom-anima-encoder.safetensors", animaVae: "custom-vae.safetensors" });
  check("anima Settings override clip", overridden.kind === "unet" && overridden.clip.mode === "single" && overridden.clip.name === "custom-anima-encoder.safetensors");
  check("anima Settings override vae", overridden.kind === "unet" && overridden.vae === "custom-vae.safetensors");
  const kreaOverridden = resolveLoaderConfig("krea2", { krea2Clip: "custom-krea-encoder.safetensors" });
  check("krea2 Settings override clip", kreaOverridden.kind === "unet" && kreaOverridden.clip.mode === "single" && kreaOverridden.clip.name === "custom-krea-encoder.safetensors");

  console.log(`\n${failures === 0 ? "ALL PASSED" : failures + " FAILURE(S)"}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
