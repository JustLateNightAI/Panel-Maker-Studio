# Panel Maker Studio

Panel Maker Studio is a local web app for making vertical comics in a desktop browser. Draw on layers, generate and retouch panels with ComfyUI, then arrange and letter the finished comic. Export numbered PNGs, a single stitched strip, or both.

![Panel Maker Studio showing a lighthouse scene, the prompt editor, and a three-panel comic](docs/studio.jpg)

*The Last Beacon, an example workspace with sample artwork.*

## Run locally

### Windows

**[Download Panel Maker Studio for Windows x64](https://github.com/JustLateNightAI/Panel-Maker-Studio/releases/latest/download/panel-maker-studio-windows-x64.zip)**. Choose **Extract All** and pick a new folder under Documents. Open the extracted folder and double-click **`run.bat`**. The ZIP includes Node.js, SQLite and the app dependencies.

**Source ZIP or Git clone** — Use [Node.js](https://nodejs.org/) 22.14 or later in the 22.x series, 24.x or 26.x with npm. Extract the full source ZIP or clone the repository, then double-click **`run.bat`**. The first launch needs internet access. SQLite comes prebuilt for Windows x64 and ARM64. You can leave Python and Visual Studio uninstalled.

If an older source copy failed at `better-sqlite3@11.10.0` or asked for Visual Studio, keep your installed Node 26. Use the portable download above or update the source and run `run.bat` again. The launcher repairs incomplete dependency installs. To keep existing comics when moving to a new folder, follow the [backup instructions](#local-data-and-privacy).

The studio opens in your default browser when ready. Keep the command window open while you work and press **Ctrl+C** there to stop the server. Double-click `run.bat` again to return to your workspace. To start without opening a browser, run `run.bat --no-browser` from Command Prompt.

### From a terminal on any platform

Use Node.js 22.14+ in the 22.x series, 24.x or 26.x with npm. If you use nvm, `nvm install` in the project folder selects the version in `.nvmrc`. From the folder containing `package.json`, run

```sh
npm ci
npm run dev
```

Open the URL printed in the terminal. The default is [http://127.0.0.1:5000](http://127.0.0.1:5000). If that port is busy, the server tries the next available port. Keep the terminal open while you work and press **Ctrl+C** to stop.

If you already use Python 3, `python main.py` also installs dependencies on first use and opens the browser.

## Adjust the workspace

Use **Controls** and **Comic** at either end of the comic tabs to show or hide the side menus. Drag a divider to resize a docked menu, or double-click it to restore automatic sizing. Each menu scrolls independently.

In narrow windows, the menus open over the editor. Use the side icons to switch menus and press **Esc** to return to your work. The prompt editor and drawing layers move below the preview or canvas when space is tight.

## Make your first panel

**Start with a drawing** — Open **drawing / touch-up**. Sketch on the canvas, add layers, then choose **Send to img2img** to preview the flattened drawing. Select **+ Add to comic** to keep it as a panel. This works without running ComfyUI or submitting a generation job.

**Start with a prompt** — Run ComfyUI separately with a compatible model installed. Model files are not included.

1. In **Settings**, enter the ComfyUI address, usually `http://127.0.0.1:8188`, and select **Save settings**.
2. Open **Generation**, click **Refresh**, then select a model family and an installed model file.
3. Choose **text2image**. Write a **Full prompt** or arrange **Prompt blocks**. Save a stack to reuse details such as character design and style.
4. Click **Generate**. Choose an image from the history, send it to **img2img**, **inpaint**, or **touch-up** for another pass, or select **+ Add to comic**.

Hover over a panel in the comic rail to reorder it or add speech bubbles, thoughts, and captions. **Export** includes the lettering. Use **Projects → Save** before closing the studio to keep an editable snapshot.

### ComfyUI model files

| Family | Where ComfyUI looks for the model | Additional files |
| --- | --- | --- |
| SDXL | `models/checkpoints` | A standard all-in-one checkpoint includes its encoder and VAE |
| Anima | `models/diffusion_models` | Anima text encoder and Qwen image VAE |
| Krea 2 | `models/diffusion_models` | Krea 2 text encoder and Qwen image VAE |
| MOSS Image | `models/diffusion_models` | MOSS text encoder, FLUX.2 small VAE, and native MOSS nodes |

Use **Settings** to match the encoder and VAE filenames to your installation. The [model definitions](shared/models.ts) list the defaults. If the studio shows **ComfyUI offline**, check that the server address is reachable from the computer running Panel Maker, then refresh the inventory.

## Local data and privacy

The server listens on loopback by default and has no login. Keep it off the public internet. Generation sends prompts and any source, mask, or reference images to the ComfyUI server you select. The browser requests web fonts from Google Fonts and can fall back to system fonts.

| Path | Contents |
| --- | --- |
| `data.db` | SQLite database with comics, projects, prompt stacks, settings, and job history |
| `data/assets/` | Generated images, saved drawings, masks, and other project assets |
| `.env` | Optional local server configuration. See [.env.example](.env.example). |

To back up a workspace, stop the server and copy `data.db`, any files named `data.db-*`, and the entire `data/` folder together. Git ignores these files. A comic export contains finished images, so keep a separate workspace backup if you plan to edit it later.

## Development

The React client and Express server share one port. SQLite migrations run automatically on startup. Run commands from the repository root.

| Command | Purpose |
| --- | --- |
| `npm run check` | Type-check the app, build scripts, and tests |
| `npm test` | Check sidebar sizing, workflow generation, model discovery, and settings using simulated inputs and a temporary database |
| `npm run build` | Build the client and server into `dist/` |
| `npm run package:windows` | Build `releases/panel-maker-studio-windows-x64.zip` on Windows x64 using the official Node.js distribution and its bundled license |
| `npm start` | Run the production build with the local API and database |

The tests run without a GPU or a live ComfyUI instance. This project uses the prebuilt SQLite and esbuild binaries. Keep optional dependencies enabled and the project’s `.npmrc` alongside `package.json` so npm skips install scripts and implicit native builds.

## License

[MIT](LICENSE)
