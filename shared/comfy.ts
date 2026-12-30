import { comfyOptionsSchema, MODEL_FAMILIES, DEFAULT_MODEL_FAMILY, isModelFamilyId, resolveLoaderConfig, resolveCheckpoint as resolveCheckpointShared } from "./schema";
import type { ComfyOptions, EndpointSettings, ResolvedLoader, ModelArchitecture, ModelFamilyId } from "./schema";

// Shared ComfyUI workflows and discovery. Importing this module never opens a database.
// Optional loaders, guidance and post-processing nodes have dynamic numeric IDs.
export type ComfyWorkflow = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

export type GenerationParams = {
  modelFamily?: string;
  guidance?: number;
  model?: string;
  sampler?: string;
  scheduler?: string;
  cfg?: number;
  steps?: number;
  seed?: number;
  width?: number;
  height?: number;
  denoise?: number;
  maskPadding?: number;
  batch?: number;
  vae?: string;
  upscaleModel?: string;
  mossSlg?: boolean;
  lora?: string;
  loraStrength?: number;
  controlnetEnabled?: boolean;
  controlnetImageUrl?: string | null;
  controlnet?: string;
  controlnetStrength?: number;
  controlnetStart?: number;
  controlnetEnd?: number;
  ipAdapterEnabled?: boolean;
  ipAdapterImageUrl?: string | null;
  ipAdapterModel?: string;
  clipVisionModel?: string;
  ipAdapterWeight?: number;
  ipAdapterStart?: number;
  ipAdapterEnd?: number;
  sourceImageUrl?: string | null;
  maskImageUrl?: string | null;
};

export function normalizeEndpoint(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return trimmed;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withProtocol.replace(/\/+$/, "");
}

const FALLBACK_COMFY_OPTIONS: Omit<ComfyOptions, "sourceUrl" | "refreshedAt"> = {
  ok: false,
  checkpoints: ["anything-v5-pruned", "sdxl-base-1.0"],
  diffusionModels: [],
  textEncoders: [],
  clipTypes: [],
  nodes: [],
  samplers: ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_sde", "uni_pc"],
  schedulers: ["normal", "karras", "exponential", "simple"],
  vaes: [],
  loras: [],
  controlnets: [],
  upscaleModels: [],
  ipAdapters: [],
  clipVisionModels: [],
  ipAdapterNodes: [],
  embeddings: [],
  error: "ComfyUI options are using fallback values.",
};

function extractOptions(objectInfo: any, nodeName: string, inputName: string): string[] {
  const widget = objectInfo?.[nodeName]?.input?.required?.[inputName] || objectInfo?.[nodeName]?.input?.optional?.[inputName];
  const values = Array.isArray(widget?.[0]) ? widget[0] : [];
  return values.filter((v: unknown): v is string => typeof v === "string" && v.trim().length > 0);
}

function unionOptions(lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const v of list) {
      if (!seen.has(v)) {
        seen.add(v);
        out.push(v);
      }
    }
  }
  return out;
}

function availableNodeNames(objectInfo: any, names: string[]): string[] {
  return names.filter((name) => Boolean(objectInfo?.[name]));
}

export async function fetchJsonWithTimeout(url: string, timeoutMs = 5000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function postJsonWithTimeout(url: string, body: unknown, timeoutMs = 15000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${await res.text()}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeSamplerName(name: string): string {
  const lookup: Record<string, string> = {
    "Euler a": "euler_ancestral",
    eular_ancestral: "euler_ancestral",
    "DPM++ 2M Karras": "dpmpp_2m",
    "DPM++ SDE Karras": "dpmpp_sde",
    "UniPC": "uni_pc",
    "DDIM": "ddim",
  };
  return lookup[name] || name;
}

function normalizeSchedulerName(name: string): string {
  return String(name || "normal").toLowerCase();
}

function safeSeed(seed: number | undefined): number {
  if (typeof seed !== "number" || seed < 0) {
    return Math.floor(Math.random() * 2_147_483_647);
  }
  return Math.floor(seed);
}

export function resolveModelFamily(params: GenerationParams): ModelFamilyId {
  return isModelFamilyId(params.modelFamily) ? params.modelFamily : DEFAULT_MODEL_FAMILY;
}

// Resolve the concrete model filename for a job, layering the UI's explicit
// choice on top of the shared resolver. Priority:
//   1. explicit model chosen in the UI (params.model)
//   2. per-family override saved in Settings
//   3. per-family override from an env var (PANEL_<FAMILY>_CHECKPOINT)
//   4. the family's documented default checkpoint
export function resolveCheckpoint(family: ModelFamilyId, params: GenerationParams, settings: EndpointSettings): string {
  const uiChoice = (params.model || "").trim();
  if (uiChoice) return uiChoice;
  return resolveCheckpointShared(family, settings, process.env);
}

// Resolve a job's fully-concrete loader: the shared resolver applies Settings ->
// env -> documented-default for the model/CLIP/VAE filenames; we then layer the
// UI's explicit model choice (params.model) on top of the resolved checkpoint.
export function resolveJobLoader(family: ModelFamilyId, params: GenerationParams, settings: EndpointSettings): ResolvedLoader {
  const resolved = resolveLoaderConfig(family, settings, process.env);
  const uiChoice = (params.model || "").trim();
  if (uiChoice) resolved.checkpoint = uiChoice;
  if (params.vae?.trim() && params.vae !== "automatic") resolved.vae = params.vae.trim();
  return resolved;
}

// Build the base weight-loader node(s) and expose model/clip/vae wire sources.
// Checkpoint families keep the original single node "1" (CheckpointLoaderSimple)
// so the SDXL graph stays byte-for-byte identical. UNet families load the model,
// CLIP, and VAE from separate nodes, because a diffusion_models file cannot be
// fed to CheckpointLoaderSimple:
//   - single CLIP (Anima / Krea 2): node "30" = CLIPLoader (clip_name + type)
//   - dual CLIP (unused by current families): node "30" = DualCLIPLoader
// with node "1" = UNETLoader and node "31" = VAELoader in both cases.
function baseLoaderNodes(loader: ResolvedLoader, params: GenerationParams): {
  nodes: ComfyWorkflow;
  model: [string, number];
  clip: [string, number];
  vae: [string, number];
} {
  const vaeOverride = params.vae?.trim() && params.vae !== "automatic" ? params.vae.trim() : loader.vae;
  if (loader.kind === "checkpoint") {
    return {
      nodes: {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: loader.checkpoint } },
        ...(vaeOverride ? { "31": { class_type: "VAELoader", inputs: { vae_name: vaeOverride } } } : {}),
      },
      model: ["1", 0],
      clip: ["1", 1],
      vae: vaeOverride ? ["31", 0] : ["1", 2],
    };
  }
  const clipNode =
    loader.clip.mode === "single"
      ? { class_type: "CLIPLoader", inputs: { clip_name: loader.clip.name, type: loader.clip.type } }
      : { class_type: "DualCLIPLoader", inputs: { clip_name1: loader.clip.name1, clip_name2: loader.clip.name2, type: loader.clip.type } };
  return {
    nodes: {
      "1": { class_type: "UNETLoader", inputs: { unet_name: loader.checkpoint, weight_dtype: loader.weightDtype } },
      "30": clipNode,
      "31": { class_type: "VAELoader", inputs: { vae_name: vaeOverride } },
    },
    model: ["1", 0],
    clip: ["30", 0],
    vae: ["31", 0],
  };
}

// FLUX checkpoints are distilled and steered by a FluxGuidance node on the
// positive conditioning rather than classifier-free guidance, so for the flux
// architecture we insert node "20" and feed its output where the positive
// conditioning would otherwise originate. For SDXL this is a no-op and the
// graph is byte-for-byte identical to the original behavior.
function fluxGuidanceNodes(arch: ModelArchitecture, p: GenerationParams): { nodes: ComfyWorkflow; positive: [string, number] } {
  if (arch !== "flux") return { nodes: {}, positive: ["2", 0] };
  const guidance = Math.max(0, Math.min(100, Number(p.guidance ?? MODEL_FAMILIES.krea2.defaults.guidance)));
  return {
    nodes: {
      "20": {
        class_type: "FluxGuidance",
        inputs: { conditioning: ["2", 0], guidance },
      },
    },
    positive: ["20", 0],
  };
}

function effectiveCfg(arch: ModelArchitecture, p: GenerationParams): number {
  return arch === "flux" ? 1 : Number(p.cfg ?? 6.5);
}

function upscaleNodes(p: GenerationParams, source: [string, number]): { nodes: ComfyWorkflow; images: [string, number] } {
  if (!p.upscaleModel || p.upscaleModel === "none") return { nodes: {}, images: source };
  return {
    nodes: {
      "100": { class_type: "UpscaleModelLoader", inputs: { model_name: p.upscaleModel } },
      "101": { class_type: "ImageUpscaleWithModel", inputs: { upscale_model: ["100", 0], image: source } },
    },
    images: ["101", 0],
  };
}

function mossGuidanceNodes(arch: ModelArchitecture, p: GenerationParams, model: [string, number]): { nodes: ComfyWorkflow; model: [string, number] } {
  if (arch !== "moss" || !p.mossSlg) return { nodes: {}, model };
  return {
    nodes: { "32": { class_type: "SkipLayerGuidanceDiTSimple", inputs: { model, double_layers: "", single_layers: "22", start_percent: 0, end_percent: 0.5 } } },
    model: ["32", 0],
  };
}

export function buildTextToImageWorkflow(data: {
  prompt: string;
  negativePrompt: string;
  params: GenerationParams;
  arch: ModelArchitecture;
  loader: ResolvedLoader;
  ipAdapterFilename?: string | null;
  controlnetFilename?: string | null;
}): ComfyWorkflow {
  const p = data.arch === "moss" ? { ...MODEL_FAMILIES.moss.defaults, ...data.params } : data.params;
  const base = baseLoaderNodes(data.loader, p);
  const lora = loraNodes(p, base.model, base.clip, usesModelOnlyLora(data.loader));
  const ip = ipAdapterNodes(p, data.ipAdapterFilename, lora.model);
  const moss = mossGuidanceNodes(data.arch, p, ip.model);
  const flux = fluxGuidanceNodes(data.arch, p);
  const cn = controlNetNodes(p, data.controlnetFilename, flux.positive, ["3", 0]);
  const upscale = upscaleNodes(p, ["6", 0]);
  return {
    ...base.nodes,
    ...upscale.nodes,
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: data.prompt || "", clip: lora.clip },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: { text: data.negativePrompt || "", clip: lora.clip },
    },
    "4": {
      class_type: data.arch === "moss" ? "EmptyFlux2LatentImage" : "EmptyLatentImage",
      inputs: {
        width: Number(p.width || 768),
        height: Number(p.height || 1024),
        batch_size: Number(p.batch || 1),
      },
    },
    ...lora.nodes,
    ...ip.nodes,
    ...moss.nodes,
    ...flux.nodes,
    ...cn.nodes,
    "5": {
      class_type: "KSampler",
      inputs: {
        seed: safeSeed(p.seed),
        steps: Number(p.steps || 28),
        cfg: effectiveCfg(data.arch, p),
        sampler_name: normalizeSamplerName(p.sampler || "euler_ancestral"),
        scheduler: normalizeSchedulerName(p.scheduler || "normal"),
        denoise: 1,
        model: moss.model,
        positive: cn.positive,
        negative: cn.negative,
        latent_image: ["4", 0],
      },
    },
    "6": {
      class_type: "VAEDecode",
      inputs: { samples: ["5", 0], vae: base.vae },
    },
    "7": {
      class_type: "SaveImage",
      inputs: { filename_prefix: "Panel_Maker_Studio", images: upscale.images },
    },
  };
}

function latentSource(inputNodeId: string, amount: number): [string, number] {
  return amount > 1 ? ["9", 0] : [inputNodeId, 0];
}

function maybeRepeatLatentNode(inputNodeId: string, amount: number): ComfyWorkflow {
  return amount > 1
    ? {
        "9": {
          class_type: "RepeatLatentBatch",
          inputs: { samples: [inputNodeId, 0], amount },
        },
      }
    : {};
}

function loraNodes(
  p: GenerationParams,
  modelSource: [string, number],
  clipSource: [string, number],
  modelOnly = false,
): { nodes: ComfyWorkflow; model: [string, number]; clip: [string, number] } {
  if (!p.lora || p.lora === "none") {
    return { nodes: {}, model: modelSource, clip: clipSource };
  }
  const strength = Math.max(-2, Math.min(2, Number(p.loraStrength ?? 1)));
  // Krea 2 style LoRAs are model-only; applying them through LoraLoader
  // (which also targets CLIP) fails on the Qwen3-VL encoder.
  if (modelOnly) {
    return {
      nodes: {
        "80": {
          class_type: "LoraLoaderModelOnly",
          inputs: {
            model: modelSource,
            lora_name: p.lora,
            strength_model: strength,
          },
        },
      },
      model: ["80", 0],
      clip: clipSource,
    };
  }
  return {
    nodes: {
      "80": {
        class_type: "LoraLoader",
        inputs: {
          model: modelSource,
          clip: clipSource,
          lora_name: p.lora,
          strength_model: strength,
          strength_clip: strength,
        },
      },
    },
    model: ["80", 0],
    clip: ["80", 1],
  };
}

function usesModelOnlyLora(loader: ResolvedLoader): boolean {
  return loader.kind === "unet" && loader.clip.mode === "single" && ["krea2", "moss_image"].includes(loader.clip.type);
}

function ipAdapterNodes(p: GenerationParams, referenceFilename: string | null | undefined, modelSource: [string, number]): { nodes: ComfyWorkflow; model: [string, number] } {
  if (!p.ipAdapterEnabled || !referenceFilename || !p.ipAdapterModel || p.ipAdapterModel === "none") {
    return { nodes: {}, model: modelSource };
  }
  const weight = Math.max(0, Math.min(2, Number(p.ipAdapterWeight ?? 0.75)));
  const startAt = Math.max(0, Math.min(1, Number(p.ipAdapterStart ?? 0)));
  const endAt = Math.max(startAt, Math.min(1, Number(p.ipAdapterEnd ?? 1)));
  return {
    nodes: {
      "90": {
        class_type: "LoadImage",
        inputs: { image: referenceFilename },
      },
      "91": {
        class_type: "IPAdapterModelLoader",
        inputs: { ipadapter_file: p.ipAdapterModel },
      },
      "92": {
        class_type: "CLIPVisionLoader",
        inputs: { clip_name: p.clipVisionModel || "none" },
      },
      "93": {
        class_type: "IPAdapterAdvanced",
        inputs: {
          model: modelSource,
          ipadapter: ["91", 0],
          image: ["90", 0],
          clip_vision: ["92", 0],
          weight,
          weight_type: "linear",
          combine_embeds: "concat",
          start_at: startAt,
          end_at: endAt,
          embeds_scaling: "V only",
        },
      },
    },
    model: ["93", 0],
  };
}

function controlNetNodes(
  p: GenerationParams,
  controlFilename: string | null | undefined,
  positiveSource: [string, number],
  negativeSource: [string, number],
): { nodes: ComfyWorkflow; positive: [string, number]; negative: [string, number] } {
  if (!p.controlnetEnabled || !controlFilename || !p.controlnet || p.controlnet === "none") {
    return { nodes: {}, positive: positiveSource, negative: negativeSource };
  }
  const strength = Math.max(0, Math.min(2, Number(p.controlnetStrength ?? 0.75)));
  const startAt = Math.max(0, Math.min(1, Number(p.controlnetStart ?? 0)));
  const endAt = Math.max(startAt, Math.min(1, Number(p.controlnetEnd ?? 1)));
  return {
    nodes: {
      "70": {
        class_type: "LoadImage",
        inputs: { image: controlFilename },
      },
      "71": {
        class_type: "ControlNetLoader",
        inputs: { control_net_name: p.controlnet },
      },
      "72": {
        class_type: "ControlNetApplyAdvanced",
        inputs: {
          positive: positiveSource,
          negative: negativeSource,
          control_net: ["71", 0],
          image: ["70", 0],
          strength,
          start_percent: startAt,
          end_percent: endAt,
        },
      },
    },
    positive: ["72", 0],
    negative: ["72", 1],
  };
}

export function buildImageToImageWorkflow(data: {
  prompt: string;
  negativePrompt: string;
  params: GenerationParams;
  arch: ModelArchitecture;
  loader: ResolvedLoader;
  sourceFilename: string;
  ipAdapterFilename?: string | null;
  controlnetFilename?: string | null;
}): ComfyWorkflow {
  const p = data.arch === "moss" ? { ...MODEL_FAMILIES.moss.defaults, ...data.params } : data.params;
  const batch = Math.max(1, Math.floor(Number(p.batch || 1)));
  const base = baseLoaderNodes(data.loader, p);
  const lora = loraNodes(p, base.model, base.clip, usesModelOnlyLora(data.loader));
  const ip = ipAdapterNodes(p, data.ipAdapterFilename, lora.model);
  const moss = mossGuidanceNodes(data.arch, p, ip.model);
  const flux = fluxGuidanceNodes(data.arch, p);
  const cn = controlNetNodes(p, data.controlnetFilename, flux.positive, ["3", 0]);
  const upscale = upscaleNodes(p, ["7", 0]);
  return {
    ...base.nodes,
    ...upscale.nodes,
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: data.prompt || "", clip: lora.clip },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: { text: data.negativePrompt || "", clip: lora.clip },
    },
    "4": {
      class_type: "LoadImage",
      inputs: { image: data.sourceFilename },
    },
    "5": {
      class_type: "VAEEncode",
      inputs: { pixels: ["4", 0], vae: base.vae },
    },
    ...lora.nodes,
    ...ip.nodes,
    ...moss.nodes,
    ...flux.nodes,
    ...cn.nodes,
    ...maybeRepeatLatentNode("5", batch),
    "6": {
      class_type: "KSampler",
      inputs: {
        seed: safeSeed(p.seed),
        steps: Number(p.steps || 28),
        cfg: effectiveCfg(data.arch, p),
        sampler_name: normalizeSamplerName(p.sampler || "euler_ancestral"),
        scheduler: normalizeSchedulerName(p.scheduler || "normal"),
        denoise: Number(p.denoise ?? 0.55),
        model: moss.model,
        positive: cn.positive,
        negative: cn.negative,
        latent_image: latentSource("5", batch),
      },
    },
    "7": {
      class_type: "VAEDecode",
      inputs: { samples: ["6", 0], vae: base.vae },
    },
    "8": {
      class_type: "SaveImage",
      inputs: { filename_prefix: "Panel_Maker_Studio_i2i", images: upscale.images },
    },
  };
}

export function buildInpaintWorkflow(data: {
  prompt: string;
  negativePrompt: string;
  params: GenerationParams;
  arch: ModelArchitecture;
  loader: ResolvedLoader;
  sourceFilename: string;
  maskFilename: string;
  ipAdapterFilename?: string | null;
  controlnetFilename?: string | null;
}): ComfyWorkflow {
  const p = data.arch === "moss" ? { ...MODEL_FAMILIES.moss.defaults, ...data.params } : data.params;
  const batch = Math.max(1, Math.floor(Number(p.batch || 1)));
  const base = baseLoaderNodes(data.loader, p);
  const lora = loraNodes(p, base.model, base.clip, usesModelOnlyLora(data.loader));
  const ip = ipAdapterNodes(p, data.ipAdapterFilename, lora.model);
  const moss = mossGuidanceNodes(data.arch, p, ip.model);
  const flux = fluxGuidanceNodes(data.arch, p);
  const cn = controlNetNodes(p, data.controlnetFilename, flux.positive, ["3", 0]);
  const upscale = upscaleNodes(p, ["8", 0]);
  return {
    ...base.nodes,
    ...upscale.nodes,
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: data.prompt || "", clip: lora.clip },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: { text: data.negativePrompt || "", clip: lora.clip },
    },
    "4": {
      class_type: "LoadImage",
      inputs: { image: data.sourceFilename },
    },
    "5": {
      class_type: "LoadImage",
      inputs: { image: data.maskFilename },
    },
    "11": {
      class_type: "ImageToMask",
      inputs: { image: ["5", 0], channel: "red" },
    },
    "6": {
      class_type: "VAEEncode",
      inputs: {
        pixels: ["4", 0],
        vae: base.vae,
      },
    },
    "12": {
      class_type: "SetLatentNoiseMask",
      inputs: {
        samples: ["6", 0],
        mask: ["11", 0],
      },
    },
    ...lora.nodes,
    ...ip.nodes,
    ...moss.nodes,
    ...flux.nodes,
    ...cn.nodes,
    ...maybeRepeatLatentNode("12", batch),
    "7": {
      class_type: "KSampler",
      inputs: {
        seed: safeSeed(p.seed),
        steps: Number(p.steps || 28),
        cfg: effectiveCfg(data.arch, p),
        sampler_name: normalizeSamplerName(p.sampler || "euler_ancestral"),
        scheduler: normalizeSchedulerName(p.scheduler || "normal"),
        denoise: Number(p.denoise ?? 0.75),
        model: moss.model,
        positive: cn.positive,
        negative: cn.negative,
        latent_image: latentSource("12", batch),
      },
    },
    "8": {
      class_type: "VAEDecode",
      inputs: { samples: ["7", 0], vae: base.vae },
    },
    "10": {
      class_type: "SaveImage",
      inputs: { filename_prefix: "Panel_Maker_Studio_inpaint", images: upscale.images },
    },
  };
}

export async function discoverComfyOptions(sourceUrl: string, getJson = fetchJsonWithTimeout): Promise<ComfyOptions> {
  const base = normalizeEndpoint(sourceUrl);
  try {
    const objectInfo = await getJson(`${base}/object_info`);
    let embeddings: string[] = [];
    try {
      const embeddingData = await getJson(`${base}/embeddings`, 2500);
      embeddings = Array.isArray(embeddingData)
        ? embeddingData.filter((v): v is string => typeof v === "string")
        : [];
    } catch {
      embeddings = [];
    }
    const options: ComfyOptions = {
      ok: true,
      sourceUrl: base,
      refreshedAt: Date.now(),
      checkpoints: extractOptions(objectInfo, "CheckpointLoaderSimple", "ckpt_name"),
      diffusionModels: extractOptions(objectInfo, "UNETLoader", "unet_name"),
      // The text_encoders / clip folder. CLIPLoader.clip_name is authoritative;
      // union in the DualCLIPLoader lists so a graph exposing only the dual
      // loader still yields a complete inventory.
      clipTypes: extractOptions(objectInfo, "CLIPLoader", "type"),
      nodes: Object.keys(objectInfo),
      textEncoders: unionOptions([
        extractOptions(objectInfo, "CLIPLoader", "clip_name"),
        extractOptions(objectInfo, "DualCLIPLoader", "clip_name1"),
        extractOptions(objectInfo, "DualCLIPLoader", "clip_name2"),
      ]),
      samplers: extractOptions(objectInfo, "KSampler", "sampler_name"),
      schedulers: extractOptions(objectInfo, "KSampler", "scheduler"),
      vaes: extractOptions(objectInfo, "VAELoader", "vae_name"),
      loras: extractOptions(objectInfo, "LoraLoader", "lora_name"),
      controlnets: extractOptions(objectInfo, "ControlNetLoader", "control_net_name"),
      upscaleModels: extractOptions(objectInfo, "UpscaleModelLoader", "model_name"),
      ipAdapters: extractOptions(objectInfo, "IPAdapterModelLoader", "ipadapter_file"),
      clipVisionModels: extractOptions(objectInfo, "CLIPVisionLoader", "clip_name"),
      ipAdapterNodes: availableNodeNames(objectInfo, ["IPAdapterAdvanced"]),
      embeddings,
    };
    const parsed = comfyOptionsSchema.safeParse(options);
    if (!parsed.success) throw new Error("Unexpected ComfyUI object_info shape");
    return parsed.data;
  } catch (err) {
    return {
      ...FALLBACK_COMFY_OPTIONS,
      sourceUrl: base,
      refreshedAt: Date.now(),
      error: err instanceof Error ? err.message : "Could not reach ComfyUI.",
    };
  }
}
