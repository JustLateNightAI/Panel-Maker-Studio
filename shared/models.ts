import type { ComfyOptions, EndpointSettings } from "./schema";

// Keep these runtime defaults and selectors independent of the database and
// validation libraries so the desktop client can import them on their own.
export const DEFAULT_ENDPOINT_SETTINGS = { comfyUrl: "http://127.0.0.1:8188" };

// Model families (workflow families) — each family maps to a ComfyUI graph
// "architecture" and a set of sensible generation defaults. The concrete
// checkpoint file for each family is configurable (Settings UI / env var);
// the defaultCheckpoint below is only a documented fallback so nothing is
// silently hardcoded to a brittle local filename.
export type ModelArchitecture = "sdxl" | "flux" | "moss";
export type ModelFamilyId = "sdxl" | "anima" | "krea2" | "moss";

// How a family's CLIP / text encoder(s) are loaded in ComfyUI.
//  - "single": one CLIPLoader node (clip_name + type). E.g. Anima uses a single
//    Qwen text encoder.
//  - "dual": one DualCLIPLoader node (clip_name1 + clip_name2 + type). E.g.
//    FLUX.1 uses T5 + clip_l.
export type ClipLoaderConfig =
  | { mode: "single"; type: string; name: string }
  | { mode: "dual"; type: string; name1: string; name2: string };

// How the family's weights are loaded in ComfyUI.
//  - "checkpoint": an all-in-one .safetensors from the `checkpoints` folder,
//    loaded with CheckpointLoaderSimple (model + clip + vae in one file).
//  - "unet": a UNet/diffusion-only file from the `diffusion_models` folder
//    (listed by UNETLoader.unet_name). Such files carry no CLIP/VAE, so those
//    are loaded separately (CLIPLoader or DualCLIPLoader, plus VAELoader). The
//    concrete filenames vary per install, so they are configurable (Settings /
//    env) with the documented defaults below as the fallback.
export type LoaderConfig =
  | { kind: "checkpoint" }
  | {
      kind: "unet";
      weightDtype: string; // UNETLoader "weight_dtype"
      clip: ClipLoaderConfig;
      vae: string;
    };

export interface ModelFamilyConfig {
  id: ModelFamilyId;
  label: string;
  architecture: ModelArchitecture;
  description: string;
  // Documented default checkpoint / diffusion-model filename. Overridable via
  // Settings or env.
  defaultCheckpoint: string;
  modelVariants?: string[];
  loader: LoaderConfig;
  defaults: {
    sampler: string;
    scheduler: string;
    steps: number;
    cfg: number;
    guidance: number;
    width: number;
    height: number;
    denoise: number;
  };
}

export const MODEL_FAMILIES: Record<ModelFamilyId, ModelFamilyConfig> = {
  sdxl: {
    id: "sdxl",
    label: "SDXL",
    architecture: "sdxl",
    description: "Choose an SDXL checkpoint from the ComfyUI checkpoints folder.",
    defaultCheckpoint: "sdxl-base-1.0",
    loader: { kind: "checkpoint" },
    defaults: { sampler: "euler_ancestral", scheduler: "normal", steps: 28, cfg: 6.5, guidance: 3.5, width: 768, height: 1024, denoise: 0.55 },
  },
  anima: {
    id: "anima",
    label: "Anima",
    architecture: "sdxl",
    description: "Anima base diffusion model from the diffusion_models folder. UNET loader + a single Qwen text encoder (CLIPLoader) + the Qwen image VAE, per the official ComfyUI Anima workflow.",
    defaultCheckpoint: "anima-base-v1.0.safetensors",
    // Per https://docs.comfy.org/tutorials/image/anima/anima Anima loads as a
    // UNet with a SINGLE Qwen text encoder (CLIPLoader) and the Qwen image VAE.
    // It does NOT use a dual-CLIP loader. The CLIPLoader `type` is not stated in
    // the docs; "qwen_image" matches the Qwen encoder/VAE pairing and is the
    // documented default (fully overridable via Settings / env).
    loader: {
      kind: "unet",
      weightDtype: "default",
      clip: { mode: "single", type: "qwen_image", name: "qwen_3_06b_base.safetensors" },
      vae: "qwen_image_vae.safetensors",
    },
    defaults: { sampler: "euler_ancestral", scheduler: "karras", steps: 30, cfg: 6, guidance: 3.5, width: 832, height: 1216, denoise: 0.55 },
  },
  krea2: {
    id: "krea2",
    label: "Krea 2",
    architecture: "sdxl",
    description: "Krea 2 diffusion model from the diffusion_models folder. CLIPLoader type krea2 (Qwen3-VL) + the Qwen image VAE. Turbo defaults to 8 steps at CFG 1.",
    defaultCheckpoint: "krea2_turbo_fp8_scaled.safetensors",
    // Per https://docs.comfy.org/tutorials/image/krea/krea-2 Krea 2 is a Qwen3-VL
    // DiT, not FLUX.1 Krea. ComfyUI rejects DualCLIPLoader/flux conditioning
    // ("expects 12x2560=30720 features"). Load one Qwen3-VL encoder with
    // CLIPLoader type "krea2" and the Qwen image VAE.
    loader: {
      kind: "unet",
      weightDtype: "default",
      clip: { mode: "single", type: "krea2", name: "qwen3vl_4b_fp8_scaled.safetensors" },
      vae: "qwen_image_vae.safetensors",
    },
    defaults: { sampler: "euler", scheduler: "simple", steps: 8, cfg: 1, guidance: 3.5, width: 1024, height: 1024, denoise: 0.6 },
  },
  moss: {
    id: "moss",
    label: "MOSS Image",
    architecture: "moss",
    description: "MOSS Image Base / SFT, with Qwen 3.5 and the FLUX.2 small VAE. Requires native MOSS Image support in ComfyUI. Supports natural-language and JSON layout prompts.",
    // Native ComfyUI template: https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_moss_image_t2i.json
    defaultCheckpoint: "moss_image_sft_int8_convrot.safetensors",
    modelVariants: ["moss_image_sft_int8_convrot.safetensors", "moss_image_sft_bf16.safetensors", "moss_image_base_int8_convrot.safetensors"],
    loader: {
      kind: "unet",
      weightDtype: "default",
      clip: { mode: "single", type: "moss_image", name: "qwen3.5_9b_w4a8_gptq.safetensors" },
      vae: "flux2-vae_small.safetensors",
    },
    defaults: { sampler: "er_sde", scheduler: "simple", steps: 25, cfg: 2.5, guidance: 3.5, width: 1024, height: 1024, denoise: 0.6 },
  },
};

export const MODEL_FAMILY_IDS = Object.keys(MODEL_FAMILIES) as ModelFamilyId[];
export const DEFAULT_MODEL_FAMILY: ModelFamilyId = "sdxl";

export function isModelFamilyId(value: unknown): value is ModelFamilyId {
  return typeof value === "string" && Object.hasOwn(MODEL_FAMILIES, value);
}

// --- Loader resolution (shared server + client) --------------------------
//
// Turn a family's documented loader spec into the *concrete* filenames that
// will be sent to ComfyUI, applying overrides in priority order:
//   Settings override  ->  env var  ->  documented family default
// The env layer is optional: the server passes `process.env`, the client
// passes nothing (envs are server-only).

export interface EnvLike {
  [key: string]: string | undefined;
}

function pick(...values: (string | undefined)[]): string | undefined {
  for (const v of values) {
    const t = typeof v === "string" ? v.trim() : "";
    if (t) return t;
  }
  return undefined;
}

// The fully-resolved loader for a family: concrete filenames, no fallbacks
// left to apply. `checkpoint` is the model file (checkpoints or diffusion).
export type ResolvedLoader =
  | { kind: "checkpoint"; checkpoint: string; vae?: string }
  | {
      kind: "unet";
      checkpoint: string;
      weightDtype: string;
      clip:
        | { mode: "single"; type: string; name: string }
        | { mode: "dual"; type: string; name1: string; name2: string };
      vae: string;
    };

export function resolveCheckpoint(
  family: ModelFamilyId,
  settings: Partial<EndpointSettings>,
  env: EnvLike = {},
): string {
  const fam = MODEL_FAMILIES[family];
  const settingKey = `${family}Checkpoint` as const;
  const envKey = `PANEL_${family.toUpperCase()}_CHECKPOINT`;
  return (
    pick(settings[settingKey] as string | undefined, env[envKey], fam.defaultCheckpoint) ??
    fam.defaultCheckpoint
  );
}

export function resolveLoaderConfig(
  family: ModelFamilyId,
  settings: Partial<EndpointSettings>,
  env: EnvLike = {},
): ResolvedLoader {
  const fam = MODEL_FAMILIES[family];
  const checkpoint = resolveCheckpoint(family, settings, env);

  if (fam.loader.kind === "checkpoint") {
    return { kind: "checkpoint", checkpoint };
  }

  const loader = fam.loader;
  const vae = pick(settings[`${family}Vae` as keyof EndpointSettings], env[`PANEL_${family.toUpperCase()}_VAE`], loader.vae) ?? loader.vae;

  if (loader.clip.mode === "single") {
    const name = pick(settings[`${family}Clip` as keyof EndpointSettings], env[`PANEL_${family.toUpperCase()}_CLIP`], loader.clip.name) ?? loader.clip.name;
    return {
      kind: "unet",
      checkpoint,
      weightDtype: loader.weightDtype,
      clip: { mode: "single", type: loader.clip.type, name },
      vae,
    };
  }

  // Unused by current families (kept so a future dual-CLIP family still resolves).
  const name1 = pick(settings.krea2T5, env.PANEL_KREA2_T5, loader.clip.name1) ?? loader.clip.name1;
  const name2 =
    pick(settings.krea2ClipL, env.PANEL_KREA2_CLIPL, loader.clip.name2) ?? loader.clip.name2;
  return {
    kind: "unet",
    checkpoint,
    weightDtype: loader.weightDtype,
    clip: { mode: "dual", type: loader.clip.type, name1, name2 },
    vae,
  };
}

// A required asset that must exist in the discovered ComfyUI inventory before a
// job for this family can be queued.
export interface RequiredAsset {
  label: string; // human label, e.g. "Text encoder (clip_l)"
  filename: string; // the concrete filename we will send to ComfyUI
  kind: "model" | "textEncoder" | "vae"; // which inventory list to check
}

// Enumerate the assets a resolved loader needs, tagged with the inventory list
// each should be validated against.
export function requiredAssets(resolved: ResolvedLoader): RequiredAsset[] {
  if (resolved.kind === "checkpoint") {
    return [
      { label: "Checkpoint", filename: resolved.checkpoint, kind: "model" },
      ...(resolved.vae ? [{ label: "VAE", filename: resolved.vae, kind: "vae" as const }] : []),
    ];
  }
  const assets: RequiredAsset[] = [
    { label: "Diffusion model", filename: resolved.checkpoint, kind: "model" },
    { label: "VAE", filename: resolved.vae, kind: "vae" },
  ];
  if (resolved.clip.mode === "single") {
    assets.push({ label: "Text encoder", filename: resolved.clip.name, kind: "textEncoder" });
  } else {
    assets.push({ label: "Text encoder (T5)", filename: resolved.clip.name1, kind: "textEncoder" });
    assets.push({ label: "Text encoder (CLIP-L)", filename: resolved.clip.name2, kind: "textEncoder" });
  }
  return assets;
}

// Compare the family's required assets against the discovered inventory and
// return the ones that are missing. Only meaningful when options.ok is true
// (i.e. ComfyUI is reachable and the lists are authoritative); callers should
// skip validation when offline so manual/offline overrides still work.
export function findMissingAssets(
  family: ModelFamilyId,
  settings: Partial<EndpointSettings>,
  options: Pick<ComfyOptions, "checkpoints" | "diffusionModels" | "textEncoders" | "vaes">,
  env: EnvLike = {},
  overrides: { model?: string; vae?: string } = {},
): RequiredAsset[] {
  const resolved = resolveLoaderConfig(family, settings, env);
  if (overrides.model?.trim()) resolved.checkpoint = overrides.model.trim();
  if (overrides.vae?.trim() && overrides.vae !== "automatic") resolved.vae = overrides.vae.trim();
  const modelList =
    MODEL_FAMILIES[family].loader.kind === "checkpoint"
      ? options.checkpoints
      : options.diffusionModels;
  return requiredAssets(resolved).filter((asset) => {
    const list =
      asset.kind === "model"
        ? modelList
        : asset.kind === "textEncoder"
        ? options.textEncoders
        : options.vaes;
    return !list.includes(asset.filename);
  });
}

export function modelsForFamily(family: ModelFamilyId, options: Pick<ComfyOptions, "checkpoints" | "diffusionModels">): string[] {
  return MODEL_FAMILIES[family].loader.kind === "checkpoint" ? options.checkpoints : options.diffusionModels;
}
